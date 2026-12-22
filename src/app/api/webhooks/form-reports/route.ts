import { NextRequest, NextResponse } from 'next/server';
import type { RowDataPacket } from 'mysql2/promise';
import { executeStatement, queryOne, queryRows } from '@/lib/db';
import { buildCsvDocument } from '@/lib/format';
import { ensureLeadRemarksSchema } from '@/lib/google-ads/lead-remarks-schema';
import {
  buildDealerAccessFilter,
  canAccessDealer,
  getCurrentUser,
  requireAuth,
} from '@/lib/security/auth';
import { ApiError, handleApiError } from '@/lib/security/validation';
import {
  CATEGORY_LABELS,
  mapDatabaseRowToFormReport,
  parseJsonSafe,
  parseMysqlUtcToMs,
  type FormReportCategory,
  type FormReportFieldItem,
  type FormReportLeadRow,
} from '@/lib/webhooks/form-reports-helpers';
import { normalizeAndValidateWebhookPayload } from '@/lib/webhooks/mapper';
import {
  ingestNormalizedWebhookEvent,
  type WebsiteLookupRow,
} from '@/lib/webhooks/processor';
import { ensureWebhookSystemSchema } from '@/lib/webhooks/schema';
import {
  extractClientIp,
  extractWebhookApiKey,
  sanitizeWebhookPayloadForLog,
  verifyWebsiteApiKeyHash,
} from '@/lib/webhooks/security';
import {
  istDateRangeToUtcMysqlBounds,
  WEBHOOK_TIMEZONE,
} from '@/lib/webhooks/time';
import type { FieldMappingConfig } from '@/types/webhooks';

export type {
  FormReportCategory,
  FormReportFieldItem,
  FormReportLeadRow,
};

function getCurrentIstMonthRange(): { startDate: string; endDate: string } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: WEBHOOK_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const y = parts.find((p) => p.type === 'year')?.value || '2026';
  const m = parts.find((p) => p.type === 'month')?.value || '01';
  const lastDay = new Date(Number(y), Number(m), 0).getDate();
  return {
    startDate: `${y}-${m}-01`,
    endDate: `${y}-${m}-${String(lastDay).padStart(2, '0')}`,
  };
}

function getDailyLeadsWindowEpochMs(): { startMs: number; endMs: number } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: WEBHOOK_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const y = parts.find((p) => p.type === 'year')?.value || '2026';
  const m = parts.find((p) => p.type === 'month')?.value || '01';
  const d = parts.find((p) => p.type === 'day')?.value || '01';
  const today10AmIstMs = new Date(`${y}-${m}-${d}T10:00:00+05:30`).getTime();
  const yesterday10AmIstMs = today10AmIstMs - 24 * 60 * 60 * 1000;
  return { startMs: yesterday10AmIstMs, endMs: today10AmIstMs };
}

/**
 * GET /api/webhooks/form-reports
 * Returns all website form reports (Appointment, Banner Form, Request An Appointment, Contact Us, Daily Leads)
 * with complete submitted form details, module summary cards, filtering, and CSV export.
 */
