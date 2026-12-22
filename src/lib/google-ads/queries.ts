/**
 * Google Ads Query Language (GAQL) builders.
 * Adapts automatically across Google Ads API versions (v23–v26+ use campaign.start_date_time/end_date_time).
 */

function parseApiMajorVersion(versionStr: string): number {
  const match = versionStr.match(/^v(\d+)/i);
  return match ? Number(match[1]) : 26;
}

function assertSafeIsoDate(dateStr: string, label: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    throw new Error(`Invalid GAQL ${label}: expected YYYY-MM-DD.`);
  }
  return dateStr;
}

function assertSafeDateTimeFloor(dateTimeStr: string): string {
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(dateTimeStr)) {
    throw new Error('Invalid GAQL datetime filter format.');
  }
  return dateTimeStr;
}

export function buildCustomerProfileGaql(): string {
  return `
    SELECT
      customer.id,
      customer.descriptive_name,
      customer.currency_code,
      customer.time_zone,
      customer.manager,
      customer.status
    FROM customer
    LIMIT 1
  `.trim();
}

export function buildManagerChildCustomersGaql(): string {
  return `
    SELECT
      customer_client.id,
      customer_client.descriptive_name,
      customer_client.currency_code,
      customer_client.time_zone,
      customer_client.level,
      customer_client.manager,
      customer_client.status
    FROM customer_client
    WHERE customer_client.status NOT IN ('CANCELED', 'CLOSED')
  `.trim();
}

export function buildCampaignMetadataGaql(apiVersion: string = 'v26'): string {
  const major = parseApiMajorVersion(apiVersion);
  const dateColumns =
    major >= 23
      ? 'campaign.start_date_time, campaign.end_date_time'
      : 'campaign.start_date, campaign.end_date';

  return `
    SELECT
      campaign.id,
      campaign.name,
      campaign.status,
      campaign.advertising_channel_type,
      campaign.advertising_channel_sub_type,
      campaign.bidding_strategy_type,
      ${dateColumns},
      campaign_budget.amount_micros,
      campaign_budget.total_amount_micros
    FROM campaign
    WHERE campaign.status != 'UNKNOWN'
  `.trim();
}

export function buildBillingSetupGaql(): string {
  return `
    SELECT
      billing_setup.id,
      billing_setup.status,
      billing_setup.payments_account,
      billing_setup.payments_account_info.payments_account_id,
      billing_setup.payments_account_info.payments_account_name,
      billing_setup.payments_account_info.payments_profile_id,
      billing_setup.payments_account_info.payments_profile_name,
      billing_setup.start_date_time,
      billing_setup.end_date_time
    FROM billing_setup
    WHERE billing_setup.status = 'APPROVED'
  `.trim();
}

export function buildAccountBudgetsGaql(): string {
  return `
    SELECT
      account_budget.id,
      account_budget.name,
      account_budget.status,
      account_budget.billing_setup,
      account_budget.approved_spending_limit_micros,
      account_budget.approved_spending_limit_type,
      account_budget.adjusted_spending_limit_micros,
      account_budget.adjusted_spending_limit_type,
      account_budget.total_adjustments_micros,
      account_budget.amount_served_micros,
      account_budget.approved_start_date_time,
      account_budget.approved_end_date_time
    FROM account_budget
    WHERE account_budget.status = 'APPROVED'
  `.trim();
}

export function buildAccountBudgetProposalsGaql(): string {
  return `
    SELECT
      account_budget_proposal.id,
      account_budget_proposal.account_budget,
      account_budget_proposal.billing_setup,
      account_budget_proposal.proposal_type,
      account_budget_proposal.status,
      account_budget_proposal.proposed_name,
      account_budget_proposal.proposed_spending_limit_micros,
      account_budget_proposal.proposed_spending_limit_type,
      account_budget_proposal.approved_spending_limit_micros,
      account_budget_proposal.approved_spending_limit_type,
      account_budget_proposal.creation_date_time,
      account_budget_proposal.approval_date_time,
      account_budget_proposal.approved_start_date_time,
      account_budget_proposal.approved_end_date_time
    FROM account_budget_proposal
    WHERE account_budget_proposal.status = 'APPROVED'
  `.trim();
}

export function buildDailyCampaignPerformanceGaql(
  startDate: string,
  endDate: string
): string {
  const safeStart = assertSafeIsoDate(startDate, 'startDate');
  const safeEnd = assertSafeIsoDate(endDate, 'endDate');

  return `
    SELECT
      campaign.id,
      campaign.name,
      campaign.status,
      campaign.advertising_channel_type,
      segments.date,
      metrics.impressions,
      metrics.clicks,
      metrics.ctr,
      metrics.cost_micros,
      metrics.conversions,
      metrics.conversions_value
    FROM campaign
    WHERE segments.date BETWEEN '${safeStart}' AND '${safeEnd}'
    ORDER BY segments.date ASC
  `.trim();
}

export function buildLeadFormSubmissionsGaql(
  startDateTime: string,
  endDateTime: string
): string {
  const safeStart = assertSafeDateTimeFloor(startDateTime);
  const safeEnd = assertSafeDateTimeFloor(endDateTime);

  return `
    SELECT
      lead_form_submission_data.id,
      lead_form_submission_data.resource_name,
      lead_form_submission_data.asset,
      lead_form_submission_data.campaign,
      lead_form_submission_data.gclid,
      lead_form_submission_data.submission_date_time,
      lead_form_submission_data.lead_form_submission_fields,
      lead_form_submission_data.custom_lead_form_submission_fields
    FROM lead_form_submission_data
    WHERE lead_form_submission_data.submission_date_time >= '${safeStart}'
      AND lead_form_submission_data.submission_date_time <= '${safeEnd}'
    ORDER BY lead_form_submission_data.submission_date_time DESC
  `.trim();
}

/**
 * Retrieves inbound phone call leads tracked by Google Ads Call Extensions & Call-Only Ads (`call_view`).
 */
export function buildCallViewLeadsGaql(
  startDateTime: string,
  endDateTime: string
): string {
  const safeStart = assertSafeDateTimeFloor(startDateTime);
  const safeEnd = assertSafeDateTimeFloor(endDateTime);

  return `
    SELECT
      call_view.resource_name,
      call_view.start_call_date_time,
      call_view.end_call_date_time,
      call_view.call_duration_seconds,
      call_view.call_status,
      call_view.caller_country_code,
      call_view.caller_area_code,
      call_view.type,
      call_view.call_tracking_display_location,
      campaign.id,
      campaign.name
    FROM call_view
    WHERE call_view.start_call_date_time >= '${safeStart}'
      AND call_view.start_call_date_time <= '${safeEnd}'
    ORDER BY call_view.start_call_date_time DESC
  `.trim();
}
