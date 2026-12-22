import { NextRequest, NextResponse } from 'next/server';
import type { RowDataPacket } from 'mysql2/promise';
import { executeStatement, queryOne, queryRows } from '@/lib/db';
import { canAccessDealer, requireAuth } from '@/lib/security/auth';
import { decryptSecret, encryptSecret } from '@/lib/security/encryption';
import {
  ApiError,
  handleApiError,
  parseOptionalPositiveInt,
  parsePositiveInt,
  sanitizeText,
} from '@/lib/security/validation';
import {
  assertDentalWebsiteDetails,
  verifyEligibleDentalDealerId,
} from '@/lib/webhooks/dental';
import { ensureWebhookSystemSchema } from '@/lib/webhooks/schema';
import {
  generateWebsiteApiCredentials,
  resolvePublicWebhookEndpointUrl,
} from '@/lib/webhooks/security';
import { formatIstTimestamp, WEBHOOK_TIMEZONE } from '@/lib/webhooks/time';
import { mapWebsiteRowToPublic } from '@/lib/webhooks/processor';
import type {
  CentralWebhookLeadItem,
  FieldMappingConfig,
  WebhookLogItem,
} from '@/types/webhooks';

function parseJsonSafe<T>(val: unknown, fallback: T): T {
  if (val === null || val === undefined) return fallback;
  if (typeof val === 'object') return val as T;
  if (typeof val === 'string') {
    try {
      return JSON.parse(val) as T;
    } catch {
      return fallback;
    }
  }
  return fallback;
}

/**
 * GET /api/webhooks/websites/[id]
 * Retrieves a dental website's details, webhook URL, delivery stats,
 * recent webhook logs, and recent received leads (never returns the raw secret key).
 */
