import type { RowDataPacket } from 'mysql2/promise';
import { executeStatement, queryOne, withTransaction } from '@/lib/db';
import { createClientNotification } from '@/lib/notifications/schema';
import { sha256Hex } from '@/lib/security/encryption';
import { redactSensitiveText } from '@/lib/security/validation';
import type { NormalizedWebhookEvent } from '@/lib/webhooks/mapper';
import { sanitizeWebhookPayloadForLog } from '@/lib/webhooks/security';
import { formatIstTimestamp } from '@/lib/webhooks/time';
import type {
  FieldMappingConfig,
  RegisteredWebsitePublic,
} from '@/types/webhooks';

function parseJsonField<T>(raw: unknown, fallback: T): T {
  if (raw === null || raw === undefined) return fallback;
  if (typeof raw === 'object') return raw as T;
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
  }
  return fallback;
}

export function mapWebsiteRowToPublic(
  r: RowDataPacket
): RegisteredWebsitePublic {
  const lastRecv = r.last_webhook_received
    ? String(r.last_webhook_received)
    : null;
  const created = String(r.created_at);

  return {
    id: Number(r.id),
    dealerId: r.dealer_id ? Number(r.dealer_id) : null,
    dealerName: r.dealer_name ? String(r.dealer_name) : null,
    websiteName: String(r.website_name),
    websiteId: String(r.website_id),
    websiteUrl: String(r.website_url),
    siteCategory: 'dental',
    framework: String(r.framework || 'Next.js'),
    databaseType: String(r.database_type || 'MySQL'),
    apiKeyMasked: String(r.api_key_prefix || 'whk_dental_••••'),
    supportedEvents: parseJsonField<string[]>(r.supported_events, ['new_lead']),
    fieldMapping: parseJsonField<FieldMappingConfig | null>(
      r.field_mapping,
      null
    ),
    status: r.status === 'inactive' ? 'inactive' : 'active',
    totalLeadsReceived: Number(r.total_leads || 0),
    successfulWebhooks: Number(r.successful_webhooks || 0),
    failedWebhooks: Number(r.failed_webhooks || 0),
    pendingWebhooks: Number(r.pending_webhooks || 0),
    lastWebhookReceived: lastRecv,
    lastWebhookReceivedIst: formatIstTimestamp(lastRecv),
    createdAt: created,
    createdAtIst: formatIstTimestamp(created) || created,
    updatedAt: String(r.updated_at),
  };
}

export interface WebsiteLookupRow extends RowDataPacket {
  id: number;
  dealer_id: number | null;
  website_name: string;
  website_id: string;
  website_url: string;
  site_category: string;
  api_key_hash: string;
  supported_events: string | string[] | null;
  field_mapping: string | Record<string, string> | null;
  status: 'active' | 'inactive';
}

export interface WebhookProcessOutcome {
  httpStatus: number;
  status: 'processed' | 'duplicate';
  leadId: number;
  eventId: string;
  websiteId: string;
  message: string;
}

