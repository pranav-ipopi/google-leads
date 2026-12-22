import { NextRequest, NextResponse } from 'next/server';
import type { RowDataPacket } from 'mysql2/promise';
import { queryOne } from '@/lib/db';
import { requireAuth } from '@/lib/security/auth';
import {
  ApiError,
  handleApiError,
  parseOptionalPositiveInt,
} from '@/lib/security/validation';
import { normalizeAndValidateWebhookPayload } from '@/lib/webhooks/mapper';
import {
  ingestNormalizedWebhookEvent,
  type WebsiteLookupRow,
} from '@/lib/webhooks/processor';
import { ensureWebhookSystemSchema } from '@/lib/webhooks/schema';
import type { FieldMappingConfig } from '@/types/webhooks';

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
 * POST /api/webhooks/retry
 * Manually re-processes a failed or pending webhook event from the Admin Dashboard
 * while preserving full duplicate protection on (website_id, event_id) and (website_id, local_lead_id).
 */
export async function POST(request: NextRequest) {
  const startedAtMs = Date.now();
  try {
    await requireAuth({ roles: ['super_admin'] });
    await ensureWebhookSystemSchema();

    const body = (await request.json()) as {
      logId?: number;
      eventRowId?: number;
    };

    const logId = parseOptionalPositiveInt(
      body.logId !== undefined ? String(body.logId) : null,
      'logId'
    );
    const eventRowId = parseOptionalPositiveInt(
      body.eventRowId !== undefined ? String(body.eventRowId) : null,
      'eventRowId'
    );

    if (!logId && !eventRowId) {
      throw new ApiError(
        400,
        'VALIDATION_ERROR',
        'Provide logId or eventRowId to retry.'
      );
    }

    let websiteId = '';
    let storedPayload: Record<string, unknown> | null = null;

    if (eventRowId) {
      const ev = await queryOne<RowDataPacket>(
        `SELECT website_id, payload FROM webhook_events WHERE id = ? LIMIT 1`,
        [eventRowId]
      );
      if (!ev) {
        throw new ApiError(404, 'EVENT_NOT_FOUND', 'Webhook event record not found.');
      }
      websiteId = String(ev.website_id);
      storedPayload = parseJsonSafe<Record<string, unknown> | null>(
        ev.payload,
        null
      );
    } else if (logId) {
      const lg = await queryOne<RowDataPacket>(
        `SELECT website_id, payload_snapshot FROM webhook_logs WHERE id = ? LIMIT 1`,
        [logId]
      );
      if (!lg) {
        throw new ApiError(404, 'LOG_NOT_FOUND', 'Webhook log record not found.');
      }
      websiteId = String(lg.website_id);
      storedPayload = parseJsonSafe<Record<string, unknown> | null>(
        lg.payload_snapshot,
        null
      );
    }

    if (!storedPayload) {
      throw new ApiError(
        422,
        'NO_STORED_PAYLOAD',
        'Cannot retry because no valid JSON payload snapshot was captured for this request.'
      );
    }

    const website = await queryOne<WebsiteLookupRow>(
      `SELECT id, dealer_id, website_name, website_id, website_url, site_category,
              api_key_hash, supported_events, field_mapping, status
       FROM websites
       WHERE website_id = ? AND site_category = 'dental'
       LIMIT 1`,
      [websiteId]
    );

    if (!website) {
      throw new ApiError(
        404,
        'WEBSITE_NOT_REGISTERED',
        `Dental website "${websiteId}" is not registered.`
      );
    }

    if (website.status !== 'active') {
      throw new ApiError(
        403,
        'WEBSITE_INACTIVE',
        `Activate "${website.website_name}" before retrying queued events.`
      );
    }

    const customMapping = parseJsonSafe<FieldMappingConfig | null>(
      website.field_mapping,
      null
    );
    const normalized = normalizeAndValidateWebhookPayload(
      storedPayload,
      website.website_id,
      customMapping
    );

    const outcome = await ingestNormalizedWebhookEvent({
      website,
      normalized,
      rawSanitizedPayload: storedPayload,
      ipAddress: 'admin-manual-retry',
      startedAtMs,
      isManualRetry: true,
    });

    return NextResponse.json({
      success: true,
      status: outcome.status,
      duplicate: outcome.status === 'duplicate',
      leadId: outcome.leadId,
      eventId: outcome.eventId,
      message:
        outcome.status === 'duplicate'
          ? 'Retry completed: lead already exists centrally (no duplicate created).'
          : 'Manual retry succeeded: dental lead stored centrally.',
    });
  } catch (error) {
    return handleApiError(error);
  }
}
