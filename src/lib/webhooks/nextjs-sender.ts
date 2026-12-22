import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';
import timezone from 'dayjs/plugin/timezone';
import type { RowDataPacket } from 'mysql2/promise';
import { executeStatement, queryOne, queryRows } from '@/lib/db';
import { redactSensitiveText } from '@/lib/security/validation';
import { ensureWebhookSystemSchema } from '@/lib/webhooks/schema';
import { formatIstTimestamp, WEBHOOK_TIMEZONE } from '@/lib/webhooks/time';
import type { StandardWebhookPayload } from '@/types/webhooks';

dayjs.extend(utc);
dayjs.extend(timezone);

export interface NextJsWebsiteSenderConfig {
  webhookUrl?: string;
  websiteId?: string;
  apiKey?: string;
  timeoutMs?: number;
  maxAttempts?: number;
}

export interface DentalWebsiteLeadInput {
  local_lead_id?: string | number;
  id?: string | number;
  name?: string;
  patient_name?: string;
  customer_name?: string;
  phone?: string;
  mobile?: string;
  email?: string | null;
  patient_email?: string | null;
  model?: string | null;
  treatment?: string | null;
  service?: string | null;
  location?: string | null;
  clinic_location?: string | null;
  branch?: string | null;
  source?: string | null;
  created_at?: string | null;
  [key: string]: unknown;
}

export interface NextJsWebhookSendResult {
  queued: boolean;
  delivered: boolean;
  duplicate: boolean;
  statusCode: number;
  eventId: string;
  queueId: number | null;
  error: string | null;
}

export interface OutboxQueueItemPublic {
  id: number;
  eventId: string;
  websiteId: string;
  targetUrl: string;
  eventType: string;
  localLeadId: string;
  status: 'pending' | 'delivered' | 'failed' | 'permanently_failed';
  attemptCount: number;
  lastResponseCode: number | null;
  lastError: string | null;
  nextRetryAtIst: string | null;
  deliveredAtIst: string | null;
  createdAtIst: string;
}

function redactWebhookKey(text: string, apiKey?: string): string {
  let clean = redactSensitiveText(text || '');
  if (apiKey && apiKey.length >= 8) {
    clean = clean.split(apiKey).join('[REDACTED_WEBHOOK_KEY]');
  }
  return clean.replace(/whk_dental_[A-Za-z0-9\-_]+/g, '[REDACTED_WEBHOOK_KEY]');
}

function buildDeterministicEventId(
  websiteId: string,
  event: string,
  localLeadId: string
): string {
  const safeId = localLeadId.replace(/[^A-Za-z0-9_-]/g, '_') || `${Date.now()}`;
  return `${websiteId.toLowerCase()}_${event.toLowerCase()}_${safeId}`;
}

export function buildNextJsStandardPayload(
  websiteId: string,
  localLeadId: string | number,
  lead: DentalWebsiteLeadInput,
  event: string = 'new_lead'
): StandardWebhookPayload {
  const cleanSiteId = websiteId.trim().toUpperCase();
  const cleanEvent = (event || 'new_lead').trim().toLowerCase();
  const localIdStr = String(localLeadId).trim();
  const eventId = buildDeterministicEventId(cleanSiteId, cleanEvent, localIdStr);

  const rawCreated = lead.created_at ? String(lead.created_at).trim() : '';
  const parsedCreated = rawCreated
    ? dayjs(rawCreated).tz(WEBHOOK_TIMEZONE)
    : dayjs().tz(WEBHOOK_TIMEZONE);
  const createdAtIst = (
    parsedCreated.isValid() ? parsedCreated : dayjs().tz(WEBHOOK_TIMEZONE)
  ).format('YYYY-MM-DDTHH:mm:ssZ');

  const name = String(
    lead.name || lead.patient_name || lead.customer_name || ''
  ).trim();
  const phone = String(lead.phone || lead.mobile || '').trim();
  const emailRaw = String(lead.email || lead.patient_email || '').trim();
  const modelRaw = String(
    lead.model || lead.treatment || lead.service || ''
  ).trim();
  const locRaw = String(
    lead.location || lead.clinic_location || lead.branch || ''
  ).trim();
  const sourceRaw = String(lead.source || 'Website').trim() || 'Website';

  return {
    event_id: eventId,
    website_id: cleanSiteId,
    event: cleanEvent,
    data: {
      local_lead_id:
        typeof localLeadId === 'number'
          ? localLeadId
          : /^\d+$/.test(localIdStr)
            ? Number(localIdStr)
            : localIdStr,
      name,
      phone,
      email: emailRaw || null,
      model: modelRaw || null,
      location: locRaw || null,
      source: sourceRaw,
    },
    created_at: createdAtIst,
  };
}

