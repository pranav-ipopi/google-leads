import { NextRequest, NextResponse } from 'next/server';
import { executeStatement, queryOne } from '@/lib/db';
import { ApiError, redactSensitiveText } from '@/lib/security/validation';
import { containsNonDentalKeyword } from '@/lib/webhooks/dental';
import { normalizeAndValidateWebhookPayload } from '@/lib/webhooks/mapper';
import {
  ingestNormalizedWebhookEvent,
  recordWebhookDeliveryLog,
  type WebsiteLookupRow,
} from '@/lib/webhooks/processor';
import { ensureWebhookSystemSchema } from '@/lib/webhooks/schema';
import {
  checkSlidingWindowRateLimit,
  enforceProductionHttps,
  extractClientIp,
  extractWebhookApiKey,
  MAX_WEBHOOK_PAYLOAD_BYTES,
  sanitizeWebhookPayloadForLog,
  verifyWebsiteApiKeyHash,
} from '@/lib/webhooks/security';
import { WEBHOOK_TIMEZONE } from '@/lib/webhooks/time';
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

export async function GET() {
  return NextResponse.json(
    {
      success: false,
      error: {
        code: 'METHOD_NOT_ALLOWED',
        message:
          'Use HTTP POST with Content-Type: application/json and X-Webhook-Api-Key to deliver dental website leads.',
      },
    },
    { status: 405 }
  );
}

/**
 * POST /api/webhooks/receive
 * Central multi-website webhook receiver for external Next.js dental websites.
 */
