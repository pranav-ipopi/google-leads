import type { RowDataPacket } from 'mysql2/promise';
import { queryRows } from '@/lib/db';
import {
  enumerateDatesBetween,
  getSpendingReferenceWindows,
  resolveDateRange,
} from '@/lib/dates';
import { ensureMonthlyBudgetSchema } from '@/lib/google-ads/budget-schema';
import { ensureLeadRemarksSchema } from '@/lib/google-ads/lead-remarks-schema';
import {
  buildDealerAccessFilter,
  canAccessDealer,
} from '@/lib/security/auth';
import { ApiError } from '@/lib/security/validation';
import type {
  AdPlatform,
  AuthenticatedUser,
  BillingProfileSummary,
  BillingTransactionItem,
  CombinedPlatformReport,
  CurrencyMetricBreakdown,
  DailyPerformancePoint,
  DashboardSummaryReport,
  MonthlyBudgetSource,
  SpendingOverviewReport,
} from '@/types/ads';

interface AccountMetaRow extends RowDataPacket {
  id: number;
  dealer_id: number;
  account_name: string;
  currency_code: string;
  timezone: string;
  last_synced_at: string | null;
}

export interface ReportingFilterParams {
  user: AuthenticatedUser;
  dealerId?: number;
  accountId?: number;
  preset?: string | null;
  startDate?: string | null;
  endDate?: string | null;
}

async function getScopedGoogleAccounts(
  user: AuthenticatedUser,
  dealerId?: number,
  accountId?: number
): Promise<AccountMetaRow[]> {
  const dealerScope = buildDealerAccessFilter(user, 'ga.dealer_id', dealerId);
  const params: unknown[] = [...dealerScope.params];
  let accountClause = '';

  if (accountId !== undefined) {
    accountClause = 'AND ga.id = ?';
    params.push(accountId);
  }

  const rows = await queryRows<AccountMetaRow>(
    `SELECT ga.id, ga.dealer_id, ga.account_name, ga.currency_code, ga.timezone, ga.last_synced_at
     FROM google_ads_accounts ga
     WHERE ${dealerScope.sql}
       AND ga.is_manager_account = 0
       ${accountClause}
     ORDER BY ga.id ASC`,
    params
  );

  if (accountId !== undefined && rows.length === 0) {
    throw new ApiError(
      404,
      'ACCOUNT_NOT_FOUND',
      'Requested Google Ads account was not found or is outside your dealership scope.'
    );
  }

  return rows;
}