async function transmitViaNextJsFetch(
  targetUrl: string,
  websiteId: string,
  apiKey: string,
  payload: StandardWebhookPayload,
  timeoutMs: number
): Promise<{
  delivered: boolean;
  duplicate: boolean;
  statusCode: number;
  permanentRejection: boolean;
  error: string | null;
}> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(targetUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'X-Webhook-Api-Key': apiKey,
        'X-Website-Id': websiteId,
        'User-Agent': 'IpopiDentalNextJsWebhookSender/1.0',
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
      cache: 'no-store',
    });

    const statusCode = response.status;
    const json = (await response.json().catch(() => null)) as {
      duplicate?: boolean;
      error?: { message?: string };
    } | null;

    if (statusCode === 200 || statusCode === 201) {
      return {
        delivered: true,
        duplicate: Boolean(json?.duplicate),
        statusCode,
        permanentRejection: false,
        error: null,
      };
    }

    const remoteErr =
      json?.error?.message || `Central webhook returned HTTP ${statusCode}.`;
    const permanentRejection = [400, 413, 422].includes(statusCode);

    return {
      delivered: false,
      duplicate: false,
      statusCode,
      permanentRejection,
      error: redactWebhookKey(remoteErr, apiKey),
    };
  } catch (err) {
    const rawMsg =
      err instanceof Error ? err.message : 'Network connection failed';
    return {
      delivered: false,
      duplicate: false,
      statusCode: 0,
      permanentRejection: false,
      error: redactWebhookKey(rawMsg, apiKey),
    };
  } finally {
    clearTimeout(timer);
  }
}

async function updateOutboxQueueRow(params: {
  queueId: number;
  attempts: number;
  maxAttempts: number;
  delivery: {
    delivered: boolean;
    statusCode: number;
    permanentRejection: boolean;
    error: string | null;
  };
  isManualRetry?: boolean;
}): Promise<'delivered' | 'failed' | 'permanently_failed'> {
  const { queueId, attempts, maxAttempts, delivery, isManualRetry = false } =
    params;

  if (delivery.delivered) {
    await executeStatement(
      `UPDATE webhook_outbox_queue
       SET status = 'delivered',
           attempt_count = ?,
           last_response_code = ?,
           last_error = NULL,
           next_retry_at = NULL,
           delivered_at = UTC_TIMESTAMP()
       WHERE id = ?`,
      [attempts, delivery.statusCode, queueId]
    );
    return 'delivered';
  }

  const exhausted =
    (!isManualRetry && attempts >= maxAttempts) || delivery.permanentRejection;
  const nextStatus = exhausted ? 'permanently_failed' : 'failed';
  // Exponential backoff: 60s, 120s, 240s, 480s, 960s, 1920s, max 3600s
  const backoffSeconds = Math.min(3600, 60 * Math.pow(2, Math.max(0, attempts - 1)));

  if (exhausted) {
    await executeStatement(
      `UPDATE webhook_outbox_queue
       SET status = 'permanently_failed',
           attempt_count = ?,
           last_response_code = ?,
           last_error = ?,
           next_retry_at = NULL
       WHERE id = ?`,
      [
        attempts,
        delivery.statusCode || null,
        delivery.error ? delivery.error.slice(0, 1000) : null,
        queueId,
      ]
    );
  } else {
    await executeStatement(
      `UPDATE webhook_outbox_queue
       SET status = 'failed',
           attempt_count = ?,
           last_response_code = ?,
           last_error = ?,
           next_retry_at = DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? SECOND)
       WHERE id = ?`,
      [
        attempts,
        delivery.statusCode || null,
        delivery.error ? delivery.error.slice(0, 1000) : null,
        backoffSeconds,
        queueId,
      ]
    );
  }

  return nextStatus;
}

/**
 * Reusable Next.js server-side webhook sender for external Next.js dental clinic websites.
 * Call right after inserting a lead into the dental website's local database.
 * Completely fault-isolated: never throws and never blocks the original lead submission.
 */
