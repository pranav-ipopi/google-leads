import { NextRequest, NextResponse } from 'next/server';
import type { RowDataPacket } from 'mysql2/promise';
import { executeStatement, queryOne, queryRows } from '@/lib/db';
import { createClientNotification } from '@/lib/notifications/schema';
import { resolveDateRange, toMySqlDateTime } from '@/lib/dates';
import { buildCsvDocument } from '@/lib/format';
import {
  ensureLeadRemarksSchema,
  LEAD_CRM_STATUSES,
  normalizeLeadScheduleStatus,
} from '@/lib/google-ads/lead-remarks-schema';
import {
  buildDealerAccessFilter,
  canAccessDealer,
  getCurrentUser,
  requireAuth,
  verifyDealerApiKey,
} from '@/lib/security/auth';
import { sha256Hex } from '@/lib/security/encryption';
import {
  ApiError,
  handleApiError,
  normalizePhoneNumber,
  parseOptionalPositiveInt,
  parsePositiveInt,
  sanitizeText,
  validateEmailAddress,
} from '@/lib/security/validation';
import type { GoogleAdsLeadRow, LeadSource, LeadStatus } from '@/types/ads';

const VALID_LEAD_STATUSES: LeadStatus[] = LEAD_CRM_STATUSES;

function mapLeadRow(r: RowDataPacket): GoogleAdsLeadRow {
  let parsedCustom: Record<string, string> | null = null;
  if (r.raw_custom_fields) {
    try {
      parsedCustom =
        typeof r.raw_custom_fields === 'string'
          ? (JSON.parse(r.raw_custom_fields) as Record<string, string>)
          : (r.raw_custom_fields as Record<string, string>);
    } catch {
      parsedCustom = null;
    }
  }

  return {
    id: Number(r.id),
    accountId: r.account_id ? Number(r.account_id) : null,
    accountName: r.account_name ? String(r.account_name) : null,
    dealerId: Number(r.dealer_id),
    dealerName: String(r.dealer_name || ''),
    campaignId: r.campaign_id ? String(r.campaign_id) : null,
    campaignName: r.campaign_name ? String(r.campaign_name) : null,
    externalLeadId: r.external_lead_id ? String(r.external_lead_id) : null,
    leadFormId: r.lead_form_id ? String(r.lead_form_id) : null,
    leadFormName: r.lead_form_name ? String(r.lead_form_name) : null,
    customerName: r.customer_name ? String(r.customer_name) : null,
    phone: r.phone ? String(r.phone) : null,
    email: r.email ? String(r.email) : null,
    vehicle: r.vehicle ? String(r.vehicle) : null,
    gclid: r.gclid ? String(r.gclid) : null,
    gbraid: r.gbraid ? String(r.gbraid) : null,
    wbraid: r.wbraid ? String(r.wbraid) : null,
    campaignSource: r.campaign_source ? String(r.campaign_source) : null,
    landingPage: r.landing_page ? String(r.landing_page) : null,
    leadSource: r.lead_source as LeadSource,
    leadStatus: normalizeLeadScheduleStatus(r.is_scheduled, r.lead_status),
    consentGranted: Boolean(r.consent_granted),
    adTrackingConsent: Boolean(r.ad_tracking_consent),
    notes: r.notes ? String(r.notes) : null,
    lastRemark: r.last_remark ? String(r.last_remark) : null,
    isNewPatient:
      r.is_new_patient === 'Yes' || r.is_new_patient === 'No'
        ? r.is_new_patient
        : null,
    isScheduled:
      r.is_scheduled === 'Yes' || r.is_scheduled === 'No'
        ? r.is_scheduled
        : null,
    nextFollowUpDate: r.next_follow_up_date
      ? String(r.next_follow_up_date).slice(0, 10)
      : null,
    remarkUpdatedAt: r.remark_updated_at ? String(r.remark_updated_at) : null,
    customFields: parsedCustom,
    submittedAt: String(r.submitted_at),
    createdAt: String(r.created_at),
  };
}