export async function recordWebhookDeliveryLog(params: {
  websiteId: string;
  eventId?: string | null;
  eventType?: string | null;
  requestStatus: 'success' | 'duplicate' | 'failed' | 'rejected' | 'retried';
  responseCode: number;
  processingTimeMs?: number | null;
  ipAddress?: string | null;
  payload?: unknown;
  errorMessage?: string | null;
}): Promise<void> {
  try {
    const safePayload =
      params.payload !== undefined && params.payload !== null
        ? JSON.stringify(sanitizeWebhookPayloadForLog(params.payload))
        : null;
    const safeError = params.errorMessage
      ? redactSensitiveText(params.errorMessage)
          .replace(/whk_dental_[A-Za-z0-9\-_]+/g, '[REDACTED_WEBHOOK_KEY]')
          .slice(0, 1000)
      : null;

    await executeStatement(
      `INSERT INTO webhook_logs
        (website_id, event_id, event_type, request_status, response_code, processing_time_ms, ip_address, payload_snapshot, error_message)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        params.websiteId.slice(0, 64),
        params.eventId ? params.eventId.slice(0, 191) : null,
        params.eventType ? params.eventType.slice(0, 64) : null,
        params.requestStatus,
        params.responseCode,
        params.processingTimeMs ?? null,
        params.ipAddress ? params.ipAddress.slice(0, 64) : null,
        safePayload,
        safeError,
      ]
    );
  } catch {
    // Never fail primary webhook response if auxiliary logging encounters an error
  }
}

/**
 * Transactionally persists an authenticated & validated dental webhook event:
 * 1. Deduplicates on `(website_id, event_id)` in `webhook_events`
 * 2. Deduplicates on `(website_id, local_lead_id)` in `leads`
 * 3. Stores normalized lead in `leads`
 * 4. Updates `websites.last_webhook_received`
 * 5. Writes delivery audit entry in `webhook_logs`
 */
export async function ingestNormalizedWebhookEvent(options: {
  website: WebsiteLookupRow;
  normalized: NormalizedWebhookEvent;
  rawSanitizedPayload: unknown;
  ipAddress?: string | null;
  startedAtMs: number;
  isManualRetry?: boolean;
}): Promise<WebhookProcessOutcome> {
  const {
    website,
    normalized,
    rawSanitizedPayload,
    ipAddress,
    startedAtMs,
    isManualRetry = false,
  } = options;
  const { standardPayload, localLeadIdStr, eventCreatedAtUtcMysql, extraRawFields } =
    normalized;

  const outcome = await withTransaction<WebhookProcessOutcome>(async (conn) => {
    // 1. Check duplicate event_id scoped to website_id (FOR UPDATE serializes concurrent retries)
    const existingEvent = await queryOne<RowDataPacket>(
      `SELECT id, processing_status
       FROM webhook_events
       WHERE website_id = ? AND event_id = ?
       LIMIT 1
       FOR UPDATE`,
      [website.website_id, standardPayload.event_id],
      conn
    );

    // 2. Check duplicate (website_id, local_lead_id) in central `leads` table
    const existingLead = await queryOne<RowDataPacket>(
      `SELECT id
       FROM leads
       WHERE website_id = ? AND local_lead_id = ?
       LIMIT 1
       FOR UPDATE`,
      [website.website_id, localLeadIdStr],
      conn
    );

    if (
      existingLead &&
      existingEvent &&
      (existingEvent.processing_status === 'processed' ||
        existingEvent.processing_status === 'duplicate')
    ) {
      return {
        httpStatus: 200,
        status: 'duplicate',
        leadId: Number(existingLead.id),
        eventId: standardPayload.event_id,
        websiteId: website.website_id,
        message:
          'Duplicate webhook event detected; existing central lead preserved without duplication.',
      };
    }

    if (existingLead && !existingEvent) {
      // Different event_id retrying the exact same (website_id, local_lead_id): record duplicate event safely
      await executeStatement(
        `INSERT INTO webhook_events
          (event_id, website_id, event_type, payload, processing_status, received_at, processed_at)
         VALUES (?, ?, ?, ?, 'duplicate', UTC_TIMESTAMP(), UTC_TIMESTAMP())`,
        [
          standardPayload.event_id,
          website.website_id,
          standardPayload.event,
          JSON.stringify(rawSanitizedPayload),
        ],
        conn
      );

      await executeStatement(
        `UPDATE websites SET last_webhook_received = UTC_TIMESTAMP() WHERE id = ?`,
        [website.id],
        conn
      );

      return {
        httpStatus: 200,
        status: 'duplicate',
        leadId: Number(existingLead.id),
        eventId: standardPayload.event_id,
        websiteId: website.website_id,
        message:
          'Lead with identical (website_id + local_lead_id) already exists; duplicate skipped.',
      };
    }

    // 3. Upsert `webhook_events` as pending/processed
    if (existingEvent) {
      await executeStatement(
        `UPDATE webhook_events
         SET processing_status = 'processed',
             error_message = NULL,
             retry_count = retry_count + ?,
             processed_at = UTC_TIMESTAMP()
         WHERE id = ?`,
        [isManualRetry ? 1 : 0, Number(existingEvent.id)],
        conn
      );
    } else {
      await executeStatement(
        `INSERT INTO webhook_events
          (event_id, website_id, event_type, payload, processing_status, received_at, processed_at)
         VALUES (?, ?, ?, ?, 'processed', UTC_TIMESTAMP(), UTC_TIMESTAMP())`,
        [
          standardPayload.event_id,
          website.website_id,
          standardPayload.event,
          JSON.stringify(rawSanitizedPayload),
        ],
        conn
      );
    }

    // 4. Insert normalized dental lead into central `leads` table
    let leadId: number;
    if (existingLead) {
      leadId = Number(existingLead.id);
    } else {
      const insLead = await executeStatement(
        `INSERT INTO leads
          (website_id, dealer_id, event_id, local_lead_id, customer_name, phone, email, model, location, source, raw_data, event_created_at, received_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP())`,
        [
          website.website_id,
          website.dealer_id ? Number(website.dealer_id) : null,
          standardPayload.event_id,
          localLeadIdStr,
          standardPayload.data.name,
          standardPayload.data.phone,
          standardPayload.data.email,
          standardPayload.data.model,
          standardPayload.data.location,
          standardPayload.data.source,
          Object.keys(extraRawFields).length > 0
            ? JSON.stringify(extraRawFields)
            : null,
          eventCreatedAtUtcMysql,
        ],
        conn
      );
      leadId = Number(insLead.insertId);
    }

    // 4B. If this dental website is linked to a Dental Clinic (`website.dealer_id`),
    //     also mirror the incoming website lead idempotently into `google_ads_leads`
    //     (`lead_source = 'website_form'`, `lead_status = 'No Status'`) so the dental clinic's
    //     Overview & Leads CRM portal receives website leads alongside Google Ads call leads!
    if (website.dealer_id) {
      const primaryAcct = await queryOne<RowDataPacket>(
        `SELECT id
         FROM google_ads_accounts
         WHERE dealer_id = ? AND is_manager_account = 0
         ORDER BY connection_status = 'connected' DESC, id ASC
         LIMIT 1`,
        [Number(website.dealer_id)],
        conn
      );

      const portalExtId = `webhook:${website.website_id}:${localLeadIdStr}`.slice(
        0,
        191
      );
      const portalFingerprint = sha256Hex(
        `dental_webhook:${website.website_id}:${localLeadIdStr}`
      );
      const customMeta: Record<string, string> = {
        website_id: website.website_id,
        website_name: website.website_name,
        local_lead_id: localLeadIdStr,
        patient_name: standardPayload.data.name,
        phone: standardPayload.data.phone,
        source: standardPayload.data.source,
      };
      if (standardPayload.data.email) {
        customMeta.email = standardPayload.data.email;
      }
      if (standardPayload.data.model) {
        customMeta.treatment = standardPayload.data.model;
      }
      if (standardPayload.data.location) {
        customMeta.clinic_location = standardPayload.data.location;
      }

      // Copy every additional form field & context captured from the website form
      for (const [rawKey, rawVal] of Object.entries(extraRawFields)) {
        if (rawVal === null || rawVal === undefined) continue;
        if (rawKey === 'form_fields' && Array.isArray(rawVal)) {
          customMeta.form_fields_json = JSON.stringify(rawVal);
          continue;
        }
        if (rawKey === 'submitted_fields' && typeof rawVal === 'object') {
          customMeta.submitted_fields_json = JSON.stringify(rawVal);
          for (const [fk, fv] of Object.entries(
            rawVal as Record<string, unknown>
          )) {
            if (fv !== null && fv !== undefined && String(fv).trim() !== '') {
              customMeta[`field:${fk}`] = String(fv).slice(0, 1000);
            }
          }
          continue;
        }
        if (typeof rawVal === 'object') {
          customMeta[rawKey] = JSON.stringify(rawVal).slice(0, 2000);
        } else {
          const strVal = String(rawVal).trim();
          if (strVal !== '') {
            customMeta[rawKey] = strVal.slice(0, 1000);
          }
        }
      }

      const resolvedLandingPage = String(
        extraRawFields.page_url || website.website_url
      ).slice(0, 1024);
      const resolvedGclid = extraRawFields.gclid
        ? String(extraRawFields.gclid).slice(0, 255)
        : null;
      const resolvedFormTitle = extraRawFields.form_name
        ? `${website.website_name} — ${String(extraRawFields.form_name)}`.slice(
            0,
            255
          )
        : `${website.website_name} (Website Webhook)`.slice(0, 255);
      const resolvedMessageNotes = extraRawFields.message
        ? String(extraRawFields.message).slice(0, 2000)
        : null;

      await executeStatement(
        `INSERT INTO google_ads_leads
          (account_id, dealer_id, external_lead_id, lead_form_name, customer_name, phone, email, vehicle,
           gclid, campaign_source, landing_page, lead_source, lead_status, consent_granted, ad_tracking_consent,
           consent_timestamp, dedupe_fingerprint, raw_custom_fields, notes, submitted_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'website_form', 'No Status', 1, 0, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           lead_form_name = VALUES(lead_form_name),
           customer_name = COALESCE(VALUES(customer_name), customer_name),
           phone = COALESCE(VALUES(phone), phone),
           email = COALESCE(VALUES(email), email),
           vehicle = COALESCE(VALUES(vehicle), vehicle),
           landing_page = COALESCE(VALUES(landing_page), landing_page),
           raw_custom_fields = VALUES(raw_custom_fields),
           notes = COALESCE(VALUES(notes), notes)`,
        [
          primaryAcct ? Number(primaryAcct.id) : null,
          Number(website.dealer_id),
          portalExtId,
          resolvedFormTitle,
          standardPayload.data.name,
          standardPayload.data.phone,
          standardPayload.data.email,
          standardPayload.data.model,
          resolvedGclid,
          `${website.website_name} · ${standardPayload.data.source}`.slice(
            0,
            191
          ),
          resolvedLandingPage,
          eventCreatedAtUtcMysql,
          portalFingerprint,
          JSON.stringify(customMeta),
          resolvedMessageNotes,
          eventCreatedAtUtcMysql,
        ],
        conn
      );
    }

    // 5. Touch `websites.last_webhook_received`
    await executeStatement(
      `UPDATE websites SET last_webhook_received = UTC_TIMESTAMP() WHERE id = ?`,
      [website.id],
      conn
    );

    // 6. Trigger real-time notification strictly scoped to this client (`website.dealer_id`)
    if (!existingLead) {
      const formLabel = extraRawFields.form_name
        ? String(extraRawFields.form_name).slice(0, 80)
        : standardPayload.data.source;
      await createClientNotification(
        {
          dealerId: website.dealer_id ? Number(website.dealer_id) : null,
          websiteId: website.website_id,
          sourceType: 'website_form',
          referenceKey: `web:${website.website_id}:${localLeadIdStr}`,
          title: `New Website Lead — ${website.website_name}`,
          message: `${standardPayload.data.name} (${standardPayload.data.phone}) submitted ${formLabel}`,
          customerName: standardPayload.data.name,
          phone: standardPayload.data.phone,
          actionUrl: '/dashboard/form-reports',
        },
        conn
      );
    }

    return {
      httpStatus: 201,
      status: 'processed',
      leadId,
      eventId: standardPayload.event_id,
      websiteId: website.website_id,
      message: 'Dental website lead received and stored centrally.',
    };
  });

  const elapsed = Math.max(0, Date.now() - startedAtMs);
  await recordWebhookDeliveryLog({
    websiteId: website.website_id,
    eventId: standardPayload.event_id,
    eventType: standardPayload.event,
    requestStatus: isManualRetry
      ? 'retried'
      : outcome.status === 'duplicate'
        ? 'duplicate'
        : 'success',
    responseCode: outcome.httpStatus,
    processingTimeMs: elapsed,
    ipAddress,
    payload: rawSanitizedPayload,
    errorMessage: null,
  });

  return outcome;
}
