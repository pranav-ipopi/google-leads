export type UserRole = 'super_admin' | 'dealer_admin' | 'analyst' | 'viewer';

export type AdPlatform = 'all' | 'google_ads' | 'meta_ads';

export type DateRangePreset =
  | 'today'
  | 'yesterday'
  | 'this_week'
  | 'last_7_days'
  | 'last_30_days'
  | 'this_month'
  | 'last_month'
  | 'custom';

export type ConnectionStatus =
  | 'connected'
  | 'disconnected'
  | 'expired'
  | 'error';

export type LeadSource = 'google_lead_form' | 'website_form';

export type LeadStatus =
  | 'Scheduled'
  | 'Not Scheduled'
  | 'No Status'
  | 'New'
  | 'RNR'
  | 'Follow Up'
  | 'Interested'
  | 'Appointment Booked'
  | 'Contacted'
  | 'Qualified'
  | 'Converted'
  | 'Out of Service'
  | 'Switched Off'
  | 'Busy'
  | 'Not Interested'
  | 'Wrong Number'
  | 'Lost';

export interface LeadRemarkRow {
  id: number;
  leadId: number;
  authorName: string | null;
  statusTo: LeadStatus;
  isNewPatient: 'Yes' | 'No' | null;
  isScheduled: 'Yes' | 'No' | null;
  remark: string;
  nextFollowUpDate: string | null;
  createdAt: string;
}

export type SyncType =
  | 'full'
  | 'incremental'
  | 'historical'
  | 'campaigns'
  | 'daily_reports'
  | 'lead_forms'
  | 'webhook';

export type SyncStatus =
  | 'running'
  | 'completed'
  | 'partial'
  | 'failed'
  | 'rate_limited';

export interface AuthenticatedUser {
  id: number;
  email: string;
  fullName: string;
  role: UserRole;
  dealerIds: number[]; // Empty for super_admin (has access to all dealers)
}

export interface DealerRecord {
  id: number;
  dealerCode: string;
  dealerName: string;
  brand: string | null;
  city: string | null;
  timezone: string;
  currencyCode: string;
  websiteDomain: string | null;
  hasWebhookKey: boolean;
  isActive: boolean;
  createdAt: string;
}

