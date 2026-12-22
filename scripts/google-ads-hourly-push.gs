/**
 * ============================================================================
 * GOOGLE ADS MANAGER (MCC) HOURLY CLOUD PUSH SCRIPT (OPTION 2)
 * Zero Email Login • Zero OAuth Refresh Token • Zero Google Cloud Keys Needed
 * ============================================================================
 * How to install once inside Google Ads MCC (Ipopi Dental: 217-464-8007):
 *   1. Open Google Ads MCC (217-464-8007) -> Tools -> Bulk actions -> Scripts
 *   2. Click "+ New script", name it "AdPulse Hourly Live Push", and paste this code
 *   3. Click "Authorize" once inside Google Ads, then click "Run" to test immediately
 *   4. On the Scripts list table, change Frequency to "Hourly"
 *
 * Every hour on Google's cloud servers, this script queries all 6 active child
 * clinic accounts for campaigns, daily spend/conversions, and phone call leads
 * (`call_view`) and pushes them directly to `https://google-leads-rxsi.vercel.app`.
 */

var WEBHOOK_URL = 'https://google-leads-rxsi.vercel.app/api/google-ads/sync/import';
var CRON_SECRET = '6a2f8d4c1e9b3075f2a8c6d1e4b90372c5f8a1d4e7b03692a5d8f1c4e7b209d6';
var MANAGER_CUSTOMER_ID = '2174648007';

function main() {
  var accountsPayload = [];
  var accountIterator = AdsManagerApp.accounts().get();

  while (accountIterator.hasNext()) {
    var account = accountIterator.next();
    AdsManagerApp.select(account);

    var rawCid = account.getCustomerId().replace(/-/g, '');
    var accountName = account.getName() || ('Account ' + rawCid);
    var currencyCode = account.getCurrencyCode() || 'USD';
    var timeZone = account.getTimeZone() || 'America/Chicago';

    var nowMs = new Date().getTime();
    var startDateObj = new Date(nowMs - 7 * 24 * 60 * 60 * 1000);
    var endDateObj = new Date(nowMs + 24 * 60 * 60 * 1000);
    var startStr = Utilities.formatDate(startDateObj, timeZone, 'yyyy-MM-dd');
    var todayStr = Utilities.formatDate(new Date(nowMs), timeZone, 'yyyy-MM-dd');
    var endStr = Utilities.formatDate(endDateObj, timeZone, 'yyyy-MM-dd');

    var campaigns = fetchCampaigns();
    var dailyReports = fetchDailyReports(startStr, todayStr);
    var callStartStr = startStr < '2026-12-09' ? '2026-12-09' : startStr;
    var leads = fetchCallLeads(rawCid, callStartStr, endStr);

    Logger.log(
      accountName + ' (' + rawCid + '): ' +
      campaigns.length + ' campaigns, ' +
      dailyReports.length + ' daily rows, ' +
      leads.length + ' call leads'
    );

    accountsPayload.push({
      customerId: rawCid,
      managerCustomerId: MANAGER_CUSTOMER_ID,
      dealerCode: 'DLR-' + rawCid,
      dealerName: accountName,
      accountName: accountName,
      currencyCode: currencyCode,
      timezone: timeZone,
      campaigns: campaigns,
      dailyReports: dailyReports,
      leads: leads
    });
  }

  if (accountsPayload.length === 0) {
    Logger.log('No child accounts found under MCC.');
    return;
  }

  var response = UrlFetchApp.fetch(WEBHOOK_URL, {
    method: 'post',
    contentType: 'application/json',
    headers: {
      Authorization: 'Bearer ' + CRON_SECRET
    },
    payload: JSON.stringify({ accounts: accountsPayload }),
    muteHttpExceptions: true
  });

  Logger.log('Webhook HTTP ' + response.getResponseCode() + ': ' + response.getContentText());
}

function fetchCampaigns() {
  var list = [];
  var query =
    'SELECT campaign.id, campaign.name, campaign.status, ' +
    'campaign.advertising_channel_type, campaign.bidding_strategy_type, ' +
    'campaign_budget.amount_micros ' +
    "FROM campaign WHERE campaign.status != 'REMOVED'";

  var rows = AdsApp.search(query);
  while (rows.hasNext()) {
    var r = rows.next();
    var budgetMicros = r.campaignBudget && r.campaignBudget.amountMicros
      ? Number(r.campaignBudget.amountMicros)
      : 0;
    list.push({
      campaignId: String(r.campaign.id),
      campaignName: String(r.campaign.name),
      campaignType: String(r.campaign.advertisingChannelType || 'SEARCH'),
      advertisingChannel: String(r.campaign.advertisingChannelType || 'SEARCH'),
      campaignStatus: String(r.campaign.status || 'ENABLED'),
      biddingStrategy: String(r.campaign.biddingStrategyType || ''),
      dailyBudget: Number((budgetMicros / 1000000).toFixed(2))
    });
  }
  return list;
}

