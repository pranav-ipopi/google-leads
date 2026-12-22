import { NextRequest, NextResponse } from 'next/server';
import type { RowDataPacket } from 'mysql2/promise';
import { executeStatement, queryOne, queryRows } from '@/lib/db';
import {
  buildDealerAccessFilter,
  requireAuth,
} from '@/lib/security/auth';
import { encryptSecret } from '@/lib/security/encryption';
import {
  ApiError,
  handleApiError,
  parseOptionalPositiveInt,
  sanitizeText,
} from '@/lib/security/validation';
import { ensureAllDentalClinicsConnected } from '@/lib/webhooks/auto-provision';
import {
  assertDentalWebsiteDetails,
  listEligibleDentalClinics,
  verifyEligibleDentalDealerId,
} from '@/lib/webhooks/dental';
import { mapWebsiteRowToPublic } from '@/lib/webhooks/processor';
import { ensureWebhookSystemSchema } from '@/lib/webhooks/schema';
import {
  generateWebsiteApiCredentials,
  normalizeOrGenerateWebsiteId,
  resolvePublicWebhookEndpointUrl,
} from '@/lib/webhooks/security';
import { WEBHOOK_TIMEZONE } from '@/lib/webhooks/time';
import type { FieldMappingConfig } from '@/types/webhooks';

/**
 * GET /api/webhooks/websites
 * Lists all registered Next.js dental websites (never exposes raw API keys)
 * plus eligible dental clinics for linking.
 */
export async function GET(request: NextRequest) {
  try {
    const user = await requireAuth();
    await ensureWebhookSystemSchema();
    if (user.role === 'super_admin') {
      // Auto-connect any active dental clinics that do not yet have a registered website connection
      await ensureAllDentalClinicsConnected(user);
    }

    const scope = buildDealerAccessFilter(user, 'w.dealer_id');

    const rows = await queryRows<RowDataPacket>(
      `SELECT
         w.id,
         w.dealer_id,
         d.dealer_name,
         w.website_name,
         w.website_id,
         w.website_url,
         w.site_category,
         w.framework,
         w.database_type,
         w.api_key_prefix,
         w.supported_events,
         w.field_mapping,
         w.status,
         w.last_webhook_received,
         w.created_at,
         w.updated_at,
         COALESCE(lc.total_leads, 0) AS total_leads,
         COALESCE(lg.successful_webhooks, 0) AS successful_webhooks,
         COALESCE(lg.failed_webhooks, 0) AS failed_webhooks,
         COALESCE(ev.pending_webhooks, 0) AS pending_webhooks
       FROM websites w
       LEFT JOIN dealers d ON d.id = w.dealer_id
       LEFT JOIN (
         SELECT website_id, COUNT(*) AS total_leads
         FROM leads
         GROUP BY website_id
       ) lc ON lc.website_id = w.website_id
       LEFT JOIN (
         SELECT
           website_id,
           SUM(CASE WHEN request_status IN ('success', 'duplicate', 'retried') THEN 1 ELSE 0 END) AS successful_webhooks,
           SUM(CASE WHEN request_status IN ('failed', 'rejected') THEN 1 ELSE 0 END) AS failed_webhooks
         FROM webhook_logs
         GROUP BY website_id
       ) lg ON lg.website_id = w.website_id
       LEFT JOIN (
         SELECT
           website_id,
           SUM(CASE WHEN processing_status = 'pending' THEN 1 ELSE 0 END) AS pending_webhooks
         FROM webhook_events
         GROUP BY website_id
       ) ev ON ev.website_id = w.website_id
       WHERE w.site_category = 'dental' AND ${scope.sql}
       ORDER BY w.website_name ASC, w.id DESC`,
      scope.params
    );

    const dentalClinics = await listEligibleDentalClinics(user);
    const webhookEndpointUrl = resolvePublicWebhookEndpointUrl(
      request.nextUrl.origin
    );

    return NextResponse.json({
      success: true,
      timezone: WEBHOOK_TIMEZONE,
      webhookEndpointUrl,
      websites: rows.map(mapWebsiteRowToPublic),
      dentalClinics,
    });
  } catch (error) {
    return handleApiError(error);
  }
}

/**
 * POST /api/webhooks/websites
 * Registers a new Next.js dental website and returns its newly generated API key ONCE.
 */
