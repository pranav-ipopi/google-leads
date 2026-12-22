import { NextRequest, NextResponse } from 'next/server';
import type { RowDataPacket } from 'mysql2/promise';
import { executeStatement, queryOne } from '@/lib/db';
import { toMySqlDateTime } from '@/lib/dates';
import {
  decryptSecret,
  sha256Hex,
  timingSafeCompare,
} from '@/lib/security/encryption';
import {
  ApiError,
  handleApiError,
  parsePositiveInt,
} from '@/lib/security/validation';

interface GoogleLeadWebhookColumn {
  column_id?: string;
  column_name?: string;
  string_value?: string;
}

interface GoogleLeadWebhookPayload {
  lead_id?: string;
  user_column_data?: GoogleLeadWebhookColumn[];
  api_version?: string;
  form_id?: string | number;
  campaign_id?: string | number;
  google_key?: string;
  is_test?: boolean;
  gcl_id?: string;
  gclid?: string;
  lead_submit_time?: string;
}

/**
 * POST /api/google-ads/leads/webhook?accountId=123
 * Near-real-time Google Ads Lead Form Webhook receiver.
 * Verifies Google's `google_key` against the account's AES-256-GCM encrypted webhook secret
 * and deduplicates via `lead_id`.
 */
export async function POST(request: NextRequest) {
  try {
    const accountId = parsePositiveInt(
      request.nextUrl.searchParams.get('accountId'),
      'accountId'
    );

    const account = await queryOne<RowDataPacket>(
      `SELECT id, dealer_id, customer_id, webhook_secret_encrypted
       FROM google_ads_accounts
       WHERE id = ?
       LIMIT 1`,
      [accountId]
    );

    if (!account || !account.webhook_secret_encrypted) {
      throw new ApiError(
        401,
        'WEBHOOK_NOT_CONFIGURED',
        'Lead Form webhook secret is not configured for this Google Ads account.'
      );
    }

    const expectedKey = decryptSecret(String(account.webhook_secret_encrypted));
    const payload = (await request.json()) as GoogleLeadWebhookPayload;
    const providedKey = (payload.google_key || '').trim();

    if (!providedKey || !timingSafeCompare(providedKey, expectedKey)) {
      throw new ApiError(
        401,
        'INVALID_GOOGLE_KEY',
        'Webhook verification failed: invalid google_key.'
      );
    }

    const externalLeadId = (payload.lead_id || '').trim().slice(0, 191);
    if (!externalLeadId) {
      throw new ApiError(
        400,
        'VALIDATION_ERROR',
        'Missing lead_id in Google Lead Form webhook payload.'
      );
    }

    let fullName = '';
    let firstName = '';
    let lastName = '';
    let phone: string | null = null;
    let email: string | null = null;
    let vehicle: string | null = null;
    const customMap: Record<string, string> = {};

    const cols = Array.isArray(payload.user_column_data)
      ? payload.user_column_data
      : [];

    for (const col of cols) {
      const id = (col.column_id || '').toUpperCase();
      const name = (col.column_name || '').trim();
      const val = (col.string_value || '').trim();
      if (!val) continue;

      if (id === 'FULL_NAME') fullName = val;
      else if (id === 'FIRST_NAME') firstName = val;
      else if (id === 'LAST_NAME') lastName = val;
      else if (id === 'PHONE_NUMBER' || id === 'WORK_PHONE') phone = phone || val;
      else if (id === 'EMAIL' || id === 'WORK_EMAIL') {
        email = email || val.toLowerCase();
      } else if (
        id.includes('VEHICLE') ||
        name.toLowerCase().includes('vehicle') ||
        name.toLowerCase().includes('model')
      ) {
        vehicle = vehicle || val;
      } else {
        customMap[name || id || 'field'] = val;
      }
    }

    if (!fullName && (firstName || lastName)) {
      fullName = `${firstName} ${lastName}`.trim();
    }

    const campaignId = payload.campaign_id
      ? String(payload.campaign_id).slice(0, 64)
      : null;
    const leadFormId = payload.form_id
      ? String(payload.form_id).slice(0, 64)
      : null;
    const gclid = (payload.gcl_id || payload.gclid || '').trim() || null;
    const submittedAt = toMySqlDateTime(payload.lead_submit_time);
    const dedupeFingerprint = sha256Hex(
      `google_lead_form:${account.customer_id}:${externalLeadId}`
    );

    await executeStatement(
      `INSERT INTO google_ads_leads
        (account_id, dealer_id, campaign_id, external_lead_id, lead_form_id,
         customer_name, phone, email, vehicle, gclid, campaign_source,
         lead_source, lead_status, consent_granted, ad_tracking_consent, consent_timestamp,
         dedupe_fingerprint, raw_custom_fields, notes, submitted_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Google Ads Lead Form Webhook',
               'google_lead_form', 'No Status', 1, 1, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         customer_name = COALESCE(VALUES(customer_name), customer_name),
         phone = COALESCE(VALUES(phone), phone),
         email = COALESCE(VALUES(email), email),
         vehicle = COALESCE(VALUES(vehicle), vehicle),
         gclid = COALESCE(VALUES(gclid), gclid)`,
      [
        Number(account.id),
        Number(account.dealer_id),
        campaignId,
        externalLeadId,
        leadFormId,
        fullName ? fullName.slice(0, 191) : null,
        phone ? phone.slice(0, 64) : null,
        email ? email.slice(0, 191) : null,
        vehicle ? vehicle.slice(0, 191) : null,
        gclid ? gclid.slice(0, 255) : null,
        submittedAt,
        dedupeFingerprint,
        Object.keys(customMap).length > 0 ? JSON.stringify(customMap) : null,
        payload.is_test ? 'Google Ads Webhook Test Lead' : null,
        submittedAt,
      ]
    );

    await executeStatement(
      `INSERT INTO google_ads_sync_logs
        (account_id, sync_type, sync_status, records_processed, started_at, completed_at)
       VALUES (?, 'webhook', 'completed', 1, UTC_TIMESTAMP(), UTC_TIMESTAMP())`,
      [Number(account.id)]
    );

    return NextResponse.json({ success: true, leadId: externalLeadId });
  } catch (error) {
    return handleApiError(error);
  }
}