function fetchDailyReports(startStr, todayStr) {
  var list = [];
  var query =
    'SELECT campaign.id, segments.date, metrics.impressions, metrics.clicks, ' +
    'metrics.cost_micros, metrics.conversions, metrics.conversions_value ' +
    "FROM campaign WHERE segments.date BETWEEN '" + startStr + "' AND '" + todayStr + "'";

  var rows = AdsApp.search(query);
  while (rows.hasNext()) {
    var r = rows.next();
    var costMicros = r.metrics && r.metrics.costMicros ? Number(r.metrics.costMicros) : 0;
    list.push({
      campaignId: String(r.campaign.id),
      reportDate: String(r.segments.date),
      impressions: Number(r.metrics.impressions || 0),
      clicks: Number(r.metrics.clicks || 0),
      spend: Number((costMicros / 1000000).toFixed(4)),
      conversions: Number(r.metrics.conversions || 0),
      conversionValue: Number(r.metrics.conversionsValue || 0)
    });
  }
  return list;
}

function fetchCallLeads(cleanCid, callStartStr, endStr) {
  var list = [];
  var query =
    'SELECT call_view.resource_name, call_view.start_call_date_time, ' +
    'call_view.call_duration_seconds, call_view.call_status, ' +
    'call_view.caller_country_code, call_view.caller_area_code, ' +
    'call_view.type, campaign.id, campaign.name ' +
    "FROM call_view WHERE call_view.start_call_date_time >= '" + callStartStr + " 00:00:00' " +
    "AND call_view.start_call_date_time <= '" + endStr + " 23:59:59'";

  try {
    var rows = AdsApp.search(query);
    while (rows.hasNext()) {
      var r = rows.next();
      var cv = r.callView;
      if (!cv) continue;
      var rawId = cv.resourceName
        ? String(cv.resourceName).split('/').pop()
        : String(cv.startCallDateTime);
      var dur = Math.max(0, Math.round(Number(cv.callDurationSeconds || 0)));
      var status = String(cv.callStatus || 'RECEIVED').toUpperCase();
      var area = cv.callerAreaCode ? String(cv.callerAreaCode).trim() : '';
      var country = cv.callerCountryCode
        ? String(cv.callerCountryCode).replace(/^\+/, '')
        : '1';
      var phoneLabel = status === 'MISSED' && !area
        ? 'Missed Call'
        : area
          ? ('+' + country + ' (' + area + ') Call Lead')
          : 'Caller ID Restricted';
      var customerLabel = status === 'MISSED'
        ? ('Missed Caller' + (area ? (' (+' + country + ' ' + area + ')') : ''))
        : area
          ? ('Inbound Caller (+' + country + ' ' + area + ' Area)')
          : 'Inbound Caller (Restricted ID)';
      var leadStatus = dur >= 180 ? 'Qualified' : 'New';
      var callType = cv.type
        ? String(cv.type).replace(/_/g, ' ').toLowerCase()
        : 'call extension';

      list.push({
        externalLeadId: 'callview-' + cleanCid + '-' + rawId,
        campaignId: r.campaign && r.campaign.id ? String(r.campaign.id) : null,
        campaignName: r.campaign && r.campaign.name ? String(r.campaign.name) : null,
        leadFormName: 'Google Ads Call Extension',
        customerName: customerLabel,
        phone: phoneLabel,
        vehicle: status === 'MISSED'
          ? 'Missed Google Ads Call (0s)'
          : ('Inbound Phone Lead (' + dur + 's Call)'),
        campaignSource: 'Google Ads · ' + callType,
        leadSource: 'google_lead_form',
        leadStatus: leadStatus,
        submittedAt: String(cv.startCallDateTime),
        notes: status + ' (' + dur + 's)' + (area ? (' · Area code ' + area) : '')
      });
    }
  } catch (e) {
    Logger.log('call_view query error for ' + cleanCid + ': ' + e.message);
  }
  return list;
}