export interface GoogleAdsAccountPublic {
  id: number;
  dealerId: number;
  dealerName?: string;
  customerId: string;
  formattedCustomerId: string;
  managerCustomerId: string | null;
  isManagerAccount: boolean;
  accountName: string;
  currencyCode: string;
  timezone: string;
  oauthEmail: string | null;
  hasOAuthToken?: boolean;
  hasWebhookSecret: boolean;
  connectionStatus: ConnectionStatus;
  lastErrorMessage: string | null;
  lastSyncedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CurrencyMetricBreakdown {
  currencyCode: string;
  spend: number;
  averageCpc: number;
  costPerConversion: number;
  costPerLead: number;
  conversionValue: number;
}

export interface LeadStatusOverviewMetrics {
  newPatientsYes: number;
  oldPatientsNo: number;
  patientPending: number;
  scheduledYes: number;
  notScheduledNo: number;
  scheduledPending: number;
  pendingNotUpdated: number;
}

export interface DashboardSummaryReport {
  dateRange: {
    preset: DateRangePreset;
    startDate: string;
    endDate: string;
    timezone: string;
  };
  lastSyncedAt: string | null;
  primaryCurrency: string;
  isMultiCurrency: boolean;
  currencyBreakdowns: CurrencyMetricBreakdown[];
  totalSpend: number;
  totalImpressions: number;
  totalClicks: number;
  ctr: number;
  averageCpc: number;
  totalConversions: number;
  activeCampaignConversions: number;
  conversionRate: number;
  costPerConversion: number;
  conversionValue: number;
  totalLeads: number;
  googleFormLeads: number;
  websiteLeads: number;
  costPerLead: number;
  qualifiedLeads: number;
  qualificationPercentage: number;
  leadStatusOverview: LeadStatusOverviewMetrics;
}

export interface DailyPerformancePoint {
  date: string;
  spend: number;
  impressions: number;
  clicks: number;
  ctr: number;
  averageCpc: number;
  conversions: number;
  conversionValue: number;
  costPerConversion: number;
  leads: number;
  currencyCode: string;
}

export type MonthlyBudgetSource =
  | 'google_account_budget'
  | 'billing_payments'
  | 'manual_override'
  | 'auto_pay_card'
  | 'unconfigured';

export interface BillingTransactionItem {
  id: number;
  accountId: number;
  transactionDate: string;
  transactionType:
    | 'payment'
    | 'account_budget_order'
    | 'credit_adjustment'
    | 'invoice';
  amount: number;
  currencyCode: string;
  description: string;
  source: 'google_ads_api' | 'billing_csv_import' | 'manual_entry';
}

export interface BillingProfileSummary {
  paymentsAccountId: string | null;
  paymentsAccountName: string | null;
  paymentsProfileId: string | null;
  paymentsProfileName: string | null;
  spendingLimitType: string;
  amountServedTotal: number;
  totalAdjustments: number;
  lastBillingSyncedAt: string | null;
}

export interface SpendingOverviewReport {
  primaryCurrency: string;
  isMultiCurrency: boolean;
  todaySpend: number;
  yesterdaySpend: number;
  currentMonthSpend: number;
  previousMonthSpend: number;
  selectedRangeSpend: number;
  currentMonthLabel: string;
  previousMonthLabel: string;
  currentMonthStartDate: string;
  currentMonthEndDate: string;
  daysElapsedInMonth: number;
  daysInCurrentMonth: number;
  averageDailySpendThisMonth: number;
  projectedMonthEndSpend: number;
  activeDailyBudget: number;
  monthlyCampaignBudgetAllocation: number;
  monthlyBudgetAdded: number;
  monthlyBudgetRemaining: number;
  monthlyBudgetUtilizationPercent: number;
  monthlyBudgetSource: MonthlyBudgetSource;
  billingProfile: BillingProfileSummary | null;
  billingTransactionsThisMonth: BillingTransactionItem[];
  currentMonthImpressions: number;
  currentMonthClicks: number;
  currentMonthConversions: number;
  currentMonthLeads: number;
  currentMonthCostPerLead: number;
  byCurrency: Array<{
    currencyCode: string;
    todaySpend: number;
    yesterdaySpend: number;
    currentMonthSpend: number;
    previousMonthSpend: number;
    selectedRangeSpend: number;
  }>;
  campaignSpending: Array<{
    accountId: number;
    campaignId: string;
    campaignName: string;
    campaignType: string;
    campaignStatus: string;
    currencyCode: string;
    spend: number;
    clicks: number;
    conversions: number;
    sharePercent: number;
  }>;
  currentMonthCampaigns: Array<{
    accountId: number;
    campaignId: string;
    campaignName: string;
    campaignType: string;
    campaignStatus: string;
    dailyBudget: number;
    monthlyBudget: number;
    currencyCode: string;
    spend: number;
    impressions: number;
    clicks: number;
    conversions: number;
    sharePercent: number;
  }>;
  dailySpending: Array<{
    date: string;
    spend: number;
    currencyCode: string;
  }>;
}

export interface CampaignPerformanceRow {
  id: number;
  accountId: number;
  accountName: string;
  dealerId: number;
  dealerName: string;
  currencyCode: string;
  campaignId: string;
  campaignName: string;
  campaignType: string;
  advertisingChannel: string | null;
  campaignStatus: string;
  biddingStrategy: string | null;
  dailyBudget: number;
  startDate: string | null;
  endDate: string | null;
  impressions: number;
  clicks: number;
  ctr: number;
  cpc: number;
  spend: number;
  conversions: number;
  conversionRate: number;
  costPerConversion: number;
  conversionValue: number;
  leadsCount: number;
}

export interface GoogleAdsLeadRow {
  id: number;
  accountId: number | null;
  accountName: string | null;
  dealerId: number;
  dealerName: string;
  campaignId: string | null;
  campaignName: string | null;
  externalLeadId: string | null;
  leadFormId: string | null;
  leadFormName: string | null;
  customerName: string | null;
  phone: string | null;
  email: string | null;
  vehicle: string | null;
  gclid: string | null;
  gbraid: string | null;
  wbraid: string | null;
  campaignSource: string | null;
  landingPage: string | null;
  leadSource: LeadSource;
  leadStatus: LeadStatus;
  consentGranted: boolean;
  adTrackingConsent: boolean;
  notes: string | null;
  lastRemark?: string | null;
  isNewPatient?: 'Yes' | 'No' | null;
  isScheduled?: 'Yes' | 'No' | null;
  nextFollowUpDate?: string | null;
  remarkUpdatedAt?: string | null;
  customFields: Record<string, string> | null;
  submittedAt: string;
  createdAt: string;
}

export interface SyncLogRow {
  id: number;
  accountId: number | null;
  accountName: string | null;
  customerId: string | null;
  syncType: SyncType;
  syncStatus: SyncStatus;
  recordsProcessed: number;
  errorMessage: string | null;
  startedAt: string;
  completedAt: string | null;
}

export interface CombinedPlatformReport {
  platformFilter: AdPlatform;
  dateRange: {
    preset: DateRangePreset;
    startDate: string;
    endDate: string;
  };
  primaryCurrency: string;
  isMultiCurrency: boolean;
  totals: {
    spend: number;
    impressions: number;
    clicks: number;
    ctr: number;
    leads: number;
    costPerLead: number;
  };
  // Platform-specific conversion metrics kept strictly separate per Section 12
  platformBreakdown: {
    googleAds: {
      spend: number;
      impressions: number;
      clicks: number;
      leads: number;
      costPerLead: number;
      platformReportedConversions: number;
      costPerPlatformConversion: number;
    };
    metaAds: {
      spend: number;
      impressions: number;
      clicks: number;
      leads: number;
      costPerLead: number;
      platformReportedResults: number;
      costPerPlatformResult: number;
    };
  };
  dealershipPerformance: Array<{
    dealerId: number;
    dealerName: string;
    currencyCode: string;
    googleSpend: number;
    metaSpend: number;
    totalSpend: number;
    impressions: number;
    clicks: number;
    googleLeads: number;
    metaLeads: number;
    totalLeads: number;
    costPerLead: number;
  }>;
  dailySpend: Array<{
    date: string;
    googleSpend: number;
    metaSpend: number;
    totalSpend: number;
    googleLeads: number;
    metaLeads: number;
    totalLeads: number;
  }>;
  campaigns: Array<{
    platform: 'google_ads' | 'meta_ads';
    dealerName: string;
    accountName: string;
    currencyCode: string;
    campaignId: string;
    campaignName: string;
    campaignType: string;
    status: string;
    impressions: number;
    clicks: number;
    ctr: number;
    spend: number;
    leads: number;
    costPerLead: number;
    platformSpecificConversions: number;
    platformConversionLabel: string;
  }>;
}
