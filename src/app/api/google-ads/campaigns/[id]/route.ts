import { NextRequest, NextResponse } from 'next/server';
import type { RowDataPacket } from 'mysql2/promise';
import { queryOne, queryRows } from '@/lib/db';
import { resolveDateRange } from '@/lib/dates';
import { canAccessDealer, requireAuth } from '@/lib/security/auth';
import {
  ApiError,
  handleApiError,
  parsePositiveInt,
} from '@/lib/security/validation';

/**
 * GET /api/google-ads/campaigns/[id]
 * Detailed reporting view for a single Google Ads campaign (daily series + attributed leads).
 */
export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireAuth();
    const { id } = await context.params;
    const campaignDbId = parsePositiveInt(id, 'campaignId');

    const baseRow = await queryOne<RowDataPacket>(
      `SELECT
         c.*,
         ga.dealer_id,
         ga.account_name,
         ga.currency_code,
         ga.timezone,
         d.dealer_name
       FROM google_ads_campaigns c
       INNER JOIN google_ads_accounts ga ON ga.id = c.account_id
       INNER JOIN dealers d ON d.id = ga.dealer_id
       WHERE c.id = ?
       LIMIT 1`,
      [campaignDbId]
    );

    if (!baseRow) {
      throw new ApiError(404, 'CAMPAIGN_NOT_FOUND', 'Campaign was not found.');
    }

    if (!canAccessDealer(user, Number(baseRow.dealer_id))) {
      throw new ApiError(
        403,
        'FORBIDDEN_DEALER',
        'You do not have permission to view this dealership campaign.'
      );
    }

    const sp = request.nextUrl.searchParams;
    const dateRange = resolveDateRange({
      preset: sp.get('preset'),
      startDate: sp.get('startDate'),
      endDate: sp.get('endDate'),
      timezone: String(baseRow.timezone || 'UTC'),
    });

    const dailyRows = await queryRows<RowDataPacket>(
      `SELECT
         report_date,
         impressions,
         clicks,
         ctr,
         average_cpc,
         spend,
         conversions,
         conversion_value
       FROM google_ads_daily_reports
       WHERE account_id = ?
         AND campaign_id = ?
         AND report_date BETWEEN ? AND ?
       ORDER BY report_date ASC`,
      [
        Number(baseRow.account_id),
        String(baseRow.campaign_id),
        dateRange.startDate,
        dateRange.endDate,
      ]
    );

    const leadStats = await queryOne<RowDataPacket>(
      `SELECT
         COUNT(*) AS total_leads,
         SUM(CASE WHEN lead_source = 'google_lead_form' THEN 1 ELSE 0 END) AS form_leads,
         SUM(CASE WHEN lead_source = 'website_form' THEN 1 ELSE 0 END) AS web_leads
       FROM google_ads_leads
       WHERE dealer_id = ?
         AND campaign_id = ?
         AND DATE(submitted_at) BETWEEN ? AND ?`,
      [
        Number(baseRow.dealer_id),
        String(baseRow.campaign_id),
        dateRange.startDate,
        dateRange.endDate,
      ]
    );

    let impressions = 0;
    let clicks = 0;
    let spend = 0;
    let conversions = 0;
    let conversionValue = 0;

    for (const r of dailyRows) {
      impressions += Number(r.impressions || 0);
      clicks += Number(r.clicks || 0);
      spend += Number(r.spend || 0);
      conversions += Number(r.conversions || 0);
      conversionValue += Number(r.conversion_value || 0);
    }

    return NextResponse.json({
      success: true,
      dateRange,
      campaign: {
        id: Number(baseRow.id),
        accountId: Number(baseRow.account_id),
        accountName: String(baseRow.account_name),
        dealerId: Number(baseRow.dealer_id),
        dealerName: String(baseRow.dealer_name),
        currencyCode: String(baseRow.currency_code || 'USD'),
        timezone: String(baseRow.timezone || 'UTC'),
        campaignId: String(baseRow.campaign_id),
        campaignName: String(baseRow.campaign_name),
        campaignType: String(baseRow.campaign_type),
        advertisingChannel: baseRow.advertising_channel
          ? String(baseRow.advertising_channel)
          : null,
        campaignStatus: String(baseRow.campaign_status),
        biddingStrategy: baseRow.bidding_strategy
          ? String(baseRow.bidding_strategy)
          : null,
        dailyBudget: Number(Number(baseRow.daily_budget || 0).toFixed(2)),
        startDate: baseRow.start_date ? String(baseRow.start_date) : null,
        endDate: baseRow.end_date ? String(baseRow.end_date) : null,
        metrics: {
          impressions,
          clicks,
          ctr: impressions > 0 ? Number(((clicks / impressions) * 100).toFixed(2)) : 0,
          averageCpc: clicks > 0 ? Number((spend / clicks).toFixed(2)) : 0,
          spend: Number(spend.toFixed(2)),
          conversions: Number(conversions.toFixed(2)),
          conversionRate:
            clicks > 0 ? Number(((conversions / clicks) * 100).toFixed(2)) : 0,
          costPerConversion:
            conversions > 0 ? Number((spend / conversions).toFixed(2)) : 0,
          conversionValue: Number(conversionValue.toFixed(2)),
          totalLeads: Number(leadStats?.total_leads || 0),
          googleFormLeads: Number(leadStats?.form_leads || 0),
          websiteLeads: Number(leadStats?.web_leads || 0),
        },
      },
      dailySeries: dailyRows.map((r) => ({
        date: String(r.report_date),
        impressions: Number(r.impressions || 0),
        clicks: Number(r.clicks || 0),
        ctr: Number(Number(r.ctr || 0).toFixed(2)),
        averageCpc: Number(Number(r.average_cpc || 0).toFixed(2)),
        spend: Number(Number(r.spend || 0).toFixed(2)),
        conversions: Number(Number(r.conversions || 0).toFixed(2)),
        conversionValue: Number(Number(r.conversion_value || 0).toFixed(2)),
      })),
    });
  } catch (error) {
    return handleApiError(error);
  }
}
