import { NextRequest, NextResponse } from 'next/server';
import type { RowDataPacket } from 'mysql2/promise';
import { queryOne, queryRows } from '@/lib/db';
import { resolveDateRange } from '@/lib/dates';
import { buildCsvDocument } from '@/lib/format';
import {
  buildDealerAccessFilter,
  requireAuth,
} from '@/lib/security/auth';
import {
  handleApiError,
  parseOptionalPositiveInt,
} from '@/lib/security/validation';
import type { CampaignPerformanceRow } from '@/types/ads';

const ALLOWED_SORT_COLUMNS: Record<string, string> = {
  spend: 'spend',
  conversions: 'conversions',
  clicks: 'clicks',
  impressions: 'impressions',
  ctr: 'ctr',
  cpc: 'cpc',
  cost_per_conversion: 'cost_per_conversion',
  campaign_name: 'c.campaign_name',
};

/**
 * GET /api/google-ads/campaigns
 * Reporting-only campaign performance list with search, status/type filters,
 * spend & conversion sorting, pagination, and CSV export (?format=csv).
 */
export async function GET(request: NextRequest) {
  try {
    const user = await requireAuth();
    const sp = request.nextUrl.searchParams;

    const dealerId = parseOptionalPositiveInt(sp.get('dealerId'), 'dealerId');
    const accountId = parseOptionalPositiveInt(sp.get('accountId'), 'accountId');
    const search = (sp.get('search') || '').trim();
    const typeFilter = (sp.get('type') || '').trim().toUpperCase();
    const format = (sp.get('format') || 'json').toLowerCase();

    const sortByKey = (sp.get('sortBy') || 'spend').toLowerCase();
    const sortSql = ALLOWED_SORT_COLUMNS[sortByKey] || 'spend';
    const sortOrder =
      (sp.get('sortOrder') || 'desc').toLowerCase() === 'asc' ? 'ASC' : 'DESC';

    const page = Math.max(1, Number(sp.get('page') || 1));
    const pageSize =
      format === 'csv'
        ? 5000
        : Math.min(100, Math.max(5, Number(sp.get('pageSize') || 20)));
    const offset = (page - 1) * pageSize;

    // Resolve reporting timezone from target account if selected
    let tz = 'UTC';
    if (accountId) {
      const acctTz = await queryOne<RowDataPacket>(
        `SELECT timezone FROM google_ads_accounts WHERE id = ? LIMIT 1`,
        [accountId]
      );
      if (acctTz?.timezone) tz = String(acctTz.timezone);
    }

    const dateRange = resolveDateRange({
      preset: sp.get('preset'),
      startDate: sp.get('startDate'),
      endDate: sp.get('endDate'),
      timezone: tz,
    });

    const dealerScope = buildDealerAccessFilter(user, 'ga.dealer_id', dealerId);
    const whereClauses: string[] = [
      dealerScope.sql,
      'ga.is_manager_account = 0',
      "c.campaign_status = 'ENABLED'",
    ];
    const whereParams: unknown[] = [...dealerScope.params];

    if (accountId !== undefined) {
      whereClauses.push('ga.id = ?');
      whereParams.push(accountId);
    }

    if (typeFilter && typeFilter !== 'ALL') {
      whereClauses.push('c.campaign_type = ?');
      whereParams.push(typeFilter);
    }

    if (search) {
      whereClauses.push('(c.campaign_name LIKE ? OR c.campaign_id LIKE ?)');
      const likeTerm = `%${search}%`;
      whereParams.push(likeTerm, likeTerm);
    }

    const whereSql = whereClauses.join(' AND ');

    const countRow = await queryOne<RowDataPacket>(
      `SELECT COUNT(*) AS total
       FROM google_ads_campaigns c
       INNER JOIN google_ads_accounts ga ON ga.id = c.account_id
       WHERE ${whereSql}`,
      whereParams
    );
    const total = Number(countRow?.total || 0);

    const rows = await queryRows<RowDataPacket>(
      `SELECT
         c.id,
         c.account_id,
         ga.account_name,
         ga.dealer_id,
         d.dealer_name,
         ga.currency_code,
         c.campaign_id,
         c.campaign_name,
         c.campaign_type,
         c.advertising_channel,
         c.campaign_status,
         c.bidding_strategy,
         c.daily_budget,
         c.start_date,
         c.end_date,
         COALESCE(SUM(dr.impressions), 0) AS impressions,
         COALESCE(SUM(dr.clicks), 0) AS clicks,
         CASE
           WHEN COALESCE(SUM(dr.impressions), 0) > 0
           THEN (SUM(dr.clicks) / SUM(dr.impressions)) * 100
           ELSE 0
         END AS ctr,
         CASE
           WHEN COALESCE(SUM(dr.clicks), 0) > 0
           THEN SUM(dr.spend) / SUM(dr.clicks)
           ELSE 0
         END AS cpc,
         COALESCE(SUM(dr.spend), 0) AS spend,
         COALESCE(SUM(dr.conversions), 0) AS conversions,
         CASE
           WHEN COALESCE(SUM(dr.clicks), 0) > 0
           THEN (SUM(dr.conversions) / SUM(dr.clicks)) * 100
           ELSE 0
         END AS conversion_rate,
         CASE
           WHEN COALESCE(SUM(dr.conversions), 0) > 0
           THEN SUM(dr.spend) / SUM(dr.conversions)
           ELSE 0
         END AS cost_per_conversion,
         COALESCE(SUM(dr.conversion_value), 0) AS conversion_value,
         (
           SELECT COUNT(*)
           FROM google_ads_leads l
           WHERE l.campaign_id = c.campaign_id
             AND l.dealer_id = ga.dealer_id
             AND l.lead_source = 'google_lead_form'
             AND DATE(l.submitted_at) BETWEEN ? AND ?
         ) AS leads_count
       FROM google_ads_campaigns c
       INNER JOIN google_ads_accounts ga ON ga.id = c.account_id
       INNER JOIN dealers d ON d.id = ga.dealer_id
       LEFT JOIN google_ads_daily_reports dr
         ON dr.account_id = c.account_id
         AND dr.campaign_id = c.campaign_id
         AND dr.report_date BETWEEN ? AND ?
       WHERE ${whereSql}
       GROUP BY
         c.id, c.account_id, ga.account_name, ga.dealer_id, d.dealer_name, ga.currency_code,
         c.campaign_id, c.campaign_name, c.campaign_type, c.advertising_channel,
         c.campaign_status, c.bidding_strategy, c.daily_budget, c.start_date, c.end_date
       ORDER BY ${sortSql} ${sortOrder}, c.campaign_name ASC
       LIMIT ? OFFSET ?`,
      [
        dateRange.startDate,
        dateRange.endDate,
        dateRange.startDate,
        dateRange.endDate,
        ...whereParams,
        pageSize,
        offset,
      ]
    );

    const campaigns: CampaignPerformanceRow[] = rows.map((r) => ({
      id: Number(r.id),
      accountId: Number(r.account_id),
      accountName: String(r.account_name),
      dealerId: Number(r.dealer_id),
      dealerName: String(r.dealer_name),
      currencyCode: String(r.currency_code || 'USD'),
      campaignId: String(r.campaign_id),
      campaignName: String(r.campaign_name),
      campaignType: String(r.campaign_type),
      advertisingChannel: r.advertising_channel
        ? String(r.advertising_channel)
        : null,
      campaignStatus: String(r.campaign_status),
      biddingStrategy: r.bidding_strategy ? String(r.bidding_strategy) : null,
      dailyBudget: Number(Number(r.daily_budget || 0).toFixed(2)),
      startDate: r.start_date ? String(r.start_date) : null,
      endDate: r.end_date ? String(r.end_date) : null,
      impressions: Number(r.impressions || 0),
      clicks: Number(r.clicks || 0),
      ctr: Number(Number(r.ctr || 0).toFixed(2)),
      cpc: Number(Number(r.cpc || 0).toFixed(2)),
      spend: Number(Number(r.spend || 0).toFixed(2)),
      conversions: Number(Number(r.conversions || 0).toFixed(2)),
      conversionRate: Number(Number(r.conversion_rate || 0).toFixed(2)),
      costPerConversion: Number(Number(r.cost_per_conversion || 0).toFixed(2)),
      conversionValue: Number(Number(r.conversion_value || 0).toFixed(2)),
      leadsCount: Number(r.leads_count || 0),
    }));

    if (format === 'csv') {
      const csv = buildCsvDocument(
        [
          'Dealership',
          'Account',
          'Campaign ID',
          'Campaign Name',
          'Campaign Type',
          'Status',
          'Currency',
          'Daily Budget',
          'Bidding Strategy',
          'Impressions',
          'Clicks',
          'CTR (%)',
          'CPC',
          'Spend',
          'Conversions',
          'Conversion Rate (%)',
          'Cost/Conversion',
          'Conversion Value',
          'Captured Leads',
          'Start Date',
          'End Date',
        ],
        campaigns.map((c) => [
          c.dealerName,
          c.accountName,
          c.campaignId,
          c.campaignName,
          c.campaignType,
          c.campaignStatus,
          c.currencyCode,
          c.dailyBudget,
          c.biddingStrategy || '',
          c.impressions,
          c.clicks,
          c.ctr,
          c.cpc,
          c.spend,
          c.conversions,
          c.conversionRate,
          c.costPerConversion,
          c.conversionValue,
          c.leadsCount,
          c.startDate || '',
          c.endDate || '',
        ])
      );

      return new NextResponse(csv, {
        status: 200,
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="google-ads-campaigns-${dateRange.startDate}-to-${dateRange.endDate}.csv"`,
        },
      });
    }

    return NextResponse.json({
      success: true,
      dateRange,
      pagination: {
        page,
        pageSize,
        total,
        totalPages: Math.max(1, Math.ceil(total / pageSize)),
      },
      campaigns,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