export async function getGoogleAdsSummaryReport(
  filters: ReportingFilterParams
): Promise<DashboardSummaryReport> {
  await ensureLeadRemarksSchema();

  const accounts = await getScopedGoogleAccounts(
    filters.user,
    filters.dealerId,
    filters.accountId
  );

  let latestRawSync: string | null = null;
  for (const acct of accounts) {
    if (acct.last_synced_at) {
      const val = String(acct.last_synced_at).trim();
      if (val && (!latestRawSync || val > latestRawSync)) {
        latestRawSync = val;
      }
    }
  }
  const lastSyncedAt = latestRawSync
    ? /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(latestRawSync)
      ? `${latestRawSync.replace(' ', 'T')}Z`
      : latestRawSync
    : null;

  const primaryTimezone = accounts[0]?.timezone || 'UTC';
  const currencies = Array.from(
    new Set(accounts.map((a) => (a.currency_code || 'USD').toUpperCase()))
  );
  const primaryCurrency = currencies[0] || 'USD';
  const isMultiCurrency = currencies.length > 1;

  const dateRange = resolveDateRange({
    preset: filters.preset,
    startDate: filters.startDate,
    endDate: filters.endDate,
    timezone: primaryTimezone,
  });

  const dealerScope = buildDealerAccessFilter(
    filters.user,
    'ga.dealer_id',
    filters.dealerId
  );
  let acctSql = '';
  if (filters.accountId !== undefined) {
    acctSql = 'AND ga.id = ?';
  }

  const metricRows = await queryRows<RowDataPacket>(
    `SELECT
       ga.currency_code,
       COALESCE(SUM(dr.impressions), 0) AS impressions,
       COALESCE(SUM(dr.clicks), 0) AS clicks,
       COALESCE(SUM(dr.spend), 0) AS spend,
       COALESCE(SUM(dr.conversions), 0) AS conversions,
       COALESCE(
         SUM(
           CASE
             WHEN COALESCE(c.campaign_status, 'ENABLED') = 'ENABLED'
             THEN dr.conversions
             ELSE 0
           END
         ),
         0
       ) AS active_conversions,
       COALESCE(SUM(dr.conversion_value), 0) AS conversion_value
     FROM google_ads_accounts ga
     LEFT JOIN google_ads_daily_reports dr
       ON dr.account_id = ga.id
       AND dr.report_date BETWEEN ? AND ?
     LEFT JOIN google_ads_campaigns c
       ON c.account_id = dr.account_id
       AND c.campaign_id = dr.campaign_id
     WHERE ${dealerScope.sql}
       AND ga.is_manager_account = 0
       ${acctSql}
     GROUP BY ga.currency_code`,
    [
      dateRange.startDate,
      dateRange.endDate,
      ...dealerScope.params,
      ...(filters.accountId !== undefined ? [filters.accountId] : []),
    ]
  );

  const leadDealerScope = buildDealerAccessFilter(
    filters.user,
    'l.dealer_id',
    filters.dealerId
  );
  const leadRows = await queryRows<RowDataPacket>(
    `SELECT
       COALESCE(ga.currency_code, d.currency_code, 'USD') AS currency_code,
       l.lead_source,
       COUNT(*) AS lead_count,
       COALESCE(
         SUM(
           CASE
             WHEN UPPER(TRIM(COALESCE(NULLIF(TRIM(lr.is_new_patient), ''), NULLIF(TRIM(l.is_new_patient), ''), ''))) = 'YES'
             THEN 1 ELSE 0
           END
         ),
         0
       ) AS new_patients_yes,
       COALESCE(
         SUM(
           CASE
             WHEN UPPER(TRIM(COALESCE(NULLIF(TRIM(lr.is_new_patient), ''), NULLIF(TRIM(l.is_new_patient), ''), ''))) = 'NO'
             THEN 1 ELSE 0
           END
         ),
         0
       ) AS old_patients_no,
       COALESCE(
         SUM(
           CASE
             WHEN UPPER(TRIM(COALESCE(NULLIF(TRIM(lr.is_new_patient), ''), NULLIF(TRIM(l.is_new_patient), ''), ''))) NOT IN ('YES', 'NO')
             THEN 1 ELSE 0
           END
         ),
         0
       ) AS patient_pending,
       COALESCE(
         SUM(
           CASE
             WHEN UPPER(TRIM(COALESCE(NULLIF(TRIM(lr.is_scheduled), ''), NULLIF(TRIM(l.is_scheduled), ''), ''))) = 'YES'
             THEN 1 ELSE 0
           END
         ),
         0
       ) AS scheduled_yes,
       COALESCE(
         SUM(
           CASE
             WHEN UPPER(TRIM(COALESCE(NULLIF(TRIM(lr.is_scheduled), ''), NULLIF(TRIM(l.is_scheduled), ''), ''))) = 'NO'
             THEN 1 ELSE 0
           END
         ),
         0
       ) AS not_scheduled_no,
       COALESCE(
         SUM(
           CASE
             WHEN UPPER(TRIM(COALESCE(NULLIF(TRIM(lr.is_scheduled), ''), NULLIF(TRIM(l.is_scheduled), ''), ''))) NOT IN ('YES', 'NO')
             THEN 1 ELSE 0
           END
         ),
         0
       ) AS scheduled_pending,
       COALESCE(
         SUM(
           CASE
             WHEN UPPER(TRIM(COALESCE(NULLIF(TRIM(lr.is_new_patient), ''), NULLIF(TRIM(l.is_new_patient), ''), ''))) NOT IN ('YES', 'NO')
              AND UPPER(TRIM(COALESCE(NULLIF(TRIM(lr.is_scheduled), ''), NULLIF(TRIM(l.is_scheduled), ''), ''))) NOT IN ('YES', 'NO')
             THEN 1 ELSE 0
           END
         ),
         0
       ) AS pending_not_updated
     FROM google_ads_leads l
     INNER JOIN dealers d ON d.id = l.dealer_id
     LEFT JOIN google_ads_accounts ga ON ga.id = l.account_id
     LEFT JOIN (
       SELECT r1.lead_id, r1.is_new_patient, r1.is_scheduled
       FROM google_ads_lead_remarks r1
       INNER JOIN (
         SELECT lead_id, MAX(id) AS max_id
         FROM google_ads_lead_remarks
         GROUP BY lead_id
       ) rmax ON rmax.max_id = r1.id
     ) lr ON lr.lead_id = l.id
     WHERE ${leadDealerScope.sql}
       AND l.lead_source = 'google_lead_form'
       AND DATE(l.submitted_at) BETWEEN ? AND ?
       ${filters.accountId !== undefined ? 'AND l.account_id = ?' : ''}
     GROUP BY COALESCE(ga.currency_code, d.currency_code, 'USD'), l.lead_source`,
    [
      ...leadDealerScope.params,
      dateRange.startDate,
      dateRange.endDate,
      ...(filters.accountId !== undefined ? [filters.accountId] : []),
    ]
  );

  let totalImpressions = 0;
  let totalClicks = 0;
  let totalConversions = 0;
  let activeCampaignConversions = 0;
  let totalSpendPrimary = 0;
  let totalConvValuePrimary = 0;
  let googleFormLeads = 0;
  let websiteLeads = 0;

  let newPatientsYes = 0;
  let oldPatientsNo = 0;
  let patientPending = 0;
  let scheduledYes = 0;
  let notScheduledNo = 0;
  let scheduledPending = 0;
  let pendingNotUpdated = 0;

  const leadsByCurrency = new Map<string, number>();
  for (const lr of leadRows) {
    const curr = String(lr.currency_code || 'USD').toUpperCase();
    const cnt = Number(lr.lead_count || 0);
    leadsByCurrency.set(curr, (leadsByCurrency.get(curr) || 0) + cnt);
    if (lr.lead_source === 'google_lead_form') googleFormLeads += cnt;
    else websiteLeads += cnt;

    newPatientsYes += Number(lr.new_patients_yes || 0);
    oldPatientsNo += Number(lr.old_patients_no || 0);
    patientPending += Number(lr.patient_pending || 0);
    scheduledYes += Number(lr.scheduled_yes || 0);
    notScheduledNo += Number(lr.not_scheduled_no || 0);
    scheduledPending += Number(lr.scheduled_pending || 0);
    pendingNotUpdated += Number(lr.pending_not_updated || 0);
  }

  const totalLeads = googleFormLeads + websiteLeads;
  const qualifiedLeads = scheduledYes;
  const qualificationPercentage =
    totalLeads > 0
      ? Number(((qualifiedLeads / totalLeads) * 100).toFixed(2))
      : 0;

  const currencyBreakdowns: CurrencyMetricBreakdown[] = [];

  for (const row of metricRows) {
    const curr = String(row.currency_code || 'USD').toUpperCase();
    const impressions = Number(row.impressions || 0);
    const clicks = Number(row.clicks || 0);
    const spend = Number(row.spend || 0);
    const conversions = Number(row.conversions || 0);
    const activeConversions = Number(row.active_conversions || 0);
    const conversionValue = Number(row.conversion_value || 0);
    const currLeads = leadsByCurrency.get(curr) || 0;

    totalImpressions += impressions;
    totalClicks += clicks;
    totalConversions += conversions;
    activeCampaignConversions += activeConversions;

    if (!isMultiCurrency || curr === primaryCurrency) {
      totalSpendPrimary += spend;
      totalConvValuePrimary += conversionValue;
    }

    currencyBreakdowns.push({
      currencyCode: curr,
      spend: Number(spend.toFixed(2)),
      averageCpc: clicks > 0 ? Number((spend / clicks).toFixed(2)) : 0,
      costPerConversion:
        conversions > 0 ? Number((spend / conversions).toFixed(2)) : 0,
      costPerLead: currLeads > 0 ? Number((spend / currLeads).toFixed(2)) : 0,
      conversionValue: Number(conversionValue.toFixed(2)),
    });
  }

  const ctr =
    totalImpressions > 0
      ? Number(((totalClicks / totalImpressions) * 100).toFixed(2))
      : 0;
  const conversionRate =
    totalClicks > 0
      ? Number(((totalConversions / totalClicks) * 100).toFixed(2))
      : 0;

  const primaryLeads = isMultiCurrency
    ? leadsByCurrency.get(primaryCurrency) || 0
    : totalLeads;

  return {
    dateRange,
    lastSyncedAt,
    primaryCurrency,
    isMultiCurrency,
    currencyBreakdowns,
    totalSpend: Number(totalSpendPrimary.toFixed(2)),
    totalImpressions,
    totalClicks,
    ctr,
    averageCpc:
      totalClicks > 0 && !isMultiCurrency
        ? Number((totalSpendPrimary / totalClicks).toFixed(2))
        : currencyBreakdowns.find((b) => b.currencyCode === primaryCurrency)
            ?.averageCpc ?? 0,
    totalConversions: Number(totalConversions.toFixed(2)),
    activeCampaignConversions: Number(activeCampaignConversions.toFixed(2)),
    conversionRate,
    costPerConversion:
      totalConversions > 0 && !isMultiCurrency
        ? Number((totalSpendPrimary / totalConversions).toFixed(2))
        : currencyBreakdowns.find((b) => b.currencyCode === primaryCurrency)
            ?.costPerConversion ?? 0,
    conversionValue: Number(totalConvValuePrimary.toFixed(2)),
    totalLeads,
    googleFormLeads,
    websiteLeads,
    costPerLead:
      primaryLeads > 0
        ? Number((totalSpendPrimary / primaryLeads).toFixed(2))
        : 0,
    qualifiedLeads,
    qualificationPercentage,
    leadStatusOverview: {
      newPatientsYes,
      oldPatientsNo,
      patientPending,
      scheduledYes,
      notScheduledNo,
      scheduledPending,
      pendingNotUpdated,
    },
  };
}