export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireAuth();
    await ensureWebhookSystemSchema();
    const { id } = await context.params;
    const websiteRowId = parsePositiveInt(id, 'id');

    const row = await queryOne<RowDataPacket>(
      `SELECT
         w.*,
         d.dealer_name,
         (SELECT COUNT(*) FROM leads l WHERE l.website_id = w.website_id) AS total_leads,
         (SELECT COUNT(*) FROM webhook_logs lg WHERE lg.website_id = w.website_id AND lg.request_status IN ('success', 'duplicate', 'retried')) AS successful_webhooks,
         (SELECT COUNT(*) FROM webhook_logs lg WHERE lg.website_id = w.website_id AND lg.request_status IN ('failed', 'rejected')) AS failed_webhooks,
         (SELECT COUNT(*) FROM webhook_events ev WHERE ev.website_id = w.website_id AND ev.processing_status = 'pending') AS pending_webhooks
       FROM websites w
       LEFT JOIN dealers d ON d.id = w.dealer_id
       WHERE w.id = ? AND w.site_category = 'dental'
       LIMIT 1`,
      [websiteRowId]
    );

    if (!row) {
      throw new ApiError(
        404,
        'WEBSITE_NOT_FOUND',
        'Registered dental website was not found.'
      );
    }

    if (
      user.role !== 'super_admin' &&
      (!row.dealer_id || !canAccessDealer(user, Number(row.dealer_id)))
    ) {
      throw new ApiError(
        403,
        'FORBIDDEN_WEBSITE',
        'You do not have permission to view this dental website.'
      );
    }

    const website = mapWebsiteRowToPublic(row);

    const logRows = await queryRows<RowDataPacket>(
      `SELECT
         lg.id,
         ev.id AS event_row_id,
         lg.website_id,
         lg.event_id,
         lg.event_type,
         lg.request_status,
         ev.processing_status,
         lg.response_code,
         lg.processing_time_ms,
         lg.ip_address,
         lg.payload_snapshot,
         lg.error_message,
         COALESCE(ev.retry_count, 0) AS retry_count,
         lg.created_at
       FROM webhook_logs lg
       LEFT JOIN webhook_events ev
         ON ev.website_id = lg.website_id AND ev.event_id = lg.event_id
       WHERE lg.website_id = ?
       ORDER BY lg.id DESC
       LIMIT 20`,
      [website.websiteId]
    );

    const recentLogs: WebhookLogItem[] = logRows.map((lg) => {
      const payload = parseJsonSafe<Record<string, unknown> | null>(
        lg.payload_snapshot,
        null
      );
      const reqStatus = lg.request_status as WebhookLogItem['requestStatus'];
      return {
        id: Number(lg.id),
        eventRowId: lg.event_row_id ? Number(lg.event_row_id) : null,
        websiteId: String(lg.website_id),
        websiteName: website.websiteName,
        eventId: lg.event_id ? String(lg.event_id) : null,
        eventType: lg.event_type ? String(lg.event_type) : null,
        requestStatus: reqStatus,
        processingStatus: lg.processing_status
          ? (String(lg.processing_status) as WebhookLogItem['processingStatus'])
          : null,
        responseCode: Number(lg.response_code),
        processingTimeMs:
          lg.processing_time_ms !== null ? Number(lg.processing_time_ms) : null,
        ipAddress: lg.ip_address ? String(lg.ip_address) : null,
        payload,
        errorMessage: lg.error_message ? String(lg.error_message) : null,
        retryCount: Number(lg.retry_count || 0),
        canRetry:
          Boolean(payload) &&
          (reqStatus === 'failed' ||
            reqStatus === 'rejected' ||
            lg.processing_status === 'pending' ||
            lg.processing_status === 'failed'),
        createdAt: String(lg.created_at),
        createdAtIst:
          formatIstTimestamp(String(lg.created_at)) || String(lg.created_at),
      };
    });

    const leadRows = await queryRows<RowDataPacket>(
      `SELECT l.*, d.dealer_name
       FROM leads l
       LEFT JOIN dealers d ON d.id = l.dealer_id
       WHERE l.website_id = ?
       ORDER BY l.id DESC
       LIMIT 15`,
      [website.websiteId]
    );

    const recentLeads: CentralWebhookLeadItem[] = leadRows.map((l) => ({
      id: Number(l.id),
      websiteId: String(l.website_id),
      websiteName: website.websiteName,
      dealerId: l.dealer_id ? Number(l.dealer_id) : null,
      dealerName: l.dealer_name ? String(l.dealer_name) : null,
      eventId: l.event_id ? String(l.event_id) : null,
      localLeadId: String(l.local_lead_id),
      customerName: String(l.customer_name),
      phone: String(l.phone),
      email: l.email ? String(l.email) : null,
      model: l.model ? String(l.model) : null,
      location: l.location ? String(l.location) : null,
      source: String(l.source || 'Website'),
      rawData: parseJsonSafe<Record<string, unknown> | null>(l.raw_data, null),
      eventCreatedAt: l.event_created_at ? String(l.event_created_at) : null,
      eventCreatedAtIst: formatIstTimestamp(
        l.event_created_at ? String(l.event_created_at) : null
      ),
      receivedAt: String(l.received_at),
      receivedAtIst:
        formatIstTimestamp(String(l.received_at)) || String(l.received_at),
    }));

    const webhookEndpointUrl = resolvePublicWebhookEndpointUrl(
      request.nextUrl.origin
    );

    return NextResponse.json({
      success: true,
      timezone: WEBHOOK_TIMEZONE,
      webhookEndpointUrl,
      website,
      recentLogs,
      recentLeads,
    });
  } catch (error) {
    return handleApiError(error);
  }
}

/**
 * PATCH /api/webhooks/websites/[id]
 * Updates dental website metadata, toggles active/inactive status, or regenerates the API key.
 */