export async function POST(request: NextRequest) {
  try {
    const user = await requireAuth({ roles: ['super_admin'] });
    await ensureWebhookSystemSchema();

    const body = (await request.json()) as {
      action?: 'connect_all_dental';
      websiteName?: string;
      websiteId?: string;
      websiteUrl?: string;
      dealerId?: number | string | null;
      framework?: string;
      databaseType?: string;
      supportedEvents?: string[];
      fieldMapping?: FieldMappingConfig | null;
      status?: 'active' | 'inactive';
    };

    if (body.action === 'connect_all_dental') {
      const syncSummary = await ensureAllDentalClinicsConnected(user);
      return NextResponse.json({
        success: true,
        ...syncSummary,
        message:
          syncSummary.newlyCreated > 0
            ? `Connected ${syncSummary.newlyCreated} new dental clinic website(s) (${syncSummary.connectedTotal} total active dental sites).`
            : `All ${syncSummary.connectedTotal} dental clinic websites are already connected.`,
      });
    }

    const websiteName = sanitizeText(body.websiteName, 191);
    if (!websiteName) {
      throw new ApiError(
        400,
        'VALIDATION_ERROR',
        'Website name is required.'
      );
    }

    const rawUrl = sanitizeText(body.websiteUrl, 500);
    if (!rawUrl) {
      throw new ApiError(400, 'VALIDATION_ERROR', 'Website URL is required.');
    }
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(
        /^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`
      );
    } catch {
      throw new ApiError(
        400,
        'VALIDATION_ERROR',
        'Invalid Website URL format (expected https://yourclinic.com).'
      );
    }
    const websiteUrl = parsedUrl.toString().replace(/\/+$/, '');

    const websiteId = normalizeOrGenerateWebsiteId(body.websiteId, websiteName);

    // Enforce dental-only website restriction
    assertDentalWebsiteDetails({ websiteName, websiteId, websiteUrl });

    const dealerId = parseOptionalPositiveInt(
      body.dealerId !== null && body.dealerId !== undefined
        ? String(body.dealerId)
        : null,
      'dealerId'
    );
    if (dealerId !== undefined) {
      await verifyEligibleDentalDealerId(dealerId);
    }

    const existing = await queryOne<RowDataPacket>(
      `SELECT id FROM websites WHERE website_id = ? LIMIT 1`,
      [websiteId]
    );
    if (existing) {
      throw new ApiError(
        409,
        'DUPLICATE_WEBSITE_ID',
        `A dental website with Website ID "${websiteId}" is already registered.`
      );
    }

    const framework = sanitizeText(body.framework, 64) || 'Next.js';
    const databaseType = sanitizeText(body.databaseType, 64) || 'MySQL';
    const status = body.status === 'inactive' ? 'inactive' : 'active';

    const supportedEvents = Array.isArray(body.supportedEvents)
      ? Array.from(
          new Set(
            body.supportedEvents
              .map((e) => String(e).trim().toLowerCase())
              .filter(Boolean)
          )
        )
      : ['new_lead'];
    if (supportedEvents.length === 0) {
      supportedEvents.push('new_lead');
    }

    let cleanMapping: FieldMappingConfig | null = null;
    if (body.fieldMapping && typeof body.fieldMapping === 'object') {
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
      if (Object.keys(m).length > 0) {
        cleanMapping = m;
      }
    }

    const { rawApiKey, apiKeyHash, apiKeyPrefix } =
      generateWebsiteApiCredentials();
    let encryptedKey: string | null = null;
    try {
      encryptedKey = encryptSecret(rawApiKey);
    } catch {
      encryptedKey = null;
    }

    const insertRes = await executeStatement(
      `INSERT INTO websites
        (dealer_id, website_name, website_id, website_url, site_category, framework, database_type,
         api_key_hash, api_key_prefix, api_key_encrypted, supported_events, field_mapping, status)
       VALUES (?, ?, ?, ?, 'dental', ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        dealerId ?? null,
        websiteName,
        websiteId,
        websiteUrl,
        framework,
        databaseType,
        apiKeyHash,
        apiKeyPrefix,
        encryptedKey,
        JSON.stringify(supportedEvents),
        cleanMapping ? JSON.stringify(cleanMapping) : null,
        status,
      ]
    );

    const createdRow = await queryOne<RowDataPacket>(
      `SELECT w.*, d.dealer_name
       FROM websites w
       LEFT JOIN dealers d ON d.id = w.dealer_id
       WHERE w.id = ?
       LIMIT 1`,
      [Number(insertRes.insertId)]
    );

    const webhookUrl = resolvePublicWebhookEndpointUrl(request.nextUrl.origin);

    return NextResponse.json(
      {
        success: true,
        website: createdRow ? mapWebsiteRowToPublic(createdRow) : null,
        issuedCredentials: {
          websiteId,
          apiKey: rawApiKey,
          webhookUrl,
        },
        message:
          'Dental website registered. Copy the API key now — only its SHA-256 hash is stored and it cannot be viewed again.',
      },
      { status: 201 }
    );
  } catch (error) {
    return handleApiError(error);
  }
}