export async function getGoogleAdsDailyReport(
  filters: ReportingFilterParams
): Promise<{
  dateRange: { startDate: string; endDate: string; timezone: string };
  primaryCurrency: string;
  isMultiCurrency: boolean;
  series: DailyPerformancePoint[];
}> {
  const accounts = await getScopedGoogleAccounts(
    filters.user,
    filters.dealerId,
    filters.accountId
  );

  const primaryTimezone = accounts[0]?.timezone || 'UTC';
  const currencies = Array.from(
    new Set(accounts.map((a) => (a.currency_code || 'USD').toUpperCase()))
  );
  const primaryCurrency = currencies[0] || 'USD';
  const isMultiCurrency = currencies.length > 1;

  const dateRange = resolveDateRange({
    preset: filters.preset,
    startDate: filters.startDate,
    endDate: filters.endDate,
    timezone: primaryTimezone,
  });

  const dealerScope = buildDealerAccessFilter(
    filters.user,
    'ga.dealer_id',
    filters.dealerId
  );

  const dailyRows = await queryRows<RowDataPacket>(
    `SELECT
       dr.report_date,
       COALESCE(SUM(CASE WHEN ga.currency_code = ? OR ? = 0 THEN dr.spend ELSE 0 END), 0) AS spend,
       COALESCE(SUM(dr.impressions), 0) AS impressions,
       COALESCE(SUM(dr.clicks), 0) AS clicks,
       COALESCE(SUM(dr.conversions), 0) AS conversions,
       COALESCE(SUM(CASE WHEN ga.currency_code = ? OR ? = 0 THEN dr.conversion_value ELSE 0 END), 0) AS conversion_value
     FROM google_ads_daily_reports dr
     INNER JOIN google_ads_accounts ga ON ga.id = dr.account_id
     WHERE ${dealerScope.sql}
       AND ga.is_manager_account = 0
       AND dr.report_date BETWEEN ? AND ?
       ${filters.accountId !== undefined ? 'AND ga.id = ?' : ''}
     GROUP BY dr.report_date
     ORDER BY dr.report_date ASC`,
    [
      primaryCurrency,
      isMultiCurrency ? 1 : 0,
      primaryCurrency,
      isMultiCurrency ? 1 : 0,
      ...dealerScope.params,
      dateRange.startDate,
      dateRange.endDate,
      ...(filters.accountId !== undefined ? [filters.accountId] : []),
    ]
  );

  const leadDealerScope = buildDealerAccessFilter(
    filters.user,
    'l.dealer_id',
    filters.dealerId
  );
  const dailyLeadRows = await queryRows<RowDataPacket>(
    `SELECT
       DATE(l.submitted_at) AS lead_date,
       COUNT(*) AS leads
     FROM google_ads_leads l
     WHERE ${leadDealerScope.sql}
       AND l.lead_source = 'google_lead_form'
       AND DATE(l.submitted_at) BETWEEN ? AND ?
       ${filters.accountId !== undefined ? 'AND l.account_id = ?' : ''}
     GROUP BY DATE(l.submitted_at)`,
    [
      ...leadDealerScope.params,
      dateRange.startDate,
      dateRange.endDate,
      ...(filters.accountId !== undefined ? [filters.accountId] : []),
    ]
  );

  const metricsMap = new Map<string, RowDataPacket>();
  for (const r of dailyRows) {
    metricsMap.set(String(r.report_date).slice(0, 10), r);
  }
  const leadsMap = new Map<string, number>();
  for (const r of dailyLeadRows) {
    leadsMap.set(String(r.lead_date).slice(0, 10), Number(r.leads || 0));
  }

  const allDates = enumerateDatesBetween(dateRange.startDate, dateRange.endDate);
  const series: DailyPerformancePoint[] = allDates.map((date) => {
    const m = metricsMap.get(date);
    const spend = Number(m?.spend || 0);
    const impressions = Number(m?.impressions || 0);
    const clicks = Number(m?.clicks || 0);
    const conversions = Number(m?.conversions || 0);
    const conversionValue = Number(m?.conversion_value || 0);
    const leads = leadsMap.get(date) || 0;

    return {
      date,
      spend: Number(spend.toFixed(2)),
      impressions,
      clicks,
      ctr: impressions > 0 ? Number(((clicks / impressions) * 100).toFixed(2)) : 0,
      averageCpc: clicks > 0 ? Number((spend / clicks).toFixed(2)) : 0,
      conversions: Number(conversions.toFixed(2)),
      conversionValue: Number(conversionValue.toFixed(2)),
      costPerConversion:
        conversions > 0 ? Number((spend / conversions).toFixed(2)) : 0,
      leads,
      currencyCode: primaryCurrency,
    };
  });

  return {
    dateRange: {
      startDate: dateRange.startDate,
      endDate: dateRange.endDate,
      timezone: dateRange.timezone,
    },
    primaryCurrency,
    isMultiCurrency,
    series,
  };
}

/**
 * Evaluates Today, Yesterday, Current Month, Previous Month, Custom Range,
 * Campaign-wise Spending, and Daily Spending Reports in each account's own timezone & currency.
 */