export async function sendDentalWebsiteLead(
  localLeadId: string | number,
  leadData: DentalWebsiteLeadInput,
  event: string = 'new_lead',
  config: NextJsWebsiteSenderConfig = {}
): Promise<NextJsWebhookSendResult> {
  const webhookUrl = (
    config.webhookUrl ||
    process.env.WEBHOOK_URL ||
    ''
  ).trim();
  const websiteId = (
    config.websiteId ||
    process.env.WEBHOOK_WEBSITE_ID ||
    ''
  )
    .trim()
    .toUpperCase();
  const apiKey = (
    config.apiKey ||
    process.env.WEBHOOK_API_KEY ||
    ''
  ).trim();
  const timeoutMs = Math.max(2000, config.timeoutMs ?? 8000);
  const maxAttempts = Math.max(1, config.maxAttempts ?? 8);

  const fallbackEventId = buildDeterministicEventId(
    websiteId || 'DENTAL_SITE',
    event || 'new_lead',
    String(localLeadId)
  );

  try {
    if (!webhookUrl || !websiteId || !apiKey) {
      return {
        queued: false,
        delivered: false,
        duplicate: false,
        statusCode: 0,
        eventId: fallbackEventId,
        queueId: null,
        error:
          'Missing WEBHOOK_URL, WEBHOOK_WEBSITE_ID, or WEBHOOK_API_KEY in Next.js environment variables.',
      };
    }

    await ensureWebhookSystemSchema();

    const payload = buildNextJsStandardPayload(
      websiteId,
      localLeadId,
      leadData,
      event
    );

    let queueId: number | null = null;
    try {
      const existing = await queryOne<RowDataPacket>(
        `SELECT id FROM webhook_outbox_queue WHERE event_id = ? LIMIT 1`,
        [payload.event_id]
      );
      if (existing) {
        queueId = Number(existing.id);
      } else {
        const ins = await executeStatement(
          `INSERT INTO webhook_outbox_queue
            (event_id, website_id, target_url, event_type, local_lead_id, payload_json, status, attempt_count, next_retry_at)
           VALUES (?, ?, ?, ?, ?, ?, 'pending', 0, UTC_TIMESTAMP())`,
          [
            payload.event_id,
            websiteId,
            webhookUrl,
            payload.event,
            String(localLeadId),
            JSON.stringify(payload),
          ]
        );
        queueId = Number(ins.insertId);
      }
    } catch {
      // Proceed with direct HTTP delivery even if local queue write encountered an error
    }

    const delivery = await transmitViaNextJsFetch(
      webhookUrl,
      websiteId,
      apiKey,
      payload,
      timeoutMs
    );

    if (queueId !== null) {
      await updateOutboxQueueRow({
        queueId,
        attempts: 1,
        maxAttempts,
        delivery,
      }).catch(() => {});
    }

    return {
      queued: queueId !== null,
      delivered: delivery.delivered,
      duplicate: delivery.duplicate,
      statusCode: delivery.statusCode,
      eventId: payload.event_id,
      queueId,
      error: delivery.error,
    };
  } catch (err) {
    const safeMsg =
      err instanceof Error
        ? redactWebhookKey(err.message, apiKey)
        : 'Isolated Next.js webhook sender error';
    return {
      queued: false,
      delivered: false,
      duplicate: false,
      statusCode: 0,
      eventId: fallbackEventId,
      queueId: null,
      error: safeMsg,
    };
  }
}

/**
 * Processes due pending/failed outgoing webhook events in `webhook_outbox_queue`
 * using exponential backoff inside Next.js.
 */
