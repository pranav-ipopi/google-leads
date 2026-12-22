import { NextRequest, NextResponse } from 'next/server';
import { queryOne } from '@/lib/db';
import { sha256Hex } from '@/lib/security/encryption';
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
  sanitizeWebhookPayloadForLog,
} from '@/lib/webhooks/security';
import { WEBHOOK_TIMEZONE } from '@/lib/webhooks/time';
import type { FieldMappingConfig } from '@/types/webhooks';

const MAX_FORM_CAPTURE_BYTES = 16 * 1024;

function normalizeHostname(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(
      /^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`
    );
    return parsed.hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return null;
  }
}

function buildCorsHeaders(allowedOrigin: string): Record<string, string> {
  const originValue = allowedOrigin || '*';
  const headers: Record<string, string> = {
    'Access-Control-Allow-Origin': originValue,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Accept',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
  if (originValue !== '*') {
    headers['Access-Control-Allow-Credentials'] = 'true';
  }
  return headers;
}

export async function OPTIONS(request: NextRequest) {
  const origin = request.headers.get('origin') || '*';
  return new NextResponse(null, {
    status: 204,
    headers: buildCorsHeaders(origin),
  });
}

/**
 * POST /api/webhooks/form-capture
 * Zero-secret origin-verified form intake endpoint for the 16 registered dental websites.
 * Authenticates requests by strictly matching the browser's `Origin` / `Referer` domain
 * against the registered dental website's `website_url` in MySQL (never exposes API keys in browser JS).
 */
export async function POST(request: NextRequest) {
  const startedAtMs = Date.now();
  const ipAddress = extractClientIp(request);
  const requestOriginHeader = request.headers.get('origin') || '';
  const refererHeader = request.headers.get('referer') || '';
  const corsHeaders = buildCorsHeaders(requestOriginHeader || '*');

  let resolvedWebsiteId = 'UNKNOWN';
  let rawSanitizedPayload: unknown = null;

  try {
    enforceProductionHttps(request);

    // Strict per-IP rate limit for public browser form submissions (30/min per IP)
    const ipRate = checkSlidingWindowRateLimit(`form_ip:${ipAddress}`, 30);
    if (!ipRate.allowed) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: 'RATE_LIMITED',
            message: 'Too many form submissions. Please try again shortly.',
          },
        },
        { status: 429, headers: corsHeaders }
      );
    }

    const rawText = await request.text();
    if (!rawText.trim() || Buffer.byteLength(rawText, 'utf8') > MAX_FORM_CAPTURE_BYTES) {
      throw new ApiError(400, 'INVALID_PAYLOAD', 'Invalid or oversized form payload.');
    }

    let parsedBody: Record<string, unknown>;
    try {
      parsedBody = JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      throw new ApiError(400, 'INVALID_JSON', 'Invalid JSON payload.');
    }

    // Drop bot submissions that filled a hidden honeypot field
    if (parsedBody._hp && String(parsedBody._hp).trim() !== '') {
      return NextResponse.json(
        { success: true, ignored: true },
        { status: 200, headers: corsHeaders }
      );
    }

    rawSanitizedPayload = sanitizeWebhookPayloadForLog(parsedBody);
    const rawSiteId = String(parsedBody.website_id || '').trim().toUpperCase();
    if (!rawSiteId) {
      throw new ApiError(400, 'MISSING_WEBSITE_ID', 'Missing website_id.');
    }
    resolvedWebsiteId = rawSiteId.slice(0, 64);

    await ensureWebhookSystemSchema();

    const website = await queryOne<WebsiteLookupRow>(
      `SELECT id, dealer_id, website_name, website_id, website_url, site_category,
              api_key_hash, supported_events, field_mapping, status
       FROM websites
       WHERE website_id = ?
       LIMIT 1`,
      [resolvedWebsiteId]
    );

    if (!website) {
      throw new ApiError(
        404,
        'WEBSITE_NOT_REGISTERED',
        `Website "${resolvedWebsiteId}" is not registered.`
      );
    }

    if (
      website.site_category !== 'dental' ||
      website.status !== 'active' ||
      containsNonDentalKeyword(
        `${website.website_name} ${website.website_id} ${website.website_url}`
      )
    ) {
      throw new ApiError(
        403,
        'WEBSITE_INACTIVE_OR_NON_DENTAL',
        'Website integration is inactive or not eligible.'
      );
    }

    // Verify Origin / Referer domain strictly matches the registered LIVE dental website domain
    // (blocks localhost, 127.0.0.1, LAN IPs, and any unregistered domain)
    const expectedHost = normalizeHostname(website.website_url);
    const incomingHost =
      normalizeHostname(requestOriginHeader) || normalizeHostname(refererHeader);

    const aliasHostsBySite: Record<string, string[]> = {
      BRYAN_NAVASOTA_DENTAL: ['bryandentaltx.com', 'navasotadentaltx.com'],
      BROWNFIELD_DENTAL: ['brownfielddentaltx.com'],
      BROWNFIELD_DENTAL_02: ['brownfielddentaltx.com'],
      DELUXE_DENTAL_KILGORE: ['deluxedentaltx.com'],
      DELUXE_DENTAL_NACOGDOCHES: ['deluxedentaltx.com'],
    };
    const allowedHosts = [
      expectedHost,
      ...(aliasHostsBySite[website.website_id] || []),
    ].filter((h): h is string => Boolean(h));

    if (
      allowedHosts.length === 0 ||
      !incomingHost ||
      !allowedHosts.some(
        (host) => incomingHost === host || incomingHost.endsWith(`.${host}`)
      )
    ) {
      await recordWebhookDeliveryLog({
        websiteId: website.website_id,
        requestStatus: 'rejected',
        responseCode: 403,
        processingTimeMs: Date.now() - startedAtMs,
        ipAddress,
        payload: rawSanitizedPayload,
        errorMessage: `Origin domain mismatch (expected ${expectedHost || 'unknown'}, received ${incomingHost || 'none'}).`,
      });
      throw new ApiError(
        403,
        'ORIGIN_MISMATCH',
        'Form submission origin does not match the registered dental website domain.'
      );
    }

    const dataObj =
      parsedBody.data && typeof parsedBody.data === 'object'
        ? (parsedBody.data as Record<string, unknown>)
        : parsedBody;

    // Build deterministic local_lead_id & event_id (2-minute rapid double-click dedupe window)
    const phoneDigits = String(
      dataObj.phone || dataObj.mobile || dataObj.tel || ''
    ).replace(/\D/g, '');
    const nameKey = String(dataObj.name || '').trim().toLowerCase();
    const twoMinBucket = Math.floor(Date.now() / 120_000);
    const derivedLocalId =
      dataObj.local_lead_id ||
      `web_${sha256Hex(`${website.website_id}:${phoneDigits}:${nameKey}:${twoMinBucket}`).slice(0, 14)}`;
    const derivedEventId =
      parsedBody.event_id ||
      `${website.website_id.toLowerCase()}_form_${derivedLocalId}`;

    const enrichedPayload = {
      event_id: String(derivedEventId),
      website_id: website.website_id,
      event: String(parsedBody.event || 'new_lead'),
      data: {
        ...dataObj,
        local_lead_id: derivedLocalId,
      },
      created_at: parsedBody.created_at || new Date().toISOString(),
    };

    let customMapping: FieldMappingConfig | null = null;
    if (website.field_mapping) {
      customMapping =
        typeof website.field_mapping === 'string'
          ? (JSON.parse(website.field_mapping) as FieldMappingConfig)
          : (website.field_mapping as FieldMappingConfig);
    }

    const normalized = normalizeAndValidateWebhookPayload(
      enrichedPayload,
      website.website_id,
      customMapping
    );

    const outcome = await ingestNormalizedWebhookEvent({
      website,
      normalized,
      rawSanitizedPayload: sanitizeWebhookPayloadForLog(enrichedPayload),
      ipAddress,
      startedAtMs,
    });

    return NextResponse.json(
      {
        success: true,
        status: outcome.status,
        duplicate: outcome.status === 'duplicate',
        lead_id: outcome.leadId,
        timezone: WEBHOOK_TIMEZONE,
      },
      {
        status: outcome.httpStatus,
        headers: buildCorsHeaders(requestOriginHeader || website.website_url),
      }
    );
  } catch (error) {
    const statusCode = error instanceof ApiError ? error.statusCode : 500;
    const code = error instanceof ApiError ? error.code : 'FORM_CAPTURE_ERROR';
    const msg =
      error instanceof ApiError
        ? redactSensitiveText(error.message)
        : 'Unable to capture website enquiry.';

    return NextResponse.json(
      {
        success: false,
        error: { code, message: msg },
      },
      { status: statusCode, headers: corsHeaders }
    );
  }
}
