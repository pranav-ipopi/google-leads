import { NextRequest, NextResponse } from 'next/server';
import type { RowDataPacket } from 'mysql2/promise';
import { queryRows } from '@/lib/db';
import {
  getGoogleAdsDailyReport,
  getGoogleAdsSummaryReport,
} from '@/lib/google-ads/reporting';
import {
  buildDealerAccessFilter,
  requireAuth,
} from '@/lib/security/auth';
import {
  handleApiError,
  parseOptionalPositiveInt,
} from '@/lib/security/validation';

export async function GET(request: NextRequest) {
  try {
    const user = await requireAuth();
    const sp = request.nextUrl.searchParams;
    const dealerId = parseOptionalPositiveInt(sp.get('dealerId'), 'dealerId');
    const accountId = parseOptionalPositiveInt(sp.get('accountId'), 'accountId');

    const [summary, daily] = await Promise.all([
      getGoogleAdsSummaryReport({
        user,
        dealerId,
        accountId,
        preset: sp.get('preset'),
        startDate: sp.get('startDate'),
        endDate: sp.get('endDate'),
      }),
      getGoogleAdsDailyReport({
        user,
        dealerId,
        accountId,
        preset: sp.get('preset'),
        startDate: sp.get('startDate'),
        endDate: sp.get('endDate'),
      }),
    ]);

    const leadScope = buildDealerAccessFilter(user, 'l.dealer_id', dealerId);
    const leadStatusRows = await queryRows<RowDataPacket>(
      `SELECT l.lead_status, l.lead_source, COUNT(*) AS cnt
       FROM google_ads_leads l
       WHERE ${leadScope.sql}
         AND DATE(l.submitted_at) BETWEEN ? AND ?
         ${accountId !== undefined ? 'AND l.account_id = ?' : ''}
       GROUP BY l.lead_status, l.lead_source`,
      [
        ...leadScope.params,
        summary.dateRange.startDate,
        summary.dateRange.endDate,
        ...(accountId !== undefined ? [accountId] : []),
      ]
    );

    return NextResponse.json({
      success: true,
      dateRange: summary.dateRange,
      primaryCurrency: summary.primaryCurrency,
      isMultiCurrency: summary.isMultiCurrency,
      conversionSummary: {
        totalConversions: summary.totalConversions,
        conversionRate: summary.conversionRate,
        costPerConversion: summary.costPerConversion,
        conversionValue: summary.conversionValue,
        actualCapturedLeads: summary.totalLeads,
        googleFormLeads: summary.googleFormLeads,
        websiteLeads: summary.websiteLeads,
        costPerActualLead: summary.costPerLead,
      },
      leadFunnelBreakdown: leadStatusRows.map((r) => ({
        leadStatus: String(r.lead_status),
        leadSource: String(r.lead_source),
        count: Number(r.cnt || 0),
      })),
      dailyConversionTrends: daily.series.map((pt) => ({
        date: pt.date,
        conversions: pt.conversions,
        costPerConversion: pt.costPerConversion,
        conversionValue: pt.conversionValue,
        leads: pt.leads,
      })),
    });
  } catch (error) {
    return handleApiError(error);
  }
}