export async function processNextJsWebhookOutbox(
  batchSize: number = 25,
  config: NextJsWebsiteSenderConfig = {}
): Promise<{
  processed: number;
  delivered: number;
  failed: number;
  permanentlyFailed: number;
}> {
  const summary = {
    processed: 0,
    delivered: 0,
    failed: 0,
    permanentlyFailed: 0,
  };

  const apiKey = (config.apiKey || process.env.WEBHOOK_API_KEY || '').trim();
  if (!apiKey) {
    return summary;
  }

  const maxAttempts = Math.max(1, config.maxAttempts ?? 8);
  const timeoutMs = Math.max(2000, config.timeoutMs ?? 8000);

  await ensureWebhookSystemSchema();

  const dueRows = await queryRows<RowDataPacket>(
    `SELECT id, website_id, target_url, payload_json, attempt_count
     FROM webhook_outbox_queue
     WHERE status IN ('pending', 'failed')
       AND attempt_count < ?
       AND (next_retry_at IS NULL OR next_retry_at <= UTC_TIMESTAMP())
     ORDER BY id ASC
     LIMIT ?`,
    [maxAttempts, Math.max(1, Math.min(100, batchSize))]
  );

  for (const row of dueRows) {
    summary.processed++;
    const queueId = Number(row.id);
    const attempts = Number(row.attempt_count || 0) + 1;

    let payload: StandardWebhookPayload | null = null;
    try {
      payload =
        typeof row.payload_json === 'string'
          ? (JSON.parse(row.payload_json) as StandardWebhookPayload)
          : (row.payload_json as StandardWebhookPayload);
    } catch {
      payload = null;
    }

    if (!payload) {
      await executeStatement(
        `UPDATE webhook_outbox_queue
         SET status = 'permanently_failed', last_error = 'Invalid payload_json'
         WHERE id = ?`,
        [queueId]
      );
      summary.permanentlyFailed++;
      continue;
    }

    const delivery = await transmitViaNextJsFetch(
      String(row.target_url),
      String(row.website_id),
      apiKey,
      payload,
      timeoutMs
    );

    const status = await updateOutboxQueueRow({
      queueId,
      attempts,
      maxAttempts,
      delivery,
    });

    if (status === 'delivered') summary.delivered++;
    else if (status === 'permanently_failed') summary.permanentlyFailed++;
    else summary.failed++;
  }

  return summary;
}

export async function retryNextJsOutboxById(
  queueId: number,
  config: NextJsWebsiteSenderConfig = {}
): Promise<{
  success: boolean;
  status: string;
  statusCode: number;
  error: string | null;
}> {
  await ensureWebhookSystemSchema();
  const apiKey = (config.apiKey || process.env.WEBHOOK_API_KEY || '').trim();
  if (!apiKey) {
    return {
      success: false,
      status: 'missing_api_key',
      statusCode: 0,
      error: 'WEBHOOK_API_KEY is not configured in .env.local.',
    };
  }

  const row = await queryOne<RowDataPacket>(
    `SELECT id, website_id, target_url, payload_json, attempt_count
     FROM webhook_outbox_queue
     WHERE id = ?
     LIMIT 1`,
    [queueId]
  );

  if (!row) {
    return {
      success: false,
      status: 'not_found',
      statusCode: 0,
      error: `Outbox item #${queueId} not found.`,
    };
  }

  const payload =
    typeof row.payload_json === 'string'
      ? (JSON.parse(row.payload_json) as StandardWebhookPayload)
      : (row.payload_json as StandardWebhookPayload);

  const attempts = Number(row.attempt_count || 0) + 1;
  const delivery = await transmitViaNextJsFetch(
    String(row.target_url),
    String(row.website_id),
    apiKey,
    payload,
    Math.max(2000, config.timeoutMs ?? 8000)
  );

  const finalStatus = await updateOutboxQueueRow({
    queueId,
    attempts,
    maxAttempts: Math.max(1, config.maxAttempts ?? 8),
    delivery,
    isManualRetry: true,
  });

  return {
    success: delivery.delivered,
    status: finalStatus,
    statusCode: delivery.statusCode,
    error: delivery.error,
  };
}

export async function listNextJsOutboxItems(
  limit: number = 30
): Promise<OutboxQueueItemPublic[]> {
  await ensureWebhookSystemSchema();
  const rows = await queryRows<RowDataPacket>(
    `SELECT id, event_id, website_id, target_url, event_type, local_lead_id,
            status, attempt_count, last_response_code, last_error,
            next_retry_at, delivered_at, created_at
     FROM webhook_outbox_queue
     ORDER BY id DESC
     LIMIT ?`,
    [Math.max(1, Math.min(100, limit))]
  );

  return rows.map((r) => ({
    id: Number(r.id),
    eventId: String(r.event_id),
    websiteId: String(r.website_id),
    targetUrl: String(r.target_url),
    eventType: String(r.event_type),
    localLeadId: String(r.local_lead_id),
    status: r.status as OutboxQueueItemPublic['status'],
    attemptCount: Number(r.attempt_count || 0),
    lastResponseCode:
      r.last_response_code !== null ? Number(r.last_response_code) : null,
    lastError: r.last_error ? String(r.last_error) : null,
    nextRetryAtIst: formatIstTimestamp(
      r.next_retry_at ? String(r.next_retry_at) : null
    ),
    deliveredAtIst: formatIstTimestamp(
      r.delivered_at ? String(r.delivered_at) : null
    ),
    createdAtIst:
      formatIstTimestamp(String(r.created_at)) || String(r.created_at),
  }));
}