export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    await requireAuth({ roles: ['super_admin'] });
    await ensureWebhookSystemSchema();
    const { id } = await context.params;
    const websiteRowId = parsePositiveInt(id, 'id');

    const existing = await queryOne<RowDataPacket>(
      `SELECT * FROM websites WHERE id = ? AND site_category = 'dental' LIMIT 1`,
      [websiteRowId]
    );
    if (!existing) {
      throw new ApiError(
        404,
        'WEBSITE_NOT_FOUND',
        'Registered dental website was not found.'
      );
    }

    const body = (await request.json()) as {
      action?: 'regenerate_key' | 'reveal_key';
      websiteName?: string;
      websiteUrl?: string;
      dealerId?: number | string | null;
      framework?: string;
      databaseType?: string;
      supportedEvents?: string[];
      fieldMapping?: FieldMappingConfig | null;
      status?: 'active' | 'inactive';
    };

    // Action 0: Reveal stored API key to authenticated Super Admin for .env.local setup
    if (body.action === 'reveal_key') {
      const webhookUrl = resolvePublicWebhookEndpointUrl(
        request.nextUrl.origin
      );

      if (existing.api_key_encrypted) {
        try {
          const decryptedKey = decryptSecret(String(existing.api_key_encrypted));
          return NextResponse.json({
            success: true,
            issuedCredentials: {
              websiteId: String(existing.website_id),
              apiKey: decryptedKey,
              webhookUrl,
            },
            apiKeyMasked: String(existing.api_key_prefix),
          });
        } catch {
          // Fall through to issue & store a fresh encrypted key if decryption failed
        }
      }

      const { rawApiKey, apiKeyHash, apiKeyPrefix } =
        generateWebsiteApiCredentials();
      const encryptedKey = encryptSecret(rawApiKey);
      await executeStatement(
        `UPDATE websites SET api_key_hash = ?, api_key_prefix = ?, api_key_encrypted = ? WHERE id = ?`,
        [apiKeyHash, apiKeyPrefix, encryptedKey, websiteRowId]
      );

      return NextResponse.json({
        success: true,
        issuedCredentials: {
          websiteId: String(existing.website_id),
          apiKey: rawApiKey,
          webhookUrl,
        },
        apiKeyMasked: apiKeyPrefix,
      });
    }

    // Action 1: Regenerate secret API key
    if (body.action === 'regenerate_key') {
      const { rawApiKey, apiKeyHash, apiKeyPrefix } =
        generateWebsiteApiCredentials();
      let encryptedKey: string | null = null;
      try {
        encryptedKey = encryptSecret(rawApiKey);
      } catch {
        encryptedKey = null;
      }
      await executeStatement(
        `UPDATE websites SET api_key_hash = ?, api_key_prefix = ?, api_key_encrypted = ? WHERE id = ?`,
        [apiKeyHash, apiKeyPrefix, encryptedKey, websiteRowId]
      );

      const webhookUrl = resolvePublicWebhookEndpointUrl(
        request.nextUrl.origin
      );

      return NextResponse.json({
        success: true,
        issuedCredentials: {
          websiteId: String(existing.website_id),
          apiKey: rawApiKey,
          webhookUrl,
        },
        apiKeyMasked: apiKeyPrefix,
        message:
          'API key regenerated. Update WEBHOOK_API_KEY in the dental website Next.js .env.local file immediately.',
      });
    }

    // Action 2: Edit website settings / toggle status
    const updates: string[] = [];
    const params: unknown[] = [];

    const nextName =
      body.websiteName !== undefined
        ? sanitizeText(body.websiteName, 191)
        : String(existing.website_name);
    if (!nextName) {
      throw new ApiError(400, 'VALIDATION_ERROR', 'Website name cannot be empty.');
    }

    let nextUrl = String(existing.website_url);
    if (body.websiteUrl !== undefined) {
      const rawUrl = sanitizeText(body.websiteUrl, 500);
      if (!rawUrl) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Website URL cannot be empty.');
      }
      try {
        const parsed = new URL(
          /^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`
        );
        nextUrl = parsed.toString().replace(/\/+$/, '');
      } catch {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid Website URL format.');
      }
      updates.push('website_url = ?');
      params.push(nextUrl);
    }

    // Enforce dental-only website restriction on updated values
    assertDentalWebsiteDetails({
      websiteName: nextName,
      websiteId: String(existing.website_id),
      websiteUrl: nextUrl,
    });

    if (body.websiteName !== undefined) {
      updates.push('website_name = ?');
      params.push(nextName);
    }

    if (body.dealerId !== undefined) {
      if (body.dealerId === null || body.dealerId === '') {
        updates.push('dealer_id = NULL');
      } else {
        const dId = parseOptionalPositiveInt(String(body.dealerId), 'dealerId');
        if (dId !== undefined) {
          await verifyEligibleDentalDealerId(dId);
          updates.push('dealer_id = ?');
          params.push(dId);
        }
      }
    }

    if (body.framework !== undefined) {
      updates.push('framework = ?');
      params.push(sanitizeText(body.framework, 64) || 'Next.js');
    }

    if (body.databaseType !== undefined) {
      updates.push('database_type = ?');
      params.push(sanitizeText(body.databaseType, 64) || 'MySQL');
    }

    if (body.status !== undefined) {
      if (body.status !== 'active' && body.status !== 'inactive') {
        throw new ApiError(
          400,
          'VALIDATION_ERROR',
          'status must be "active" or "inactive".'
        );
      }
      updates.push('status = ?');
      params.push(body.status);
    }

    if (body.supportedEvents !== undefined) {
      const evs = Array.isArray(body.supportedEvents)
        ? Array.from(
            new Set(
              body.supportedEvents
                .map((e) => String(e).trim().toLowerCase())
                .filter(Boolean)
            )
          )
        : ['new_lead'];
      updates.push('supported_events = ?');
      params.push(JSON.stringify(evs.length > 0 ? evs : ['new_lead']));
    }

    if (body.fieldMapping !== undefined) {
      if (body.fieldMapping === null) {
        updates.push('field_mapping = NULL');
      } else if (typeof body.fieldMapping === 'object') {
        const m: FieldMappingConfig = {};
        for (const key of [
          'local_lead_id',
          'name',
          'phone',
          'email',
          'model',
          'location',
          'source',
        ] as const) {
          const v = sanitizeText(body.fieldMapping[key], 64);
          if (v) m[key] = v;
        }
        updates.push('field_mapping = ?');
        params.push(Object.keys(m).length > 0 ? JSON.stringify(m) : null);
      }
    }

    if (updates.length > 0) {
      params.push(websiteRowId);
      await executeStatement(
        `UPDATE websites SET ${updates.join(', ')} WHERE id = ?`,
        params
      );
    }

    const updated = await queryOne<RowDataPacket>(
      `SELECT
         w.*,
         d.dealer_name,
         (SELECT COUNT(*) FROM leads l WHERE l.website_id = w.website_id) AS total_leads,
         (SELECT COUNT(*) FROM webhook_logs lg WHERE lg.website_id = w.website_id AND lg.request_status IN ('success', 'duplicate', 'retried')) AS successful_webhooks,
         (SELECT COUNT(*) FROM webhook_logs lg WHERE lg.website_id = w.website_id AND lg.request_status IN ('failed', 'rejected')) AS failed_webhooks,
         (SELECT COUNT(*) FROM webhook_events ev WHERE ev.website_id = w.website_id AND ev.processing_status = 'pending') AS pending_webhooks
       FROM websites w
       LEFT JOIN dealers d ON d.id = w.dealer_id
       WHERE w.id = ?
       LIMIT 1`,
      [websiteRowId]
    );

    return NextResponse.json({
      success: true,
      website: updated ? mapWebsiteRowToPublic(updated) : null,
      message: 'Dental website configuration updated.',
    });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function DELETE(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    await requireAuth({ roles: ['super_admin'] });
    await ensureWebhookSystemSchema();
    const { id } = await context.params;
    const websiteRowId = parsePositiveInt(id, 'id');

    await executeStatement(
      `DELETE FROM websites WHERE id = ? AND site_category = 'dental'`,
      [websiteRowId]
    );

    return NextResponse.json({
      success: true,
      message: 'Dental website integration removed.',
    });
  } catch (error) {
    return handleApiError(error);
  }
}