export async function GET(request: NextRequest) {
  try {
    const user = await requireAuth();
    await ensureWebhookSystemSchema();
    await ensureLeadRemarksSchema();

    const isSuper = user.role === 'super_admin';
    const siteScope = buildDealerAccessFilter(user, 'w.dealer_id');

    const sp = request.nextUrl.searchParams;
    const websiteId = (sp.get('websiteId') || 'ALL').trim().toUpperCase();
    const category = (sp.get('category') || 'all').trim().toLowerCase();
    const statusFilter = (sp.get('status') || 'all').trim();
    const search = (sp.get('search') || '').trim().toLowerCase();
    const rangeMode = (sp.get('rangeMode') || 'all').trim().toLowerCase();
    const format = (sp.get('format') || 'json').trim().toLowerCase();
    const page = Math.max(1, Number(sp.get('page') || 1));
    const pageSize =
      format === 'csv'
        ? 5000
        : Math.min(200, Math.max(10, Number(sp.get('pageSize') || 25)));

    const istMonth = getCurrentIstMonthRange();
    const rawStart =
      rangeMode === 'month'
        ? istMonth.startDate
        : rangeMode === 'custom'
          ? sp.get('startDate')
          : null;
    const rawEnd =
      rangeMode === 'month'
        ? istMonth.endDate
        : rangeMode === 'custom'
          ? sp.get('endDate')
          : null;

    const { startUtc: selStartUtc, endUtc: selEndUtc } =
      istDateRangeToUtcMysqlBounds(rawStart, rawEnd);
    const { startUtc: monthStartUtc, endUtc: monthEndUtc } =
      istDateRangeToUtcMysqlBounds(istMonth.startDate, istMonth.endDate);
    const selStartMs = selStartUtc ? parseMysqlUtcToMs(selStartUtc) : null;
    const selEndMs = selEndUtc ? parseMysqlUtcToMs(selEndUtc) : null;
    const monthStartMs = monthStartUtc ? parseMysqlUtcToMs(monthStartUtc) : 0;
    const monthEndMs = monthEndUtc
      ? parseMysqlUtcToMs(monthEndUtc)
      : Number.MAX_SAFE_INTEGER;
    const dailyWindow = getDailyLeadsWindowEpochMs();

    const whereClauses: string[] = [isSuper ? '1 = 1' : siteScope.sql];
    const whereParams: unknown[] = isSuper ? [] : [...siteScope.params];

    if (websiteId && websiteId !== 'ALL') {
      whereClauses.push('l.website_id = ?');
      whereParams.push(websiteId);
    }

    const rows = await queryRows<RowDataPacket>(
      `SELECT
         l.*,
         w.website_name,
         d.dealer_name,
         g.id AS portal_lead_id,
         g.lead_status AS portal_lead_status,
         g.is_scheduled AS portal_is_scheduled,
         g.last_remark AS portal_last_remark
       FROM leads l
       LEFT JOIN websites w ON w.website_id = l.website_id
       LEFT JOIN dealers d ON d.id = COALESCE(l.dealer_id, w.dealer_id)
       LEFT JOIN google_ads_leads g
         ON g.external_lead_id = LEFT(CONCAT('webhook:', l.website_id, ':', l.local_lead_id), 191)
       WHERE ${whereClauses.join(' AND ')}
       ORDER BY COALESCE(l.event_created_at, l.received_at) DESC, l.id DESC
       LIMIT 5000`,
      whereParams
    );

    const mappedAll = rows.map(mapDatabaseRowToFormReport);

    const moduleStats: Record<
      FormReportCategory,
      {
        selected: number;
        thisMonth: number;
        allTime: number;
        scheduled: number;
        notScheduled: number;
        noStatus: number;
      }
    > = {
      appointment: {
        selected: 0,
        thisMonth: 0,
        allTime: 0,
        scheduled: 0,
        notScheduled: 0,
        noStatus: 0,
      },
      banner_appointment: {
        selected: 0,
        thisMonth: 0,
        allTime: 0,
        scheduled: 0,
        notScheduled: 0,
        noStatus: 0,
      },
      request_appointment: {
        selected: 0,
        thisMonth: 0,
        allTime: 0,
        scheduled: 0,
        notScheduled: 0,
        noStatus: 0,
      },
      contact: {
        selected: 0,
        thisMonth: 0,
        allTime: 0,
        scheduled: 0,
        notScheduled: 0,
        noStatus: 0,
      },
    };

    let selectedTotal = 0;
    let thisMonthTotal = 0;
    const allTimeTotal = mappedAll.length;
    let dailyPendingCount = 0;

    for (const item of mappedAll) {
      const cat = item.formCategory;
      moduleStats[cat].allTime += 1;

      const inMonth =
        item._epochMs >= monthStartMs && item._epochMs <= monthEndMs;
      if (inMonth) {
        moduleStats[cat].thisMonth += 1;
        thisMonthTotal += 1;
      }

      const inSelected =
        (selStartMs === null || item._epochMs >= selStartMs) &&
        (selEndMs === null || item._epochMs <= selEndMs);
      if (inSelected) {
        moduleStats[cat].selected += 1;
        selectedTotal += 1;
        if (item.leadStatus === 'Scheduled') {
          moduleStats[cat].scheduled += 1;
        } else if (item.leadStatus === 'Not Scheduled') {
          moduleStats[cat].notScheduled += 1;
        } else {
          moduleStats[cat].noStatus += 1;
        }
      }

      if (
        item._epochMs >= dailyWindow.startMs &&
        item._epochMs <= dailyWindow.endMs &&
        item.leadStatus === 'No Status'
      ) {
        dailyPendingCount += 1;
      }
    }

    const matchesSearch = (item: FormReportLeadRow) => {
      if (!search) return true;
      const haystack = [
        item.customerName,
        item.phone,
        item.rawPhone,
        item.email || '',
        item.subject || '',
        item.service || '',
        item.message || '',
        item.formName,
        item.formCategoryLabel,
        item.formType || '',
        item.websiteName,
        item.websiteId,
        item.localLeadId,
        ...item.allFields.map((f) => `${f.label} ${f.value}`),
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(search);
    };

    // Always compute Scheduled / Not Scheduled / No Status totals across ALL forms
    // (respecting selected website, date range, and search — never narrowed by a single form tab or Daily Queue)
    let scheduledCount = 0;
    let notScheduledCount = 0;
    let noStatusCount = 0;
    let allFormsTotal = 0;
    for (const item of mappedAll) {
      const inSelected =
        (selStartMs === null || item._epochMs >= selStartMs) &&
        (selEndMs === null || item._epochMs <= selEndMs);
      if (!inSelected || !matchesSearch(item)) continue;
      allFormsTotal += 1;
      if (item.leadStatus === 'Scheduled') {
        scheduledCount += 1;
      } else if (item.leadStatus === 'Not Scheduled') {
        notScheduledCount += 1;
      } else {
        noStatusCount += 1;
      }
    }

    const preStatusFiltered = mappedAll.filter((item) => {
      if (category === 'daily_leads') {
        if (
          item._epochMs < dailyWindow.startMs ||
          item._epochMs > dailyWindow.endMs ||
          item.leadStatus !== 'No Status'
        ) {
          return false;
        }
      } else {
        if (
          (selStartMs !== null && item._epochMs < selStartMs) ||
          (selEndMs !== null && item._epochMs > selEndMs)
        ) {
          return false;
        }
        if (category !== 'all' && item.formCategory !== category) {
          return false;
        }
      }

      return matchesSearch(item);
    });

    const filtered =
      statusFilter === 'all'
        ? preStatusFiltered
        : preStatusFiltered.filter((item) => item.leadStatus === statusFilter);

    if (format === 'csv') {
      const headers = [
        'S.No',
        'Submitted Time (IST)',
        'Dental Website',
        'Website ID',
        'Form Report',
        'Form Type',
        'Local ID',
        'Patient Name',
        'Phone Number',
        'Email',
        'Subject',
        'Service / Treatment',
        'Preferred Date',
        'Preferred Time',
        'Message',
        'Status',
        'Page URL',
        'All Form Fields',
      ];
      const csvRows = filtered.map((item, idx) => [
        idx + 1,
        item.submittedAtIst,
        item.websiteName,
        item.websiteId,
        item.formCategoryLabel,
        item.formType || '',
        item.localLeadId,
        item.customerName,
        item.rawPhone || item.phone,
        item.email || '',
        item.subject || '',
        item.service || '',
        item.preferredDate || '',
        item.preferredTime || '',
        item.message || '',
        item.leadStatus,
        item.pageUrl || item.pagePath || '',
        item.allFields.map((f) => `${f.label}: ${f.value}`).join(' | '),
      ]);
      const csv = buildCsvDocument(headers, csvRows);
      return new NextResponse(csv, {
        status: 200,
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="dental-form-reports-${websiteId.toLowerCase()}-${category}.csv"`,
        },
      });
    }

    const total = filtered.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const offset = (page - 1) * pageSize;
    const pagedLeads: FormReportLeadRow[] = filtered
      .slice(offset, offset + pageSize)
      .map(({ _epochMs: _unused, ...clean }) => {
        void _unused;
        return clean;
      });

    const websites = await queryRows<RowDataPacket>(
      `SELECT website_id, website_name, website_url, status
       FROM websites w
       WHERE w.site_category = 'dental' AND (${isSuper ? '1 = 1' : siteScope.sql})
       ORDER BY w.website_name ASC`,
      isSuper ? [] : [...siteScope.params]
    );

    return NextResponse.json({
      success: true,
      timezone: WEBHOOK_TIMEZONE,
      range: {
        mode: rangeMode,
        startDate: rawStart,
        endDate: rawEnd,
        currentMonthStart: istMonth.startDate,
        currentMonthEnd: istMonth.endDate,
      },
      summary: {
        selectedTotal,
        thisMonthTotal,
        allTimeTotal,
        dailyPendingCount,
        statusCounts: {
          scheduledCount,
          notScheduledCount,
          noStatusCount,
          total: allFormsTotal,
        },
        modules: [
          {
            category: 'appointment' as const,
            title: 'Appointment',
            subtitle: 'Popup & Direct Appointment Form',
            selectedCount: moduleStats.appointment.selected,
            thisMonthCount: moduleStats.appointment.thisMonth,
            allTimeCount: moduleStats.appointment.allTime,
            scheduledCount: moduleStats.appointment.scheduled,
            notScheduledCount: moduleStats.appointment.notScheduled,
            noStatusCount: moduleStats.appointment.noStatus,
          },
          {
            category: 'banner_appointment' as const,
            title: 'Banner Form',
            subtitle: 'Home & Service Banner Forms',
            selectedCount: moduleStats.banner_appointment.selected,
            thisMonthCount: moduleStats.banner_appointment.thisMonth,
            allTimeCount: moduleStats.banner_appointment.allTime,
            scheduledCount: moduleStats.banner_appointment.scheduled,
            notScheduledCount: moduleStats.banner_appointment.notScheduled,
            noStatusCount: moduleStats.banner_appointment.noStatus,
          },
          {
            category: 'request_appointment' as const,
            title: 'Request An Appointment',
            subtitle: 'Appointment Landing Page Form',
            selectedCount: moduleStats.request_appointment.selected,
            thisMonthCount: moduleStats.request_appointment.thisMonth,
            allTimeCount: moduleStats.request_appointment.allTime,
            scheduledCount: moduleStats.request_appointment.scheduled,
            notScheduledCount: moduleStats.request_appointment.notScheduled,
            noStatusCount: moduleStats.request_appointment.noStatus,
          },
          {
            category: 'contact' as const,
            title: 'Contact Us',
            subtitle: 'Contact Page Enquiry Form',
            selectedCount: moduleStats.contact.selected,
            thisMonthCount: moduleStats.contact.thisMonth,
            allTimeCount: moduleStats.contact.allTime,
            scheduledCount: moduleStats.contact.scheduled,
            notScheduledCount: moduleStats.contact.notScheduled,
            noStatusCount: moduleStats.contact.noStatus,
          },
        ],
      },
      websites: websites.map((w) => ({
        websiteId: String(w.website_id),
        websiteName: String(w.website_name),
        websiteUrl: String(w.website_url),
        status: String(w.status),
      })),
      page,
      pageSize,
      total,
      totalPages,
      leads: pagedLeads,
    });
  } catch (error) {
    return handleApiError(error);
  }
}

/**
 * POST /api/webhooks/form-reports
 * Creates / submits a complete Dental Website Form Report Lead (`appointment`, `banner_appointment`,
 * `request_appointment`, or `contact`). Supports EITHER portal Bearer token auth (`Authorization: Bearer <token>`)
 * OR website API key auth (`X-Webhook-Api-Key: whk_dental_...`).
 */
export async function POST(request: NextRequest) {
  const startedAtMs = Date.now();
  try {
    await ensureWebhookSystemSchema();
    await ensureLeadRemarksSchema();

    const ipAddress = extractClientIp(request);
    const body = (await request.json()) as Record<string, unknown>;

    const requestedSiteId = String(
      body.websiteId || body.website_id || ''
    )
      .trim()
      .toUpperCase();
    if (!requestedSiteId) {
      throw new ApiError(
        400,
        'MISSING_WEBSITE_ID',
        'websiteId (e.g. "CARE_DENTAL", "PARK_ROW_DENTAL") is required.'
      );
    }

    const website = await queryOne<WebsiteLookupRow>(
      `SELECT id, dealer_id, website_name, website_id, website_url, site_category,
              api_key_hash, supported_events, field_mapping, status
       FROM websites
       WHERE website_id = ?
       LIMIT 1`,
      [requestedSiteId]
    );
    if (!website || website.site_category !== 'dental') {
      throw new ApiError(
        404,
        'WEBSITE_NOT_FOUND',
        `Dental website "${requestedSiteId}" is not registered.`
      );
    }
    if (website.status !== 'active') {
      throw new ApiError(
        403,
        'WEBSITE_INACTIVE',
        `Dental website "${requestedSiteId}" is currently inactive.`
      );
    }

    // Authenticate via EITHER X-Webhook-Api-Key OR signed-in user session/Bearer token
    const incomingWebhookKey = request.headers.get('x-webhook-api-key') || request.headers.get('x-api-key');
    if (incomingWebhookKey && incomingWebhookKey.trim()) {
      const validKey = verifyWebsiteApiKeyHash(
        incomingWebhookKey.trim(),
        website.api_key_hash
      );
      if (!validKey) {
        throw new ApiError(
          401,
          'INVALID_WEBHOOK_KEY',
          'Invalid X-Webhook-Api-Key for this dental website.'
        );
      }
    } else {
      const sessionUser = await getCurrentUser();
      if (sessionUser) {
        if (
          sessionUser.role !== 'super_admin' &&
          (!website.dealer_id ||
            !canAccessDealer(sessionUser, Number(website.dealer_id)))
        ) {
          throw new ApiError(
            403,
            'FORBIDDEN',
            'You do not have permission to create leads for this dental clinic.'
          );
        }
      } else {
        // Check if Authorization: Bearer <whk_dental_...> was passed as webhook key
        const bearerKey = extractWebhookApiKey(request);
        if (
          !bearerKey ||
          !verifyWebsiteApiKeyHash(bearerKey, website.api_key_hash)
        ) {
          throw new ApiError(
            401,
            'UNAUTHORIZED',
            'Provide a valid portal Bearer token (POST /api/auth/login) or X-Webhook-Api-Key header.'
          );
        }
      }
    }

    const dataIn =
      body.data && typeof body.data === 'object' && !Array.isArray(body.data)
        ? (body.data as Record<string, unknown>)
        : body;

    const rawCat = String(
      dataIn.formCategory || dataIn.form_category || 'appointment'
    )
      .trim()
      .toLowerCase();
    const formCategory: FormReportCategory =
      rawCat === 'banner_appointment' ||
      rawCat === 'request_appointment' ||
      rawCat === 'contact'
        ? rawCat
        : 'appointment';

    const formName = String(
      dataIn.formName ||
        dataIn.form_name ||
        CATEGORY_LABELS[formCategory]
    ).trim();
    const formType =
      dataIn.formType || dataIn.form_type || dataIn.type
        ? String(dataIn.formType || dataIn.form_type || dataIn.type).trim()
        : null;
    const rawPhone = String(
      dataIn.phone || dataIn.mobile || dataIn.tel || ''
    ).trim();
    const customerName = String(
      dataIn.name || dataIn.customerName || dataIn.patient_name || ''
    ).trim();
    const email = dataIn.email ? String(dataIn.email).trim() : null;
    const subject = dataIn.subject ? String(dataIn.subject).trim() : null;
    const service =
      dataIn.service || dataIn.treatment || dataIn.model
        ? String(dataIn.service || dataIn.treatment || dataIn.model).trim()
        : null;
    const preferredDate =
      dataIn.preferredDate || dataIn.preferred_date || dataIn.date
        ? String(
            dataIn.preferredDate || dataIn.preferred_date || dataIn.date
          ).trim()
        : null;
    const preferredTime =
      dataIn.preferredTime || dataIn.preferred_time || dataIn.time
        ? String(
            dataIn.preferredTime || dataIn.preferred_time || dataIn.time
          ).trim()
        : null;
    const location = dataIn.location ? String(dataIn.location).trim() : null;
    const message = dataIn.message ? String(dataIn.message).trim() : null;
    const pageUrl =
      dataIn.pageUrl || dataIn.page_url
        ? String(dataIn.pageUrl || dataIn.page_url).trim()
        : website.website_url;

    const localLeadId = String(
      dataIn.localLeadId ||
        dataIn.local_lead_id ||
        `${formCategory}_${Date.now()}`
    ).trim();
    const eventId = String(
      body.event_id ||
        body.eventId ||
        `${website.website_id.toLowerCase()}_api_${localLeadId}`
    ).trim();

    // Build ordered complete form_fields array if caller didn't supply one explicitly
    let formFields: FormReportFieldItem[] = [];
    if (Array.isArray(dataIn.form_fields) || Array.isArray(dataIn.formFields)) {
      const rawArr = (dataIn.form_fields || dataIn.formFields) as unknown[];
      formFields = rawArr
        .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
        .map((x) => ({
          label: String(x.label || x.name || 'Field'),
          name: String(x.name || x.label || 'field'),
          value: String(x.value ?? ''),
        }))
        .filter((x) => x.value.trim() !== '');
    }
    if (formFields.length === 0) {
      if (customerName) formFields.push({ label: 'Name', name: 'name', value: customerName });
      if (rawPhone) formFields.push({ label: 'Phone Number', name: 'phone', value: rawPhone });
      if (email) formFields.push({ label: 'Email', name: 'email', value: email });
      if (subject) formFields.push({ label: 'Subject', name: 'subject', value: subject });
      if (service) formFields.push({ label: 'Service / Treatment', name: 'service', value: service });
      if (preferredDate) formFields.push({ label: 'Preferred Date', name: 'preferred_date', value: preferredDate });
      if (preferredTime) formFields.push({ label: 'Preferred Time', name: 'preferred_time', value: preferredTime });
      if (formType) formFields.push({ label: 'Form Type', name: 'type', value: formType });
      if (location) formFields.push({ label: 'Location', name: 'location', value: location });
      if (message) formFields.push({ label: 'Message', name: 'message', value: message });
    }

    let pagePath = '/';
    try {
      pagePath = new URL(pageUrl).pathname || '/';
    } catch {
      pagePath = '/';
    }

    const envelope = {
      event_id: eventId,
      website_id: website.website_id,
      event: 'new_lead',
      data: {
        local_lead_id: localLeadId,
        name: customerName,
        phone: rawPhone,
        raw_phone: rawPhone,
        email,
        model: service || subject || (message ? message.slice(0, 120) : formName),
        location,
        subject,
        service,
        preferred_date: preferredDate,
        preferred_time: preferredTime,
        message,
        form_category: formCategory,
        form_name: formName,
        form_type: formType,
        page_url: pageUrl,
        page_path: pagePath,
        form_fields: formFields,
        source: String(dataIn.source || `${formName} (${pagePath})`),
      },
      created_at: body.created_at || body.createdAt || new Date().toISOString(),
    };

    const customMapping = parseJsonSafe<FieldMappingConfig | null>(
      website.field_mapping,
      null
    );
    const normalized = normalizeAndValidateWebhookPayload(
      envelope,
      website.website_id,
      customMapping
    );

    const outcome = await ingestNormalizedWebhookEvent({
      website,
      normalized,
      rawSanitizedPayload: sanitizeWebhookPayloadForLog(envelope),
      ipAddress,
      startedAtMs,
    });

    const createdRow = outcome.leadId
      ? await queryOne<RowDataPacket>(
          `SELECT
             l.*,
             w.website_name,
             d.dealer_name,
             g.id AS portal_lead_id,
             g.lead_status AS portal_lead_status,
             g.is_scheduled AS portal_is_scheduled,
             g.last_remark AS portal_last_remark
           FROM leads l
           LEFT JOIN websites w ON w.website_id = l.website_id
           LEFT JOIN dealers d ON d.id = COALESCE(l.dealer_id, w.dealer_id)
           LEFT JOIN google_ads_leads g
             ON g.external_lead_id = LEFT(CONCAT('webhook:', l.website_id, ':', l.local_lead_id), 191)
           WHERE l.id = ?
           LIMIT 1`,
          [outcome.leadId]
        )
      : null;

    let formReport: FormReportLeadRow | null = null;
    if (createdRow) {
      const { _epochMs: _unused, ...clean } =
        mapDatabaseRowToFormReport(createdRow);
      void _unused;
      formReport = clean;
    }

    return NextResponse.json(
      {
        success: true,
        status: outcome.status,
        duplicate: outcome.status === 'duplicate',
        leadId: outcome.leadId,
        eventId: outcome.eventId,
        websiteId: outcome.websiteId,
        timezone: WEBHOOK_TIMEZONE,
        formReport,
      },
      { status: outcome.httpStatus }
    );
  } catch (error) {
    return handleApiError(error);
  }
}

/**
 * PATCH /api/webhooks/form-reports
 * Updates the CRM status (`Scheduled`, `Not Scheduled`, `No Status`) for a website form lead
 * across both `leads.raw_data` and `google_ads_leads`.
 */
export async function PATCH(request: NextRequest) {
  try {
    const user = await requireAuth();
    if (!['super_admin', 'dealer_admin', 'analyst'].includes(user.role)) {
      throw new ApiError(403, 'FORBIDDEN', 'Insufficient permissions.');
    }

    await ensureWebhookSystemSchema();
    await ensureLeadRemarksSchema();

    const body = (await request.json()) as {
      leadId?: number;
      leadStatus?: string;
    };
    const leadId = Number(body.leadId);
    if (!Number.isInteger(leadId) || leadId <= 0) {
      throw new ApiError(400, 'INVALID_ID', 'Valid leadId is required.');
    }

    const nextStatus = String(body.leadStatus || '').trim();
    if (!['Scheduled', 'Not Scheduled', 'No Status'].includes(nextStatus)) {
      throw new ApiError(
        400,
        'INVALID_STATUS',
        'Status must be Scheduled, Not Scheduled, or No Status.'
      );
    }

    const row = await queryOne<RowDataPacket>(
      `SELECT l.*, w.dealer_id AS site_dealer_id
       FROM leads l
       LEFT JOIN websites w ON w.website_id = l.website_id
       WHERE l.id = ?
       LIMIT 1`,
      [leadId]
    );
    if (!row) {
      throw new ApiError(404, 'NOT_FOUND', 'Website form lead not found.');
    }

    const resolvedDealerId = row.dealer_id
      ? Number(row.dealer_id)
      : row.site_dealer_id
        ? Number(row.site_dealer_id)
        : null;

    if (
      user.role !== 'super_admin' &&
      (!resolvedDealerId || !canAccessDealer(user, resolvedDealerId))
    ) {
      throw new ApiError(403, 'FORBIDDEN', 'Access denied for this clinic.');
    }

    const raw = parseJsonSafe<Record<string, unknown>>(row.raw_data, {});
    raw.crm_status = nextStatus;

    await executeStatement(`UPDATE leads SET raw_data = ? WHERE id = ?`, [
      JSON.stringify(raw),
      leadId,
    ]);

    const isScheduledVal =
      nextStatus === 'Scheduled'
        ? 'Yes'
        : nextStatus === 'Not Scheduled'
          ? 'No'
          : null;
    const extId = `webhook:${String(row.website_id)}:${String(row.local_lead_id)}`.slice(
      0,
      191
    );

    await executeStatement(
      `UPDATE google_ads_leads
       SET lead_status = ?,
           is_scheduled = ?,
           remark_updated_at = UTC_TIMESTAMP()
       WHERE external_lead_id = ?`,
      [nextStatus, isScheduledVal, extId]
    );

    return NextResponse.json({
      success: true,
      leadId,
      leadStatus: nextStatus,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