export async function POST(request: NextRequest) {
  const startedAtMs = Date.now();
  const ipAddress = extractClientIp(request);
  let resolvedWebsiteId = 'UNKNOWN';
  let resolvedEventId: string | null = null;
  let resolvedEventType: string | null = null;
  let rawSanitizedPayload: unknown = null;
  let authenticatedWebsite: WebsiteLookupRow | null = null;

  try {
    // 1. Enforce HTTPS in production
    enforceProductionHttps(request);

    // 2. Per-IP sliding-window rate limit (180 req/min per IP)
    const ipRate = checkSlidingWindowRateLimit(`ip:${ipAddress}`, 180);
    if (!ipRate.allowed) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: 'RATE_LIMITED',
            message: `Too many webhook requests from this IP. Retry after ${ipRate.retryAfterSeconds}s.`,
          },
        },
        {
          status: 429,
          headers: { 'Retry-After': String(ipRate.retryAfterSeconds) },
        }
      );
    }

    // 3. Enforce Content-Length & raw payload byte ceiling (64 KB)
    const declaredLength = Number(request.headers.get('content-length') || 0);
    if (declaredLength > MAX_WEBHOOK_PAYLOAD_BYTES) {
      throw new ApiError(
        413,
        'PAYLOAD_TOO_LARGE',
        `Webhook payload exceeds maximum allowed size of ${MAX_WEBHOOK_PAYLOAD_BYTES} bytes.`
      );
    }

    const rawText = await request.text();
    if (!rawText.trim()) {
      throw new ApiError(
        400,
        'EMPTY_BODY',
        'Request body cannot be empty. Expected JSON webhook payload.'
      );
    }
    if (Buffer.byteLength(rawText, 'utf8') > MAX_WEBHOOK_PAYLOAD_BYTES) {
      throw new ApiError(
        413,
        'PAYLOAD_TOO_LARGE',
        `Webhook payload exceeds maximum allowed size of ${MAX_WEBHOOK_PAYLOAD_BYTES} bytes.`
      );
    }

    let parsedBody: unknown;
    try {
      parsedBody = JSON.parse(rawText);
    } catch {
      throw new ApiError(
        400,
        'INVALID_JSON',
        'Invalid JSON in webhook request body.'
      );
    }

    rawSanitizedPayload = sanitizeWebhookPayloadForLog(parsedBody);

    if (
      !parsedBody ||
      typeof parsedBody !== 'object' ||
      Array.isArray(parsedBody)
    ) {
      throw new ApiError(
        400,
        'INVALID_PAYLOAD',
        'Webhook payload must be a JSON object.'
      );
    }

    const bodyRecord = parsedBody as Record<string, unknown>;
    const headerWebsiteId = (request.headers.get('x-website-id') || '').trim();
    const rawSiteId = String(
      bodyRecord.website_id ?? headerWebsiteId ?? ''
    ).trim();

    if (!rawSiteId) {
      throw new ApiError(
        400,
        'MISSING_WEBSITE_ID',
        'Missing required "website_id" in JSON payload (or X-Website-Id header).'
      );
    }

    resolvedWebsiteId = rawSiteId.toUpperCase().slice(0, 64);
    resolvedEventId = bodyRecord.event_id
      ? String(bodyRecord.event_id).trim().slice(0, 191)
      : null;
    resolvedEventType = bodyRecord.event
      ? String(bodyRecord.event).trim().toLowerCase().slice(0, 64)
      : 'new_lead';

    // Per-website sliding-window rate limit (120 req/min per website_id)
    const siteRate = checkSlidingWindowRateLimit(
      `site:${resolvedWebsiteId}`,
      120
    );
    if (!siteRate.allowed) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: 'RATE_LIMITED',
            message: `Rate limit exceeded for website_id "${resolvedWebsiteId}". Retry after ${siteRate.retryAfterSeconds}s.`,
          },
        },
        {
          status: 429,
          headers: { 'Retry-After': String(siteRate.retryAfterSeconds) },
        }
      );
    }

    await ensureWebhookSystemSchema();

    // 4. Look up registered website by `website_id`
    const website = await queryOne<WebsiteLookupRow>(
      `SELECT id, dealer_id, website_name, website_id, website_url, site_category,
              api_key_hash, supported_events, field_mapping, status
       FROM websites
       WHERE website_id = ?
       LIMIT 1`,
      [resolvedWebsiteId]
    );

    if (!website) {
      await recordWebhookDeliveryLog({
        websiteId: resolvedWebsiteId,
        eventId: resolvedEventId,
        eventType: resolvedEventType,
        requestStatus: 'rejected',
        responseCode: 404,
        processingTimeMs: Date.now() - startedAtMs,
        ipAddress,
        payload: rawSanitizedPayload,
        errorMessage: `Unregistered website_id "${resolvedWebsiteId}".`,
      });
      throw new ApiError(
        404,
        'WEBSITE_NOT_REGISTERED',
        `Website "${resolvedWebsiteId}" is not registered in the central webhook hub.`
      );
    }

    // 5. Authenticate using the website's unique API key (constant-time SHA-256 comparison)
    const providedApiKey = extractWebhookApiKey(request);
    if (!providedApiKey) {
      await recordWebhookDeliveryLog({
        websiteId: website.website_id,
        eventId: resolvedEventId,
        eventType: resolvedEventType,
        requestStatus: 'rejected',
        responseCode: 401,
        processingTimeMs: Date.now() - startedAtMs,
        ipAddress,
        payload: rawSanitizedPayload,
        errorMessage: 'Missing X-Webhook-Api-Key header.',
      });
      throw new ApiError(
        401,
        'MISSING_API_KEY',
        'Missing API key. Pass your website secret key in the X-Webhook-Api-Key header.'
      );
    }

    if (!verifyWebsiteApiKeyHash(providedApiKey, website.api_key_hash)) {
      await recordWebhookDeliveryLog({
        websiteId: website.website_id,
        eventId: resolvedEventId,
        eventType: resolvedEventType,
        requestStatus: 'rejected',
        responseCode: 401,
        processingTimeMs: Date.now() - startedAtMs,
        ipAddress,
        payload: rawSanitizedPayload,
        errorMessage: 'Invalid API key signature for website.',
      });
      throw new ApiError(
        401,
        'INVALID_API_KEY',
        'Invalid API key for the specified website_id.'
      );
    }

    authenticatedWebsite = website;

    // 6. Enforce dental-only website eligibility & active status
    if (
      website.site_category !== 'dental' ||
      containsNonDentalKeyword(
        `${website.website_name} ${website.website_id} ${website.website_url}`
      )
    ) {
      await recordWebhookDeliveryLog({
        websiteId: website.website_id,
        eventId: resolvedEventId,
        eventType: resolvedEventType,
        requestStatus: 'rejected',
        responseCode: 403,
        processingTimeMs: Date.now() - startedAtMs,
        ipAddress,
        payload: rawSanitizedPayload,
        errorMessage: 'Non-dental website rejected by dental-only webhook policy.',
      });
      throw new ApiError(
        403,
        'DENTAL_SITE_ONLY',
        'Central webhook intake is restricted strictly to dental-based websites.'
      );
    }

    if (website.status !== 'active') {
      await recordWebhookDeliveryLog({
        websiteId: website.website_id,
        eventId: resolvedEventId,
        eventType: resolvedEventType,
        requestStatus: 'rejected',
        responseCode: 403,
        processingTimeMs: Date.now() - startedAtMs,
        ipAddress,
        payload: rawSanitizedPayload,
        errorMessage: 'Website integration status is currently inactive.',
      });
      throw new ApiError(
        403,
        'WEBSITE_INACTIVE',
        `Website "${website.website_id}" is currently inactive. Activate it in the Webhook Management dashboard to accept leads.`
      );
    }

    // 7. Verify supported event type
    const supportedEvents = parseJsonSafe<string[]>(website.supported_events, [
      'new_lead',
    ]).map((e) => String(e).trim().toLowerCase());

    if (
      supportedEvents.length > 0 &&
      resolvedEventType &&
      !supportedEvents.includes(resolvedEventType)
    ) {
      await recordWebhookDeliveryLog({
        websiteId: website.website_id,
        eventId: resolvedEventId,
        eventType: resolvedEventType,
        requestStatus: 'rejected',
        responseCode: 422,
        processingTimeMs: Date.now() - startedAtMs,
        ipAddress,
        payload: rawSanitizedPayload,
        errorMessage: `Event "${resolvedEventType}" is not enabled for this website. Enabled: ${supportedEvents.join(', ')}.`,
      });
      throw new ApiError(
        422,
        'UNSUPPORTED_EVENT',
        `Event "${resolvedEventType}" is not configured for website "${website.website_id}".`
      );
    }

    // 8. Normalize & validate payload fields (applying custom + dental column mapping)
    const customMapping = parseJsonSafe<FieldMappingConfig | null>(
      website.field_mapping,
      null
    );
    const normalized = normalizeAndValidateWebhookPayload(
      parsedBody,
      website.website_id,
      customMapping
    );

    // 9. Transactionally deduplicate & store in `webhook_events`, `leads`, and `webhook_logs`
    const outcome = await ingestNormalizedWebhookEvent({
      website,
      normalized,
      rawSanitizedPayload,
      ipAddress,
      startedAtMs,
    });

    return NextResponse.json(
      {
        success: true,
        status: outcome.status,
        duplicate: outcome.status === 'duplicate',
        event_id: outcome.eventId,
        website_id: outcome.websiteId,
        lead_id: outcome.leadId,
        timezone: WEBHOOK_TIMEZONE,
        message: outcome.message,
      },
      { status: outcome.httpStatus }
    );
  } catch (error) {
    // If an authenticated website sent a payload that failed validation or DB ingestion,
    // record a failed `webhook_events` + `webhook_logs` row so admins can inspect & manually retry it
    if (authenticatedWebsite) {
      const safeErrMsg =
        error instanceof Error
          ? redactSensitiveText(error.message).slice(0, 1000)
          : 'Webhook processing error';
      const statusCode = error instanceof ApiError ? error.statusCode : 500;

      if (resolvedEventId && rawSanitizedPayload) {
        try {
          await executeStatement(
            `INSERT INTO webhook_events
              (event_id, website_id, event_type, payload, processing_status, error_message, received_at)
             VALUES (?, ?, ?, ?, 'failed', ?, UTC_TIMESTAMP())
             ON DUPLICATE KEY UPDATE
               error_message = IF(processing_status = 'processed', error_message, VALUES(error_message))`,
            [
              resolvedEventId,
              authenticatedWebsite.website_id,
              resolvedEventType || 'new_lead',
              JSON.stringify(rawSanitizedPayload),
              safeErrMsg,
            ]
          );
        } catch {
          // Ignore secondary event-log persistence error
        }
      }

      // Avoid double-logging 403/422 rejections already logged above
      const code = error instanceof ApiError ? error.code : '';
      if (
        !['DENTAL_SITE_ONLY', 'WEBSITE_INACTIVE', 'UNSUPPORTED_EVENT'].includes(
          code
        )
      ) {
        await recordWebhookDeliveryLog({
          websiteId: authenticatedWebsite.website_id,
          eventId: resolvedEventId,
          eventType: resolvedEventType,
          requestStatus: 'failed',
          responseCode: statusCode,
          processingTimeMs: Date.now() - startedAtMs,
          ipAddress,
          payload: rawSanitizedPayload,
          errorMessage: safeErrMsg,
        });
      }
    }

    const statusCode = error instanceof ApiError ? error.statusCode : 500;
    const errCode =
      error instanceof ApiError ? error.code : 'INTERNAL_WEBHOOK_ERROR';
    const safeMessage =
      error instanceof ApiError
        ? redactSensitiveText(error.message)
        : 'An internal error occurred while processing the webhook.';

    return NextResponse.json(
      {
        success: false,
        error: {
          code: errCode,
          message: safeMessage,
        },
      },
      { status: statusCode }
    );
  }
}