export async function getGoogleAdsSpendingReport(
  filters: ReportingFilterParams
): Promise<SpendingOverviewReport> {
  await ensureMonthlyBudgetSchema();

  const accounts = await getScopedGoogleAccounts(
    filters.user,
    filters.dealerId,
    filters.accountId
  );

  const primaryTimezone = accounts[0]?.timezone || 'UTC';
  const currencies = Array.from(
    new Set(accounts.map((a) => (a.currency_code || 'USD').toUpperCase()))
  );
  const primaryCurrency = currencies[0] || 'USD';
  const isMultiCurrency = currencies.length > 1;

  const selectedRange = resolveDateRange({
    preset: filters.preset,
    startDate: filters.startDate,
    endDate: filters.endDate,
    timezone: primaryTimezone,
  });

  const primaryWindow = getSpendingReferenceWindows(primaryTimezone);

  const byCurrencyMap = new Map<
    string,
    {
      currencyCode: string;
      todaySpend: number;
      yesterdaySpend: number;
      currentMonthSpend: number;
      previousMonthSpend: number;
      selectedRangeSpend: number;
    }
  >();

  let currentMonthImpressions = 0;
  let currentMonthClicks = 0;
  let currentMonthConversions = 0;
  let currentMonthLeads = 0;

  // Evaluate Today / Yesterday / Current Month / Previous Month accurately per account timezone
  for (const acct of accounts) {
    const win = getSpendingReferenceWindows(acct.timezone);
    const curr = (acct.currency_code || 'USD').toUpperCase();
    if (!byCurrencyMap.has(curr)) {
      byCurrencyMap.set(curr, {
        currencyCode: curr,
        todaySpend: 0,
        yesterdaySpend: 0,
        currentMonthSpend: 0,
        previousMonthSpend: 0,
        selectedRangeSpend: 0,
      });
    }

    const earliest = [
      win.previousMonthStart,
      selectedRange.startDate,
    ].sort()[0];
    const latest = [win.today, selectedRange.endDate].sort()[1];

    const rows = await queryRows<RowDataPacket>(
      `SELECT
         COALESCE(SUM(CASE WHEN report_date = ? THEN spend ELSE 0 END), 0) AS today_spend,
         COALESCE(SUM(CASE WHEN report_date = ? THEN spend ELSE 0 END), 0) AS yesterday_spend,
         COALESCE(SUM(CASE WHEN report_date BETWEEN ? AND ? THEN spend ELSE 0 END), 0) AS current_month_spend,
         COALESCE(SUM(CASE WHEN report_date BETWEEN ? AND ? THEN impressions ELSE 0 END), 0) AS current_month_impressions,
         COALESCE(SUM(CASE WHEN report_date BETWEEN ? AND ? THEN clicks ELSE 0 END), 0) AS current_month_clicks,
         COALESCE(SUM(CASE WHEN report_date BETWEEN ? AND ? THEN conversions ELSE 0 END), 0) AS current_month_conversions,
         COALESCE(SUM(CASE WHEN report_date BETWEEN ? AND ? THEN spend ELSE 0 END), 0) AS prev_month_spend,
         COALESCE(SUM(CASE WHEN report_date BETWEEN ? AND ? THEN spend ELSE 0 END), 0) AS selected_spend
       FROM google_ads_daily_reports
       WHERE account_id = ?
         AND report_date BETWEEN ? AND ?`,
      [
        win.today,
        win.yesterday,
        win.currentMonthStart,
        win.currentMonthEnd,
        win.currentMonthStart,
        win.currentMonthEnd,
        win.currentMonthStart,
        win.currentMonthEnd,
        win.currentMonthStart,
        win.currentMonthEnd,
        win.previousMonthStart,
        win.previousMonthEnd,
        selectedRange.startDate,
        selectedRange.endDate,
        acct.id,
        earliest,
        latest,
      ]
    );

    const bucket = byCurrencyMap.get(curr)!;
    const r = rows[0];
    bucket.todaySpend += Number(r?.today_spend || 0);
    bucket.yesterdaySpend += Number(r?.yesterday_spend || 0);
    bucket.currentMonthSpend += Number(r?.current_month_spend || 0);
    bucket.previousMonthSpend += Number(r?.prev_month_spend || 0);
    bucket.selectedRangeSpend += Number(r?.selected_spend || 0);

    if (!isMultiCurrency || curr === primaryCurrency) {
      currentMonthImpressions += Number(r?.current_month_impressions || 0);
      currentMonthClicks += Number(r?.current_month_clicks || 0);
      currentMonthConversions += Number(r?.current_month_conversions || 0);
    }
  }

  // Count verified leads submitted during the current calendar month for scoped dealerships/accounts
  const leadDealerScope = buildDealerAccessFilter(
    filters.user,
    'l.dealer_id',
    filters.dealerId
  );
  const monthLeadRows = await queryRows<RowDataPacket>(
    `SELECT COUNT(*) AS cnt
     FROM google_ads_leads l
     LEFT JOIN google_ads_accounts ga ON ga.id = l.account_id
     INNER JOIN dealers d ON d.id = l.dealer_id
     WHERE ${leadDealerScope.sql}
       AND l.lead_source = 'google_lead_form'
       AND DATE(l.submitted_at) BETWEEN ? AND ?
       ${filters.accountId !== undefined ? 'AND l.account_id = ?' : ''}
       ${isMultiCurrency ? 'AND COALESCE(ga.currency_code, d.currency_code, "USD") = ?' : ''}`,
    [
      ...leadDealerScope.params,
      primaryWindow.currentMonthStart,
      primaryWindow.currentMonthEnd,
      ...(filters.accountId !== undefined ? [filters.accountId] : []),
      ...(isMultiCurrency ? [primaryCurrency] : []),
    ]
  );
  currentMonthLeads = Number(monthLeadRows[0]?.cnt || 0);

  const byCurrency = Array.from(byCurrencyMap.values()).map((b) => ({
    currencyCode: b.currencyCode,
    todaySpend: Number(b.todaySpend.toFixed(2)),
    yesterdaySpend: Number(b.yesterdaySpend.toFixed(2)),
    currentMonthSpend: Number(b.currentMonthSpend.toFixed(2)),
    previousMonthSpend: Number(b.previousMonthSpend.toFixed(2)),
    selectedRangeSpend: Number(b.selectedRangeSpend.toFixed(2)),
  }));

  const primaryBucket = byCurrency.find(
    (b) => b.currencyCode === primaryCurrency
  ) || {
    todaySpend: 0,
    yesterdaySpend: 0,
    currentMonthSpend: 0,
    previousMonthSpend: 0,
    selectedRangeSpend: 0,
  };

  // Campaign-wise spending breakdown for the selected date range (includes paused campaigns with spend > 0)
  const dealerScope = buildDealerAccessFilter(
    filters.user,
    'ga.dealer_id',
    filters.dealerId
  );

  // Sum active daily budgets across enabled campaigns in primary currency
  const budgetRows = await queryRows<RowDataPacket>(
    `SELECT COALESCE(SUM(c.daily_budget), 0) AS total_daily_budget
     FROM google_ads_campaigns c
     INNER JOIN google_ads_accounts ga ON ga.id = c.account_id
     WHERE ${dealerScope.sql}
       AND ga.is_manager_account = 0
       AND c.campaign_status = 'ENABLED'
       AND ga.currency_code = ?
       ${filters.accountId !== undefined ? 'AND ga.id = ?' : ''}`,
    [
      ...dealerScope.params,
      primaryCurrency,
      ...(filters.accountId !== undefined ? [filters.accountId] : []),
    ]
  );
  const activeDailyBudget = Number(
    Number(budgetRows[0]?.total_daily_budget || 0).toFixed(2)
  );

  const campaignSpendRows = await queryRows<RowDataPacket>(
    `SELECT
       ga.id AS account_id,
       ga.currency_code,
       c.campaign_id,
       c.campaign_name,
       c.campaign_type,
       c.campaign_status,
       COALESCE(SUM(dr.spend), 0) AS spend,
       COALESCE(SUM(dr.clicks), 0) AS clicks,
       COALESCE(SUM(dr.conversions), 0) AS conversions
     FROM google_ads_campaigns c
     INNER JOIN google_ads_accounts ga ON ga.id = c.account_id
     LEFT JOIN google_ads_daily_reports dr
       ON dr.account_id = c.account_id
       AND dr.campaign_id = c.campaign_id
       AND dr.report_date BETWEEN ? AND ?
     WHERE ${dealerScope.sql}
       AND ga.is_manager_account = 0
       ${filters.accountId !== undefined ? 'AND ga.id = ?' : ''}
     GROUP BY ga.id, ga.currency_code, c.campaign_id, c.campaign_name, c.campaign_type, c.campaign_status
     HAVING spend > 0
     ORDER BY spend DESC
     LIMIT 25`,
    [
      selectedRange.startDate,
      selectedRange.endDate,
      ...dealerScope.params,
      ...(filters.accountId !== undefined ? [filters.accountId] : []),
    ]
  );

  const totalCampaignSpendRef = campaignSpendRows
    .filter((r) => !isMultiCurrency || r.currency_code === primaryCurrency)
    .reduce((acc, r) => acc + Number(r.spend || 0), 0);

  const campaignSpending = campaignSpendRows.map((r) => {
    const spend = Number(r.spend || 0);
    return {
      accountId: Number(r.account_id),
      campaignId: String(r.campaign_id),
      campaignName: String(r.campaign_name),
      campaignType: String(r.campaign_type),
      campaignStatus: String(r.campaign_status),
      currencyCode: String(r.currency_code || primaryCurrency).toUpperCase(),
      spend: Number(spend.toFixed(2)),
      clicks: Number(r.clicks || 0),
      conversions: Number(Number(r.conversions || 0).toFixed(2)),
      sharePercent:
        totalCampaignSpendRef > 0 &&
        (!isMultiCurrency || r.currency_code === primaryCurrency)
          ? Number(((spend / totalCampaignSpendRef) * 100).toFixed(1))
          : 0,
    };
  });

  // Dedicated Current Calendar Month campaign-by-campaign spend & budget breakdown for Client Dashboard
  const currentMonthCampaignRows = await queryRows<RowDataPacket>(
    `SELECT
       ga.id AS account_id,
       ga.currency_code,
       c.campaign_id,
       c.campaign_name,
       c.campaign_type,
       c.campaign_status,
       c.daily_budget,
       c.total_budget,
       COALESCE(SUM(dr.spend), 0) AS spend,
       COALESCE(SUM(dr.impressions), 0) AS impressions,
       COALESCE(SUM(dr.clicks), 0) AS clicks,
       COALESCE(SUM(dr.conversions), 0) AS conversions
     FROM google_ads_campaigns c
     INNER JOIN google_ads_accounts ga ON ga.id = c.account_id
     LEFT JOIN google_ads_daily_reports dr
       ON dr.account_id = c.account_id
       AND dr.campaign_id = c.campaign_id
       AND dr.report_date BETWEEN ? AND ?
     WHERE ${dealerScope.sql}
       AND ga.is_manager_account = 0
       ${filters.accountId !== undefined ? 'AND ga.id = ?' : ''}
     GROUP BY ga.id, ga.currency_code, c.campaign_id, c.campaign_name, c.campaign_type, c.campaign_status, c.daily_budget, c.total_budget
     HAVING spend > 0 OR c.campaign_status = 'ENABLED'
     ORDER BY spend DESC, (c.campaign_status = 'ENABLED') DESC, c.campaign_name ASC
     LIMIT 25`,
    [
      primaryWindow.currentMonthStart,
      primaryWindow.currentMonthEnd,
      ...dealerScope.params,
      ...(filters.accountId !== undefined ? [filters.accountId] : []),
    ]
  );

  // Resolve Billing Amount Added This Month across scoped accounts:
  // 1) Synced Google Ads Billing (`google_ads_billing_profiles` + `google_ads_billing_transactions`:
  //    account_budget orders, account_budget_proposal approvals, Billing CSV imports, or recorded Billing payments)
  // 2) Explicit monthly budget override (`google_ads_monthly_budgets`)
  // Never fabricates "Billing Amount Added" by multiplying daily campaign budgets; instead exposes
  // `monthlyCampaignBudgetAllocation` separately so Billing Funds Added reflects real Google Ads Billing data.
  const currentMonthKey = primaryWindow.currentMonthStart.slice(0, 7);
  const currentMonthFullEnd = `${currentMonthKey}-${String(
    primaryWindow.daysInCurrentMonth
  ).padStart(2, '0')}`;
  const scopedAccountIds = accounts.map((a) => a.id);

  const [storedBudgetRows, billingProfileRows, billingTxRows] =
    scopedAccountIds.length > 0
      ? await Promise.all([
          queryRows<RowDataPacket>(
            `SELECT account_id, budget_amount, budget_source, currency_code
             FROM google_ads_monthly_budgets
             WHERE budget_month = ?
               AND account_id IN (?)`,
            [currentMonthKey, scopedAccountIds]
          ),
          queryRows<RowDataPacket>(
            `SELECT *
             FROM google_ads_billing_profiles
             WHERE account_id IN (?)`,
            [scopedAccountIds]
          ),
          queryRows<RowDataPacket>(
            `SELECT id, account_id, transaction_date, transaction_type, amount, currency_code, description, source
             FROM google_ads_billing_transactions
             WHERE account_id IN (?)
               AND transaction_date BETWEEN ? AND ?
             ORDER BY transaction_date DESC, id DESC`,
            [scopedAccountIds, primaryWindow.currentMonthStart, currentMonthFullEnd]
          ),
        ])
      : [[], [], []];

  const storedBudgetByAccount = new Map<
    number,
    { amount: number; source: 'google_account_budget' | 'manual_override' }
  >();
  for (const bRow of storedBudgetRows) {
    const amt = Number(bRow.budget_amount || 0);
    if (amt > 0) {
      storedBudgetByAccount.set(Number(bRow.account_id), {
        amount: amt,
        source:
          bRow.budget_source === 'manual_override'
            ? 'manual_override'
            : 'google_account_budget',
      });
    }
  }

  let billingProfile: BillingProfileSummary | null = null;
  if (billingProfileRows.length > 0) {
    const primaryProf =
      billingProfileRows.find(
        (p) =>
          String(p.currency_code || primaryCurrency).toUpperCase() ===
          primaryCurrency
      ) || billingProfileRows[0];

    let totalServed = 0;
    let totalAdj = 0;
    for (const p of billingProfileRows) {
      const pCurr = String(p.currency_code || primaryCurrency).toUpperCase();
      if (!isMultiCurrency || pCurr === primaryCurrency) {
        totalServed += Number(p.amount_served || 0);
        totalAdj += Number(p.total_adjustments || 0);
      }
    }

    billingProfile = {
      paymentsAccountId: primaryProf.payments_account_id
        ? String(primaryProf.payments_account_id)
        : null,
      paymentsAccountName: primaryProf.payments_account_name
        ? String(primaryProf.payments_account_name)
        : null,
      paymentsProfileId: primaryProf.payments_profile_id
        ? String(primaryProf.payments_profile_id)
        : null,
      paymentsProfileName: primaryProf.payments_profile_name
        ? String(primaryProf.payments_profile_name)
        : null,
      spendingLimitType: String(primaryProf.spending_limit_type || 'INFINITE'),
      amountServedTotal: Number(totalServed.toFixed(2)),
      totalAdjustments: Number(totalAdj.toFixed(2)),
      lastBillingSyncedAt: primaryProf.last_billing_synced_at
        ? String(primaryProf.last_billing_synced_at)
        : null,
    };
  }

  const billingTransactionsThisMonth: BillingTransactionItem[] = [];
  const paymentsByAccount = new Map<number, number>();
  const apiBudgetOrdersByAccount = new Map<number, number>();

  for (const tx of billingTxRows) {
    const acctId = Number(tx.account_id);
    const curr = String(tx.currency_code || primaryCurrency).toUpperCase();
    const amt = Number(tx.amount || 0);
    const txType = String(
      tx.transaction_type
    ) as BillingTransactionItem['transactionType'];
    const txSource = String(tx.source) as BillingTransactionItem['source'];

    billingTransactionsThisMonth.push({
      id: Number(tx.id),
      accountId: acctId,
      transactionDate: String(tx.transaction_date).slice(0, 10),
      transactionType: txType,
      amount: Number(amt.toFixed(2)),
      currencyCode: curr,
      description: String(tx.description),
      source: txSource,
    });

    if (isMultiCurrency && curr !== primaryCurrency) continue;

    if (txType === 'payment' && amt > 0) {
      paymentsByAccount.set(acctId, (paymentsByAccount.get(acctId) || 0) + amt);
    } else if (txType === 'account_budget_order' && amt > 0) {
      // Take the highest active budget order if both account_budget and proposal exist, or sum distinct orders
      apiBudgetOrdersByAccount.set(
        acctId,
        Math.max(apiBudgetOrdersByAccount.get(acctId) || 0, amt)
      );
    }
  }

  // Compute Campaign Monthly Budget allocation separately for reference
  const monthlyCampaignBudgetAllocation = Number(
    (activeDailyBudget * primaryWindow.daysInCurrentMonth).toFixed(2)
  );

  let monthlyBudgetAdded = 0;
  let hasManualOverride = false;
  let hasBillingPayments = false;
  let hasAccountBudget = false;

  for (const acct of accounts) {
    const curr = (acct.currency_code || 'USD').toUpperCase();
    if (isMultiCurrency && curr !== primaryCurrency) continue;

    const paySum = paymentsByAccount.get(acct.id) || 0;
    const stored = storedBudgetByAccount.get(acct.id);
    const apiOrder = apiBudgetOrdersByAccount.get(acct.id) || 0;

    if (paySum > 0) {
      monthlyBudgetAdded += paySum;
      hasBillingPayments = true;
    } else if (stored && stored.source === 'manual_override' && stored.amount > 0) {
      monthlyBudgetAdded += stored.amount;
      hasManualOverride = true;
    } else if (stored && stored.source === 'google_account_budget' && stored.amount > 0) {
      monthlyBudgetAdded += stored.amount;
      hasAccountBudget = true;
    } else if (apiOrder > 0) {
      monthlyBudgetAdded += apiOrder;
      hasAccountBudget = true;
    }
  }

  monthlyBudgetAdded = Number(monthlyBudgetAdded.toFixed(2));
  const monthlyBudgetSource: MonthlyBudgetSource = hasBillingPayments
    ? 'billing_payments'
    : hasAccountBudget
      ? 'google_account_budget'
      : hasManualOverride
        ? 'manual_override'
        : billingProfile || activeDailyBudget > 0
          ? 'auto_pay_card'
          : 'unconfigured';

  const monthlyBudgetRemaining = Number(
    (monthlyBudgetAdded - primaryBucket.currentMonthSpend).toFixed(2)
  );
  const monthlyBudgetUtilizationPercent =
    monthlyBudgetAdded > 0
      ? Number(
          ((primaryBucket.currentMonthSpend / monthlyBudgetAdded) * 100).toFixed(
            1
          )
        )
      : 0;

  const monthTotalSpendRef =
    primaryBucket.currentMonthSpend > 0
      ? primaryBucket.currentMonthSpend
      : currentMonthCampaignRows
          .filter((r) => !isMultiCurrency || r.currency_code === primaryCurrency)
          .reduce((acc, r) => acc + Number(r.spend || 0), 0);

  const currentMonthCampaigns = currentMonthCampaignRows.map((r) => {
    const spend = Number(r.spend || 0);
    const dailyBudget = Number(Number(r.daily_budget || 0).toFixed(2));
    const totalBudget = Number(Number(r.total_budget || 0).toFixed(2));
    const monthlyBudget = Number(
      (
        totalBudget > 0
          ? totalBudget
          : dailyBudget > 0
            ? dailyBudget * primaryWindow.daysInCurrentMonth
            : 0
      ).toFixed(2)
    );
    return {
      accountId: Number(r.account_id),
      campaignId: String(r.campaign_id),
      campaignName: String(r.campaign_name),
      campaignType: String(r.campaign_type),
      campaignStatus: String(r.campaign_status),
      dailyBudget,
      monthlyBudget,
      currencyCode: String(r.currency_code || primaryCurrency).toUpperCase(),
      spend: Number(spend.toFixed(2)),
      impressions: Number(r.impressions || 0),
      clicks: Number(r.clicks || 0),
      conversions: Number(Number(r.conversions || 0).toFixed(2)),
      sharePercent:
        monthTotalSpendRef > 0 &&
        (!isMultiCurrency || r.currency_code === primaryCurrency)
          ? Number(((spend / monthTotalSpendRef) * 100).toFixed(1))
          : 0,
    };
  });

  const averageDailySpendThisMonth = Number(
    (
      primaryBucket.currentMonthSpend / primaryWindow.daysElapsedInMonth
    ).toFixed(2)
  );
  const projectedMonthEndSpend = Number(
    (averageDailySpendThisMonth * primaryWindow.daysInCurrentMonth).toFixed(2)
  );
  const currentMonthCostPerLead =
    currentMonthLeads > 0
      ? Number((primaryBucket.currentMonthSpend / currentMonthLeads).toFixed(2))
      : 0;

  const dailyReport = await getGoogleAdsDailyReport(filters);

  return {
    primaryCurrency,
    isMultiCurrency,
    todaySpend: primaryBucket.todaySpend,
    yesterdaySpend: primaryBucket.yesterdaySpend,
    currentMonthSpend: primaryBucket.currentMonthSpend,
    previousMonthSpend: primaryBucket.previousMonthSpend,
    selectedRangeSpend: primaryBucket.selectedRangeSpend,
    currentMonthLabel: primaryWindow.currentMonthLabel,
    previousMonthLabel: primaryWindow.previousMonthLabel,
    currentMonthStartDate: primaryWindow.currentMonthStart,
    currentMonthEndDate: primaryWindow.currentMonthEnd,
    daysElapsedInMonth: primaryWindow.daysElapsedInMonth,
    daysInCurrentMonth: primaryWindow.daysInCurrentMonth,
    averageDailySpendThisMonth,
    projectedMonthEndSpend,
    activeDailyBudget,
    monthlyCampaignBudgetAllocation,
    monthlyBudgetAdded,
    monthlyBudgetRemaining,
    monthlyBudgetUtilizationPercent,
    monthlyBudgetSource,
    billingProfile,
    billingTransactionsThisMonth,
    currentMonthImpressions,
    currentMonthClicks,
    currentMonthConversions: Number(currentMonthConversions.toFixed(2)),
    currentMonthLeads,
    currentMonthCostPerLead,
    byCurrency,
    campaignSpending,
    currentMonthCampaigns,
    dailySpending: dailyReport.series.map((d) => ({
      date: d.date,
      spend: d.spend,
      currencyCode: d.currencyCode,
    })),
  };
}