/**
 * GET /api/google-ads/leads
 * Lists Google Ads Lead Form & Website-Generated leads with dealership, campaign,
 * date, source, status filters, name/mobile search, pagination, and CSV export.
 */
export async function GET(request: NextRequest) {
  try {
    const user = await requireAuth();
    await ensureLeadRemarksSchema();
    const sp = request.nextUrl.searchParams;

    const dealerId = parseOptionalPositiveInt(sp.get('dealerId'), 'dealerId');
    const accountId = parseOptionalPositiveInt(sp.get('accountId'), 'accountId');
    const campaignId = (sp.get('campaignId') || '').trim();
    const leadSource = (sp.get('leadSource') || '').trim();
    const leadStatus = (sp.get('leadStatus') || '').trim();
    const search = (sp.get('search') || '').trim();
    const format = (sp.get('format') || 'json').toLowerCase();

    const page = Math.max(1, Number(sp.get('page') || 1));
    const pageSize =
      format === 'csv'
        ? 5000
        : Math.min(100, Math.max(5, Number(sp.get('pageSize') || 20)));
    const offset = (page - 1) * pageSize;

    const scope = buildDealerAccessFilter(user, 'l.dealer_id', dealerId);

    // Resolve reporting timezone from the scoped Google Ads account (matching Google Ads UI & Overview KPIs)
    const tzScope = buildDealerAccessFilter(user, 'ga.dealer_id', dealerId);
    const tzParams: unknown[] = [...tzScope.params];
    let tzAcctClause = '';
    if (accountId !== undefined) {
      tzAcctClause = 'AND ga.id = ?';
      tzParams.push(accountId);
    }
    const tzRow = await queryOne<RowDataPacket>(
      `SELECT ga.timezone
       FROM google_ads_accounts ga
       WHERE ${tzScope.sql}
         AND ga.is_manager_account = 0
         ${tzAcctClause}
       ORDER BY ga.id ASC
       LIMIT 1`,
      tzParams
    );
    const accountTimezone = tzRow?.timezone
      ? String(tzRow.timezone)
      : 'America/Chicago';

    const dateRange = resolveDateRange({
      preset: sp.get('preset'),
      startDate: sp.get('startDate'),
      endDate: sp.get('endDate'),
      timezone: accountTimezone,
    });

    const whereClauses: string[] = [
      scope.sql,
      'DATE(l.submitted_at) BETWEEN ? AND ?',
    ];
    const whereParams: unknown[] = [
      ...scope.params,
      dateRange.startDate,
      dateRange.endDate,
    ];

    if (accountId !== undefined) {
      whereClauses.push('l.account_id = ?');
      whereParams.push(accountId);
    }

    if (campaignId && campaignId.toLowerCase() !== 'all') {
      whereClauses.push('l.campaign_id = ?');
      whereParams.push(campaignId);
    }

    // Lead CRM strictly shows Google Ads leads only (`google_lead_form`).
    // Website form submissions live exclusively under Website Form Reports (`/dashboard/form-reports`).
    void leadSource;
    whereClauses.push(`l.lead_source = 'google_lead_form'`);
    whereClauses.push(
      `(l.external_lead_id IS NULL OR l.external_lead_id NOT LIKE 'webhook:%')`
    );

    if (search) {
      whereClauses.push(
        '(l.customer_name LIKE ? OR l.phone LIKE ? OR l.email LIKE ? OR l.vehicle LIKE ? OR l.last_remark LIKE ?)'
      );
      const likeTerm = `%${search}%`;
      whereParams.push(likeTerm, likeTerm, likeTerm, likeTerm, likeTerm);
    }

    // Compute Scheduled / Not Scheduled / No Status breakdown before applying leadStatus filter
    const baseWhereClauses = [...whereClauses];
    const baseWhereParams = [...whereParams];

    if (
      leadStatus &&
      VALID_LEAD_STATUSES.includes(leadStatus as LeadStatus)
    ) {
      if (leadStatus === 'Scheduled') {
        whereClauses.push(`l.is_scheduled = 'Yes'`);
      } else if (leadStatus === 'Not Scheduled') {
        whereClauses.push(`l.is_scheduled = 'No'`);
      } else {
        whereClauses.push(`(l.is_scheduled IS NULL OR l.is_scheduled = '')`);
      }
    }

    const whereSql = whereClauses.join(' AND ');
    const baseWhereSql = baseWhereClauses.join(' AND ');

    const [countRow, statusSummaryRow] = await Promise.all([
      queryOne<RowDataPacket>(
        `SELECT COUNT(*) AS total
         FROM google_ads_leads l
         WHERE ${whereSql}`,
        whereParams
      ),
      queryOne<RowDataPacket>(
        `SELECT
           COUNT(*) AS total_all,
           COALESCE(SUM(CASE WHEN l.is_scheduled = 'Yes' THEN 1 ELSE 0 END), 0) AS scheduled_count,
           COALESCE(SUM(CASE WHEN l.is_scheduled = 'No' THEN 1 ELSE 0 END), 0) AS not_scheduled_count,
           COALESCE(SUM(CASE WHEN l.is_scheduled IS NULL OR l.is_scheduled = '' THEN 1 ELSE 0 END), 0) AS no_status_count
         FROM google_ads_leads l
         WHERE ${baseWhereSql}`,
        baseWhereParams
      ),
    ]);
    const total = Number(countRow?.total || 0);
    const statusCounts = {
      scheduledCount: Number(statusSummaryRow?.scheduled_count || 0),
      notScheduledCount: Number(statusSummaryRow?.not_scheduled_count || 0),
      noStatusCount: Number(statusSummaryRow?.no_status_count || 0),
      total: Number(statusSummaryRow?.total_all || 0),
    };

    const rows = await queryRows<RowDataPacket>(
      `SELECT
         l.*,
         d.dealer_name,
         ga.account_name,
         COALESCE(l.campaign_name, c.campaign_name) AS campaign_name
       FROM google_ads_leads l
       INNER JOIN dealers d ON d.id = l.dealer_id
       LEFT JOIN google_ads_accounts ga ON ga.id = l.account_id
       LEFT JOIN google_ads_campaigns c
         ON c.account_id = l.account_id AND c.campaign_id = l.campaign_id
       WHERE ${whereSql}
       ORDER BY l.submitted_at DESC, l.id DESC
       LIMIT ? OFFSET ?`,
      [...whereParams, pageSize, offset]
    );

    const leads = rows.map(mapLeadRow);

    if (format === 'csv') {
      const csv = buildCsvDocument(
        [
          'Lead ID',
          'Dealership',
          'Google Ads Account',
          'Lead Source',
          'Status',
          'Customer Name',
          'Phone',
          'Email',
          'Interested Vehicle',
          'Campaign ID',
          'Campaign Name',
          'Campaign Source',
          'Landing Page',
          'GCLID',
          'GBRAID',
          'WBRAID',
          'Consent Granted',
          'Ad Tracking Consent',
          'New Patient',
          'Scheduled',
          'Last Remark',
          'Next Follow-Up Date',
          'Remark Updated At',
          'Submitted At',
        ],
        leads.map((l) => [
          l.externalLeadId || l.id,
          l.dealerName,
          l.accountName || '',
          l.leadSource === 'google_lead_form'
            ? 'Google Lead Form'
            : 'Dealership Website',
          l.leadStatus,
          l.customerName || '',
          l.phone || '',
          l.email || '',
          l.vehicle || '',
          l.campaignId || '',
          l.campaignName || '',
          l.campaignSource || '',
          l.landingPage || '',
          l.gclid || '',
          l.gbraid || '',
          l.wbraid || '',
          l.consentGranted ? 'Yes' : 'No',
          l.adTrackingConsent ? 'Yes' : 'No',
          l.isNewPatient || '',
          l.isScheduled || '',
          l.lastRemark || '',
          l.nextFollowUpDate || '',
          l.remarkUpdatedAt || '',
          l.submittedAt,
        ])
      );

      return new NextResponse(csv, {
        status: 200,
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="google-ads-leads-${dateRange.startDate}-to-${dateRange.endDate}.csv"`,
        },
      });
    }

    return NextResponse.json({
      success: true,
      dateRange,
      statusCounts,
      pagination: {
        page,
        pageSize,
        total,
        totalPages: Math.max(1, Math.ceil(total / pageSize)),
      },
      leads,
    });
  } catch (error) {
    return handleApiError(error);
  }
}

/**
 * POST /api/google-ads/leads
 * Immediately records a Website-Generated Google Ads lead into MySQL.
 * Enforces dealership authentication (X-Dealer-Api-Key OR authenticated staff session),
 * customer PII consent, advertising identifier (GCLID/GBRAID/WBRAID) consent, and deduplication.
 */
export async function POST(request: NextRequest) {
  try {
    await ensureLeadRemarksSchema();
    const body = (await request.json()) as {
      dealerId?: number;
      accountId?: number | null;
      campaignId?: string | null;
      campaignName?: string | null;
      customerName?: string;
      phone?: string;
      email?: string | null;
      vehicle?: string | null;
      gclid?: string | null;
      gbraid?: string | null;
      wbraid?: string | null;
      campaignSource?: string | null;
      landingPage?: string | null;
      submittedAt?: string | null;
      leadStatus?: LeadStatus;
      consentGranted?: boolean;
      adTrackingConsent?: boolean;
      notes?: string | null;
    };

    const dealerId = parsePositiveInt(body.dealerId, 'dealerId');

    // Authorize either via Dealership Website API Key OR authenticated staff user
    const dealerApiKey = request.headers.get('x-dealer-api-key');
    let authorized = false;

    if (dealerApiKey) {
      authorized = await verifyDealerApiKey(dealerId, dealerApiKey);
      if (!authorized) {
        throw new ApiError(
          401,
          'INVALID_DEALER_API_KEY',
          'Invalid X-Dealer-Api-Key header for dealership website lead submission.'
        );
      }
    } else {
      const user = await getCurrentUser();
      if (
        user &&
        ['super_admin', 'dealer_admin', 'analyst'].includes(user.role) &&
        canAccessDealer(user, dealerId)
      ) {
        authorized = true;
      }
    }

    if (!authorized) {
      throw new ApiError(
        401,
        'UNAUTHORIZED',
        'Provide a valid X-Dealer-Api-Key header or sign in with an authorized dealership role.'
      );
    }

    // Consent & Privacy Control: require explicit customer form consent before persisting PII
    if (body.consentGranted !== true) {
      throw new ApiError(
        400,
        'CONSENT_REQUIRED',
        'Customer privacy consent (consentGranted: true) is required before storing personal contact information.'
      );
    }

    const customerName = sanitizeText(body.customerName, 191);
    const phone = normalizePhoneNumber(sanitizeText(body.phone, 64));
    const email = validateEmailAddress(sanitizeText(body.email, 191));
    const vehicle = sanitizeText(body.vehicle, 191);

    if (!customerName || (!phone && !email)) {
      throw new ApiError(
        400,
        'VALIDATION_ERROR',
        'customerName and at least one contact method (phone or email) are required.'
      );
    }

    // Privacy Control for Advertising Click Identifiers: strip GCLID/GBRAID/WBRAID unless adTrackingConsent is granted
    const adConsent = body.adTrackingConsent === true;
    const gclid = adConsent ? sanitizeText(body.gclid, 255) : null;
    const gbraid = adConsent ? sanitizeText(body.gbraid, 255) : null;
    const wbraid = adConsent ? sanitizeText(body.wbraid, 255) : null;

    const campaignId = sanitizeText(body.campaignId, 64);
    let campaignName = sanitizeText(body.campaignName, 255);
    let resolvedAccountId = body.accountId
      ? parsePositiveInt(body.accountId, 'accountId')
      : null;

    // Auto-match dealership's Google Ads account via campaignId or single connected account
    if (!resolvedAccountId && campaignId) {
      const matchedCampaign = await queryOne<RowDataPacket>(
        `SELECT c.account_id, c.campaign_name
         FROM google_ads_campaigns c
         INNER JOIN google_ads_accounts ga ON ga.id = c.account_id
         WHERE ga.dealer_id = ? AND c.campaign_id = ?
         LIMIT 1`,
        [dealerId, campaignId]
      );
      if (matchedCampaign) {
        resolvedAccountId = Number(matchedCampaign.account_id);
        if (!campaignName && matchedCampaign.campaign_name) {
          campaignName = String(matchedCampaign.campaign_name);
        }
      }
    }

    if (!resolvedAccountId) {
      const dealerAccounts = await queryRows<RowDataPacket>(
        `SELECT id FROM google_ads_accounts
         WHERE dealer_id = ? AND is_manager_account = 0
         ORDER BY connection_status = 'connected' DESC, id ASC
         LIMIT 2`,
        [dealerId]
      );
      if (dealerAccounts.length === 1) {
        resolvedAccountId = Number(dealerAccounts[0].id);
      }
    }

    const submittedAt = toMySqlDateTime(body.submittedAt);
    const submittedDateBucket = submittedAt.slice(0, 10);
    const leadStatus: LeadStatus =
      body.leadStatus && VALID_LEAD_STATUSES.includes(body.leadStatus)
        ? body.leadStatus
        : 'No Status';

    // Deduplication fingerprint prevents duplicate submissions from double-clicks / retries
    const dedupeFingerprint = sha256Hex(
      [
        'website_form',
        dealerId,
        phone || email || '',
        (vehicle || '').toLowerCase(),
        gclid || gbraid || wbraid || submittedDateBucket,
      ].join(':')
    );

    const existingDup = await queryOne<RowDataPacket>(
      `SELECT id FROM google_ads_leads WHERE dedupe_fingerprint = ? LIMIT 1`,
      [dedupeFingerprint]
    );

    if (existingDup) {
      return NextResponse.json({
        success: true,
        duplicate: true,
        leadId: Number(existingDup.id),
        message: 'Duplicate lead submission detected; existing record preserved.',
      });
    }

    const insertRes = await executeStatement(
      `INSERT INTO google_ads_leads
        (account_id, dealer_id, campaign_id, campaign_name, customer_name, phone, email, vehicle,
         gclid, gbraid, wbraid, campaign_source, landing_page, lead_source, lead_status,
         consent_granted, ad_tracking_consent, consent_timestamp, dedupe_fingerprint, notes, submitted_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'website_form', ?, 1, ?, UTC_TIMESTAMP(), ?, ?, ?)`,
      [
        resolvedAccountId,
        dealerId,
        campaignId,
        campaignName,
        customerName,
        phone,
        email,
        vehicle,
        gclid,
        gbraid,
        wbraid,
        sanitizeText(body.campaignSource, 191) || 'google_cpc',
        sanitizeText(body.landingPage, 1024),
        leadStatus,
        adConsent ? 1 : 0,
        dedupeFingerprint,
        sanitizeText(body.notes, 2000),
        submittedAt,
      ]
    );

    await createClientNotification({
      dealerId,
      sourceType: 'website_form',
      referenceKey: `manual_lead:${insertRes.insertId}`,
      title: `New Website Lead`,
      message: `${customerName || 'Patient'} (${phone || email || 'New Inquiry'}) submitted a form`,
      customerName,
      phone,
      actionUrl: '/dashboard/form-reports',
    });

    return NextResponse.json(
      {
        success: true,
        duplicate: false,
        leadId: Number(insertRes.insertId),
        message: 'Website lead recorded successfully.',
      },
      { status: 201 }
    );
  } catch (error) {
    return handleApiError(error);
  }
}