/**
 * Combined Google Ads + Meta Ads Reporting (Section 12).
 * Keeps platform-specific conversions strictly separate while unifying Spend,
 * Impressions, Clicks, Verified Leads, Cost Per Lead, Dealership Performance, and Daily Spend.
 */
export async function getCombinedPlatformReport(options: {
  user: AuthenticatedUser;
  platform: AdPlatform;
  dealerId?: number;
  accountId?: number;
  preset?: string | null;
  startDate?: string | null;
  endDate?: string | null;
}): Promise<CombinedPlatformReport> {
  if (options.dealerId !== undefined && !canAccessDealer(options.user, options.dealerId)) {
    throw new ApiError(403, 'FORBIDDEN_DEALER', 'Unauthorized dealership filter.');
  }

  const accounts = await getScopedGoogleAccounts(
    options.user,
    options.dealerId,
    options.platform === 'meta_ads' ? undefined : options.accountId
  );

  const primaryTimezone = accounts[0]?.timezone || 'UTC';
  const dateRange = resolveDateRange({
    preset: options.preset,
    startDate: options.startDate,
    endDate: options.endDate,
    timezone: primaryTimezone,
  });

  const dealerScopeD = buildDealerAccessFilter(
    options.user,
    'd.id',
    options.dealerId
  );

  const includeGoogle =
    options.platform === 'all' || options.platform === 'google_ads';
  const includeMeta =
    options.platform === 'all' || options.platform === 'meta_ads';

  // Fetch all authorized active dealerships
  const dealers = await queryRows<RowDataPacket>(
    `SELECT d.id, d.dealer_name, d.currency_code
     FROM dealers d
     WHERE ${dealerScopeD.sql} AND d.is_active = 1
     ORDER BY d.dealer_name ASC`,
    dealerScopeD.params
  );

  const currenciesSet = new Set<string>();
  for (const a of accounts) currenciesSet.add((a.currency_code || 'USD').toUpperCase());
  for (const d of dealers) currenciesSet.add((d.currency_code || 'USD').toUpperCase());
  const primaryCurrency = accounts[0]?.currency_code || dealers[0]?.currency_code || 'USD';
  const isMultiCurrency = currenciesSet.size > 1;

  // 1. Google Ads aggregated by dealership
  const googleDealerMap = new Map<
    number,
    { spend: number; impressions: number; clicks: number; conversions: number; currency: string }
  >();
  if (includeGoogle) {
    const gScope = buildDealerAccessFilter(options.user, 'ga.dealer_id', options.dealerId);
    const gRows = await queryRows<RowDataPacket>(
      `SELECT
         ga.dealer_id,
         MAX(ga.currency_code) AS currency_code,
         COALESCE(SUM(dr.spend), 0) AS spend,
         COALESCE(SUM(dr.impressions), 0) AS impressions,
         COALESCE(SUM(dr.clicks), 0) AS clicks,
         COALESCE(SUM(dr.conversions), 0) AS conversions
       FROM google_ads_accounts ga
       LEFT JOIN google_ads_daily_reports dr
         ON dr.account_id = ga.id AND dr.report_date BETWEEN ? AND ?
       WHERE ${gScope.sql}
         AND ga.is_manager_account = 0
         ${options.accountId ? 'AND ga.id = ?' : ''}
       GROUP BY ga.dealer_id`,
      [
        dateRange.startDate,
        dateRange.endDate,
        ...gScope.params,
        ...(options.accountId ? [options.accountId] : []),
      ]
    );
    for (const r of gRows) {
      googleDealerMap.set(Number(r.dealer_id), {
        spend: Number(r.spend || 0),
        impressions: Number(r.impressions || 0),
        clicks: Number(r.clicks || 0),
        conversions: Number(r.conversions || 0),
        currency: String(r.currency_code || primaryCurrency),
      });
    }
  }

  // 2. Meta Ads aggregated by dealership
  const metaDealerMap = new Map<
    number,
    { spend: number; impressions: number; clicks: number; results: number; currency: string }
  >();
  if (includeMeta) {
    const mScope = buildDealerAccessFilter(options.user, 'ma.dealer_id', options.dealerId);
    const mRows = await queryRows<RowDataPacket>(
      `SELECT
         ma.dealer_id,
         MAX(ma.currency_code) AS currency_code,
         COALESCE(SUM(dr.spend), 0) AS spend,
         COALESCE(SUM(dr.impressions), 0) AS impressions,
         COALESCE(SUM(dr.clicks), 0) AS clicks,
         COALESCE(SUM(dr.results), 0) AS results
       FROM meta_ads_accounts ma
       LEFT JOIN meta_ads_daily_reports dr
         ON dr.account_id = ma.id AND dr.report_date BETWEEN ? AND ?
       WHERE ${mScope.sql}
       GROUP BY ma.dealer_id`,
      [dateRange.startDate, dateRange.endDate, ...mScope.params]
    );
    for (const r of mRows) {
      metaDealerMap.set(Number(r.dealer_id), {
        spend: Number(r.spend || 0),
        impressions: Number(r.impressions || 0),
        clicks: Number(r.clicks || 0),
        results: Number(r.results || 0),
        currency: String(r.currency_code || primaryCurrency),
      });
    }
  }

  // 3. Actual Lead records per dealership (Google Ads Leads + Meta Ads Leads)
  const googleLeadsDealerMap = new Map<number, number>();
  if (includeGoogle) {
    const glScope = buildDealerAccessFilter(options.user, 'l.dealer_id', options.dealerId);
    const glRows = await queryRows<RowDataPacket>(
      `SELECT l.dealer_id, COUNT(*) AS cnt
       FROM google_ads_leads l
       WHERE ${glScope.sql}
         AND l.lead_source = 'google_lead_form'
         AND DATE(l.submitted_at) BETWEEN ? AND ?
         ${options.accountId ? 'AND l.account_id = ?' : ''}
       GROUP BY l.dealer_id`,
      [
        ...glScope.params,
        dateRange.startDate,
        dateRange.endDate,
        ...(options.accountId ? [options.accountId] : []),
      ]
    );
    for (const r of glRows) {
      googleLeadsDealerMap.set(Number(r.dealer_id), Number(r.cnt || 0));
    }
  }

  const metaLeadsDealerMap = new Map<number, number>();
  if (includeMeta) {
    const mlScope = buildDealerAccessFilter(options.user, 'ml.dealer_id', options.dealerId);
    const mlRows = await queryRows<RowDataPacket>(
      `SELECT ml.dealer_id, COUNT(*) AS cnt
       FROM meta_ads_leads ml
       WHERE ${mlScope.sql}
         AND DATE(ml.submitted_at) BETWEEN ? AND ?
       GROUP BY ml.dealer_id`,
      [...mlScope.params, dateRange.startDate, dateRange.endDate]
    );
    for (const r of mlRows) {
      metaLeadsDealerMap.set(Number(r.dealer_id), Number(r.cnt || 0));
    }
  }

  let gSpendTotal = 0;
  let gImprTotal = 0;
  let gClicksTotal = 0;
  let gLeadsTotal = 0;
  let gPlatformConvTotal = 0;

  let mSpendTotal = 0;
  let mImprTotal = 0;
  let mClicksTotal = 0;
  let mLeadsTotal = 0;
  let mPlatformResultsTotal = 0;

  const dealershipPerformance = dealers.map((d) => {
    const id = Number(d.id);
    const g = googleDealerMap.get(id);
    const m = metaDealerMap.get(id);
    const gLeads = googleLeadsDealerMap.get(id) || 0;
    const mLeads = metaLeadsDealerMap.get(id) || 0;

    const googleSpend = g?.spend || 0;
    const metaSpend = m?.spend || 0;
    const totalSpend = googleSpend + metaSpend;
    const impressions = (g?.impressions || 0) + (m?.impressions || 0);
    const clicks = (g?.clicks || 0) + (m?.clicks || 0);
    const totalLeads = gLeads + mLeads;

    gSpendTotal += googleSpend;
    gImprTotal += g?.impressions || 0;
    gClicksTotal += g?.clicks || 0;
    gLeadsTotal += gLeads;
    gPlatformConvTotal += g?.conversions || 0;

    mSpendTotal += metaSpend;
    mImprTotal += m?.impressions || 0;
    mClicksTotal += m?.clicks || 0;
    mLeadsTotal += mLeads;
    mPlatformResultsTotal += m?.results || 0;

    return {
      dealerId: id,
      dealerName: String(d.dealer_name),
      currencyCode: g?.currency || m?.currency || String(d.currency_code || 'USD'),
      googleSpend: Number(googleSpend.toFixed(2)),
      metaSpend: Number(metaSpend.toFixed(2)),
      totalSpend: Number(totalSpend.toFixed(2)),
      impressions,
      clicks,
      googleLeads: gLeads,
      metaLeads: mLeads,
      totalLeads,
      costPerLead:
        totalLeads > 0 ? Number((totalSpend / totalLeads).toFixed(2)) : 0,
    };
  });

  // 4. Daily spend across platforms
  const allDates = enumerateDatesBetween(dateRange.startDate, dateRange.endDate);
  const gDailySpend = new Map<string, number>();
  const mDailySpend = new Map<string, number>();
  const gDailyLeads = new Map<string, number>();
  const mDailyLeads = new Map<string, number>();

  if (includeGoogle) {
    const gScope = buildDealerAccessFilter(options.user, 'ga.dealer_id', options.dealerId);
    const rows = await queryRows<RowDataPacket>(
      `SELECT dr.report_date, COALESCE(SUM(dr.spend), 0) AS spend
       FROM google_ads_daily_reports dr
       INNER JOIN google_ads_accounts ga ON ga.id = dr.account_id
       WHERE ${gScope.sql}
         AND ga.is_manager_account = 0
         AND dr.report_date BETWEEN ? AND ?
         ${options.accountId ? 'AND ga.id = ?' : ''}
       GROUP BY dr.report_date`,
      [
        ...gScope.params,
        dateRange.startDate,
        dateRange.endDate,
        ...(options.accountId ? [options.accountId] : []),
      ]
    );
    for (const r of rows) gDailySpend.set(String(r.report_date).slice(0, 10), Number(r.spend || 0));

    const glScope = buildDealerAccessFilter(options.user, 'l.dealer_id', options.dealerId);
    const lRows = await queryRows<RowDataPacket>(
      `SELECT DATE(l.submitted_at) AS dt, COUNT(*) AS cnt
       FROM google_ads_leads l
       WHERE ${glScope.sql}
         AND l.lead_source = 'google_lead_form'
         AND DATE(l.submitted_at) BETWEEN ? AND ?
         ${options.accountId ? 'AND l.account_id = ?' : ''}
       GROUP BY DATE(l.submitted_at)`,
      [
        ...glScope.params,
        dateRange.startDate,
        dateRange.endDate,
        ...(options.accountId ? [options.accountId] : []),
      ]
    );
    for (const r of lRows) gDailyLeads.set(String(r.dt).slice(0, 10), Number(r.cnt || 0));
  }

  if (includeMeta) {
    const mScope = buildDealerAccessFilter(options.user, 'ma.dealer_id', options.dealerId);
    const rows = await queryRows<RowDataPacket>(
      `SELECT dr.report_date, COALESCE(SUM(dr.spend), 0) AS spend
       FROM meta_ads_daily_reports dr
       INNER JOIN meta_ads_accounts ma ON ma.id = dr.account_id
       WHERE ${mScope.sql}
         AND dr.report_date BETWEEN ? AND ?
       GROUP BY dr.report_date`,
      [...mScope.params, dateRange.startDate, dateRange.endDate]
    );
    for (const r of rows) mDailySpend.set(String(r.report_date).slice(0, 10), Number(r.spend || 0));

    const mlScope = buildDealerAccessFilter(options.user, 'ml.dealer_id', options.dealerId);
    const lRows = await queryRows<RowDataPacket>(
      `SELECT DATE(ml.submitted_at) AS dt, COUNT(*) AS cnt
       FROM meta_ads_leads ml
       WHERE ${mlScope.sql}
         AND DATE(ml.submitted_at) BETWEEN ? AND ?
       GROUP BY DATE(ml.submitted_at)`,
      [...mlScope.params, dateRange.startDate, dateRange.endDate]
    );
    for (const r of lRows) mDailyLeads.set(String(r.dt).slice(0, 10), Number(r.cnt || 0));
  }

  const dailySpend = allDates.map((date) => {
    const gs = gDailySpend.get(date) || 0;
    const ms = mDailySpend.get(date) || 0;
    const gl = gDailyLeads.get(date) || 0;
    const ml = mDailyLeads.get(date) || 0;
    return {
      date,
      googleSpend: Number(gs.toFixed(2)),
      metaSpend: Number(ms.toFixed(2)),
      totalSpend: Number((gs + ms).toFixed(2)),
      googleLeads: gl,
      metaLeads: ml,
      totalLeads: gl + ml,
    };
  });

  // 5. Top cross-platform campaign performance (keeping platform conversion labels distinct)
  const campaigns: CombinedPlatformReport['campaigns'] = [];

  if (includeGoogle) {
    const gScope = buildDealerAccessFilter(options.user, 'ga.dealer_id', options.dealerId);
    const rows = await queryRows<RowDataPacket>(
      `SELECT
         d.dealer_name,
         ga.account_name,
         ga.currency_code,
         c.campaign_id,
         c.campaign_name,
         c.campaign_type,
         c.campaign_status,
         COALESCE(SUM(dr.impressions), 0) AS impressions,
         COALESCE(SUM(dr.clicks), 0) AS clicks,
         COALESCE(SUM(dr.spend), 0) AS spend,
         COALESCE(SUM(dr.conversions), 0) AS conversions,
         (
           SELECT COUNT(*)
           FROM google_ads_leads gl
           WHERE gl.campaign_id = c.campaign_id
             AND gl.dealer_id = ga.dealer_id
             AND gl.lead_source = 'google_lead_form'
             AND DATE(gl.submitted_at) BETWEEN ? AND ?
         ) AS leads_count
       FROM google_ads_campaigns c
       INNER JOIN google_ads_accounts ga ON ga.id = c.account_id
       INNER JOIN dealers d ON d.id = ga.dealer_id
       LEFT JOIN google_ads_daily_reports dr
         ON dr.account_id = c.account_id
         AND dr.campaign_id = c.campaign_id
         AND dr.report_date BETWEEN ? AND ?
       WHERE ${gScope.sql}
         AND ga.is_manager_account = 0
         AND c.campaign_status = 'ENABLED'
         ${options.accountId ? 'AND ga.id = ?' : ''}
       GROUP BY d.dealer_name, ga.id, ga.account_name, ga.currency_code, ga.dealer_id, c.campaign_id, c.campaign_name, c.campaign_type, c.campaign_status
       ORDER BY spend DESC
       LIMIT 30`,
      [
        dateRange.startDate,
        dateRange.endDate,
        dateRange.startDate,
        dateRange.endDate,
        ...gScope.params,
        ...(options.accountId ? [options.accountId] : []),
      ]
    );

    for (const r of rows) {
      const impressions = Number(r.impressions || 0);
      const clicks = Number(r.clicks || 0);
      const spend = Number(r.spend || 0);
      const leads = Number(r.leads_count || 0);
      campaigns.push({
        platform: 'google_ads',
        dealerName: String(r.dealer_name),
        accountName: String(r.account_name),
        currencyCode: String(r.currency_code || 'USD'),
        campaignId: String(r.campaign_id),
        campaignName: String(r.campaign_name),
        campaignType: String(r.campaign_type),
        status: String(r.campaign_status),
        impressions,
        clicks,
        ctr: impressions > 0 ? Number(((clicks / impressions) * 100).toFixed(2)) : 0,
        spend: Number(spend.toFixed(2)),
        leads,
        costPerLead: leads > 0 ? Number((spend / leads).toFixed(2)) : 0,
        platformSpecificConversions: Number(Number(r.conversions || 0).toFixed(2)),
        platformConversionLabel: 'Google Ads Conversions',
      });
    }
  }

  if (includeMeta) {
    const mScope = buildDealerAccessFilter(options.user, 'ma.dealer_id', options.dealerId);
    const rows = await queryRows<RowDataPacket>(
      `SELECT
         d.dealer_name,
         ma.account_name,
         ma.currency_code,
         c.campaign_id,
         c.campaign_name,
         c.objective,
         c.campaign_status,
         COALESCE(SUM(dr.impressions), 0) AS impressions,
         COALESCE(SUM(dr.clicks), 0) AS clicks,
         COALESCE(SUM(dr.spend), 0) AS spend,
         COALESCE(SUM(dr.results), 0) AS results,
         (
           SELECT COUNT(*)
           FROM meta_ads_leads ml
           WHERE ml.campaign_id = c.campaign_id
             AND ml.dealer_id = ma.dealer_id
             AND DATE(ml.submitted_at) BETWEEN ? AND ?
         ) AS leads_count
       FROM meta_ads_campaigns c
       INNER JOIN meta_ads_accounts ma ON ma.id = c.account_id
       INNER JOIN dealers d ON d.id = ma.dealer_id
       LEFT JOIN meta_ads_daily_reports dr
         ON dr.account_id = c.account_id
         AND dr.campaign_id = c.campaign_id
         AND dr.report_date BETWEEN ? AND ?
       WHERE ${mScope.sql}
       GROUP BY d.dealer_name, ma.id, ma.account_name, ma.currency_code, ma.dealer_id, c.campaign_id, c.campaign_name, c.objective, c.campaign_status
       ORDER BY spend DESC
       LIMIT 30`,
      [
        dateRange.startDate,
        dateRange.endDate,
        dateRange.startDate,
        dateRange.endDate,
        ...mScope.params,
      ]
    );

    for (const r of rows) {
      const impressions = Number(r.impressions || 0);
      const clicks = Number(r.clicks || 0);
      const spend = Number(r.spend || 0);
      const leads = Number(r.leads_count || 0);
      campaigns.push({
        platform: 'meta_ads',
        dealerName: String(r.dealer_name),
        accountName: String(r.account_name),
        currencyCode: String(r.currency_code || 'USD'),
        campaignId: String(r.campaign_id),
        campaignName: String(r.campaign_name),
        campaignType: String(r.objective),
        status: String(r.campaign_status),
        impressions,
        clicks,
        ctr: impressions > 0 ? Number(((clicks / impressions) * 100).toFixed(2)) : 0,
        spend: Number(spend.toFixed(2)),
        leads,
        costPerLead: leads > 0 ? Number((spend / leads).toFixed(2)) : 0,
        platformSpecificConversions: Number(Number(r.results || 0).toFixed(2)),
        platformConversionLabel: 'Meta Ads Results',
      });
    }
  }

  campaigns.sort((a, b) => b.spend - a.spend);

  const combinedSpend = gSpendTotal + mSpendTotal;
  const combinedImpr = gImprTotal + mImprTotal;
  const combinedClicks = gClicksTotal + mClicksTotal;
  const combinedLeads = gLeadsTotal + mLeadsTotal;

  return {
    platformFilter: options.platform,
    dateRange: {
      preset: dateRange.preset,
      startDate: dateRange.startDate,
      endDate: dateRange.endDate,
    },
    primaryCurrency: String(primaryCurrency).toUpperCase(),
    isMultiCurrency,
    totals: {
      spend: Number(combinedSpend.toFixed(2)),
      impressions: combinedImpr,
      clicks: combinedClicks,
      ctr:
        combinedImpr > 0
          ? Number(((combinedClicks / combinedImpr) * 100).toFixed(2))
          : 0,
      leads: combinedLeads,
      costPerLead:
        combinedLeads > 0
          ? Number((combinedSpend / combinedLeads).toFixed(2))
          : 0,
    },
    platformBreakdown: {
      googleAds: {
        spend: Number(gSpendTotal.toFixed(2)),
        impressions: gImprTotal,
        clicks: gClicksTotal,
        leads: gLeadsTotal,
        costPerLead:
          gLeadsTotal > 0 ? Number((gSpendTotal / gLeadsTotal).toFixed(2)) : 0,
        platformReportedConversions: Number(gPlatformConvTotal.toFixed(2)),
        costPerPlatformConversion:
          gPlatformConvTotal > 0
            ? Number((gSpendTotal / gPlatformConvTotal).toFixed(2))
            : 0,
      },
      metaAds: {
        spend: Number(mSpendTotal.toFixed(2)),
        impressions: mImprTotal,
        clicks: mClicksTotal,
        leads: mLeadsTotal,
        costPerLead:
          mLeadsTotal > 0 ? Number((mSpendTotal / mLeadsTotal).toFixed(2)) : 0,
        platformReportedResults: Number(mPlatformResultsTotal.toFixed(2)),
        costPerPlatformResult:
          mPlatformResultsTotal > 0
            ? Number((mSpendTotal / mPlatformResultsTotal).toFixed(2))
            : 0,
      },
    },
    dealershipPerformance,
    dailySpend,
    campaigns,
  };
}
