import fs from 'node:fs';
import path from 'node:path';
import type { RowDataPacket } from 'mysql2/promise';
import {
  executeStatement,
  queryOne,
  withTransaction,
} from '@/lib/db';
import { toMySqlDateTime } from '@/lib/dates';
import { normalizeCustomerId } from '@/lib/format';
import { sha256Hex } from '@/lib/security/encryption';

export interface ImportedAccountPayload {
  dealerId?: number;
  dealerName?: string;
  dealerCode?: string;
  customerId: string;
  managerCustomerId?: string | null;
  accountName: string;
  currencyCode?: string;
  timezone?: string;
  oauthEmail?: string | null;
  campaigns?: Array<{
    campaignId: string;
    campaignName: string;
    campaignType: string;
    advertisingChannel?: string | null;
    campaignStatus: string;
    biddingStrategy?: string | null;
    dailyBudget?: number;
    startDate?: string | null;
    endDate?: string | null;
  }>;
  dailyReports?: Array<{
    campaignId: string;
    reportDate: string;
    impressions: number;
    clicks: number;
    spend: number;
    conversions: number;
    conversionValue?: number;
  }>;
  leads?: Array<{
    externalLeadId?: string | null;
    campaignId?: string | null;
    campaignName?: string | null;
    leadFormId?: string | null;
    leadFormName?: string | null;
    customerName?: string | null;
    phone?: string | null;
    email?: string | null;
    vehicle?: string | null;
    gclid?: string | null;
    campaignSource?: string | null;
    leadSource?: 'google_lead_form' | 'website_form';
    leadStatus?:
      | 'Scheduled'
      | 'Not Scheduled'
      | 'No Status'
      | 'New'
      | 'Contacted'
      | 'Qualified'
      | 'Converted'
      | 'Lost';
    submittedAt: string;
    notes?: string | null;
    customFields?: Record<string, string> | null;
  }>;
}

export interface ImportedAccountResultSummary {
  accountId: number;
  customerId: string;
  accountName: string;
  campaignsSynced: number;
  dailyReportsSynced: number;
  leadsSynced: number;
  warnings: string[];
}

export async function importGoogleAdsSnapshotAccounts(
  accounts: ImportedAccountPayload[],
  options?: { logSync?: boolean }
) {
  let totalAccounts = 0;
  let totalCampaigns = 0;
  let totalDailyRows = 0;
  let totalLeads = 0;
  const accountResults: ImportedAccountResultSummary[] = [];

  for (const acct of accounts) {
    const cleanCid = normalizeCustomerId(acct.customerId);
    if (!cleanCid) continue;

    // 1. Check if this customer_id already exists in google_ads_accounts so we never create duplicate accounts
    const existingAcct = await queryOne<RowDataPacket>(
      `SELECT id, dealer_id FROM google_ads_accounts WHERE customer_id = ? AND is_manager_account = 0 LIMIT 1`,
      [cleanCid]
    );

    let dealerId = acct.dealerId
      ? Number(acct.dealerId)
      : existingAcct
        ? Number(existingAcct.dealer_id)
        : 0;

    if (!dealerId) {
      const code = (acct.dealerCode || `DLR-${cleanCid}`)
        .toUpperCase()
        .replace(/[^A-Z0-9_-]/g, '-')
        .slice(0, 64);
      const existingDealer = await queryOne<RowDataPacket>(
        `SELECT id FROM dealers WHERE dealer_code = ? LIMIT 1`,
        [code]
      );
      if (existingDealer) {
        dealerId = Number(existingDealer.id);
      } else {
        const ins = await executeStatement(
          `INSERT INTO dealers (dealer_code, dealer_name, timezone, currency_code, is_active)
           VALUES (?, ?, ?, ?, 1)`,
          [
            code,
            (acct.dealerName || acct.accountName).slice(0, 191),
            acct.timezone || 'America/Chicago',
            (acct.currencyCode || 'USD').toUpperCase(),
          ]
        );
        dealerId = Number(ins.insertId);
      }
    }

    const cleanMcc = acct.managerCustomerId
      ? normalizeCustomerId(acct.managerCustomerId)
      : null;

    const shouldMarkSyncedNow = options?.logSync !== false;

    if (existingAcct) {
      await executeStatement(
        `UPDATE google_ads_accounts
         SET manager_customer_id = COALESCE(?, manager_customer_id),
             account_name = ?,
             currency_code = ?,
             timezone = ?,
             oauth_email = COALESCE(?, oauth_email),
             connection_status = 'connected',
             last_error_message = NULL,
             last_synced_at = ${shouldMarkSyncedNow ? 'UTC_TIMESTAMP()' : 'last_synced_at'}
         WHERE id = ?`,
        [
          cleanMcc,
          acct.accountName.slice(0, 255),
          (acct.currencyCode || 'USD').toUpperCase(),
          acct.timezone || 'America/Chicago',
          acct.oauthEmail || null,
          Number(existingAcct.id),
        ]
      );
    } else {
      await executeStatement(
        `INSERT INTO google_ads_accounts
          (dealer_id, customer_id, manager_customer_id, is_manager_account, account_name,
           currency_code, timezone, oauth_email, connection_status, last_synced_at)
         VALUES (?, ?, ?, 0, ?, ?, ?, ?, 'connected', ${shouldMarkSyncedNow ? 'UTC_TIMESTAMP()' : 'NULL'})
         ON DUPLICATE KEY UPDATE
           manager_customer_id = VALUES(manager_customer_id),
           account_name = VALUES(account_name),
           currency_code = VALUES(currency_code),
           timezone = VALUES(timezone),
           oauth_email = COALESCE(VALUES(oauth_email), oauth_email),
           connection_status = 'connected',
           last_error_message = NULL,
           last_synced_at = ${shouldMarkSyncedNow ? 'UTC_TIMESTAMP()' : 'last_synced_at'}`,
        [
          dealerId,
          cleanCid,
          cleanMcc,
          acct.accountName.slice(0, 255),
          (acct.currencyCode || 'USD').toUpperCase(),
          acct.timezone || 'America/Chicago',
          acct.oauthEmail || null,
        ]
      );
    }

    const dbAcct =
      existingAcct ||
      (await queryOne<RowDataPacket>(
        `SELECT id FROM google_ads_accounts WHERE dealer_id = ? AND customer_id = ? LIMIT 1`,
        [dealerId, cleanCid]
      ));
    if (!dbAcct) continue;
    const accountId = Number(dbAcct.id);
    totalAccounts++;

    let acctCampaigns = 0;
    let acctDaily = 0;
    let acctLeads = 0;

    await withTransaction(async (conn) => {
      const campaignsList = acct.campaigns || [];
      const campChunkSize = 100;
      for (let i = 0; i < campaignsList.length; i += campChunkSize) {
        const chunk = campaignsList.slice(i, i + campChunkSize);
        const placeholders: string[] = [];
        const values: unknown[] = [];
        for (const c of chunk) {
          placeholders.push('(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
          values.push(
            accountId,
            String(c.campaignId),
            c.campaignName.slice(0, 255),
            (c.campaignType || 'SEARCH').toUpperCase(),
            c.advertisingChannel || c.campaignType || 'SEARCH',
            (c.campaignStatus || 'ENABLED').toUpperCase(),
            c.biddingStrategy || null,
            Number(c.dailyBudget || 0),
            c.startDate || null,
            c.endDate || null
          );
          totalCampaigns++;
          acctCampaigns++;
        }
        await executeStatement(
          `INSERT INTO google_ads_campaigns
            (account_id, campaign_id, campaign_name, campaign_type, advertising_channel,
             campaign_status, bidding_strategy, daily_budget, start_date, end_date)
           VALUES ${placeholders.join(', ')}
           ON DUPLICATE KEY UPDATE
             campaign_name = VALUES(campaign_name),
             campaign_type = VALUES(campaign_type),
             advertising_channel = VALUES(advertising_channel),
             campaign_status = VALUES(campaign_status),
             bidding_strategy = VALUES(bidding_strategy),
             daily_budget = VALUES(daily_budget),
             start_date = VALUES(start_date),
             end_date = VALUES(end_date)`,
          values,
          conn
        );
      }

      const dailyList = acct.dailyReports || [];
      const dailyChunkSize = 150;
      for (let i = 0; i < dailyList.length; i += dailyChunkSize) {
        const chunk = dailyList.slice(i, i + dailyChunkSize);
        const placeholders: string[] = [];
        const values: unknown[] = [];
        for (const dr of chunk) {
          const impressions = Math.max(
            0,
            Math.round(Number(dr.impressions || 0))
          );
          const clicks = Math.max(0, Math.round(Number(dr.clicks || 0)));
          const spend = Number(Math.max(0, Number(dr.spend || 0)).toFixed(4));
          const ctr =
            impressions > 0
              ? Number(((clicks / impressions) * 100).toFixed(6))
              : 0;
          const averageCpc =
            clicks > 0 ? Number((spend / clicks).toFixed(4)) : 0;
          const conversions = Number(
            Math.max(0, Number(dr.conversions || 0)).toFixed(4)
          );
          const conversionValue = Number(
            Math.max(0, Number(dr.conversionValue || 0)).toFixed(4)
          );
          placeholders.push('(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
          values.push(
            accountId,
            String(dr.campaignId),
            dr.reportDate,
            impressions,
            clicks,
            ctr,
            averageCpc,
            spend,
            conversions,
            conversionValue
          );
          totalDailyRows++;
          acctDaily++;
        }
        await executeStatement(
          `INSERT INTO google_ads_daily_reports
            (account_id, campaign_id, report_date, impressions, clicks, ctr, average_cpc, spend, conversions, conversion_value)
           VALUES ${placeholders.join(', ')}
           ON DUPLICATE KEY UPDATE
             impressions = VALUES(impressions),
             clicks = VALUES(clicks),
             ctr = VALUES(ctr),
             average_cpc = VALUES(average_cpc),
             spend = VALUES(spend),
             conversions = VALUES(conversions),
             conversion_value = VALUES(conversion_value)`,
          values,
          conn
        );
      }

      const leadsList = acct.leads || [];
      const leadsChunkSize = 100;
      for (let i = 0; i < leadsList.length; i += leadsChunkSize) {
        const chunk = leadsList.slice(i, i + leadsChunkSize);
        const placeholders: string[] = [];
        const values: unknown[] = [];
        for (const l of chunk) {
          const submittedAt = toMySqlDateTime(l.submittedAt);
          const extId = l.externalLeadId
            ? String(l.externalLeadId).slice(0, 191)
            : null;
          const fingerprint = sha256Hex(
            extId
              ? `google_ads:${cleanCid}:${extId}`
              : `lead:${dealerId}:${l.phone || l.email || l.customerName || ''}:${submittedAt}`
          );
          placeholders.push(
            '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, ?, ?, ?, ?, ?)'
          );
          values.push(
            accountId,
            dealerId,
            l.campaignId ? String(l.campaignId) : null,
            l.campaignName ? l.campaignName.slice(0, 255) : null,
            extId,
            l.leadFormId || null,
            l.leadFormName || null,
            l.customerName ? l.customerName.slice(0, 191) : null,
            l.phone ? l.phone.slice(0, 64) : null,
            l.email ? l.email.slice(0, 191) : null,
            l.vehicle ? l.vehicle.slice(0, 191) : null,
            l.gclid || null,
            l.campaignSource || 'Google Ads',
            l.leadSource || 'google_lead_form',
            l.leadStatus === 'Scheduled' ||
            l.leadStatus === 'Converted'
              ? 'Scheduled'
              : l.leadStatus === 'Not Scheduled'
                ? 'Not Scheduled'
                : 'No Status',
            submittedAt,
            fingerprint,
            l.customFields ? JSON.stringify(l.customFields) : null,
            l.notes || null,
            submittedAt
          );
          totalLeads++;
          acctLeads++;
        }
        await executeStatement(
          `INSERT INTO google_ads_leads
            (account_id, dealer_id, campaign_id, campaign_name, external_lead_id, lead_form_id, lead_form_name,
             customer_name, phone, email, vehicle, gclid, campaign_source, lead_source, lead_status,
             consent_granted, ad_tracking_consent, consent_timestamp, dedupe_fingerprint, raw_custom_fields, notes, submitted_at)
           VALUES ${placeholders.join(', ')}
           ON DUPLICATE KEY UPDATE
             campaign_name = COALESCE(VALUES(campaign_name), campaign_name),
             customer_name = COALESCE(VALUES(customer_name), customer_name),
             phone = COALESCE(VALUES(phone), phone),
             email = COALESCE(VALUES(email), email),
             vehicle = COALESCE(VALUES(vehicle), vehicle),
             submitted_at = VALUES(submitted_at),
             notes = COALESCE(notes, VALUES(notes))`,
          values,
          conn
        );
      }
    });

    if (options?.logSync !== false) {
      await executeStatement(
        `INSERT INTO google_ads_sync_logs
          (account_id, sync_type, sync_status, records_processed, started_at, completed_at)
         VALUES (?, 'incremental', 'completed', ?, UTC_TIMESTAMP(), UTC_TIMESTAMP())`,
        [accountId, acctCampaigns + acctDaily + acctLeads]
      );
    }

    accountResults.push({
      accountId,
      customerId: cleanCid,
      accountName: acct.accountName,
      campaignsSynced: acctCampaigns,
      dailyReportsSynced: acctDaily,
      leadsSynced: acctLeads,
      warnings: [],
    });
  }

  return {
    totalAccounts,
    totalCampaigns,
    totalDailyRows,
    totalLeads,
    accountResults,
  };
}

/**
 * Reads `database/snapshots/live_google_ads_snapshot.json` if present and syncs
 * matching accounts into MySQL without requiring interactive OAuth prompts.
 */
export async function syncFromLocalSnapshotIfAvailable(filter?: {
  customerId?: string;
  logSync?: boolean;
}): Promise<ImportedAccountResultSummary[]> {
  const snapshotPath = path.join(
    process.cwd(),
    'database',
    'snapshots',
    'live_google_ads_snapshot.json'
  );
  if (!fs.existsSync(snapshotPath)) return [];

  try {
    const raw = fs.readFileSync(snapshotPath, 'utf8');
    const parsed = JSON.parse(raw) as { accounts?: ImportedAccountPayload[] };
    if (!Array.isArray(parsed.accounts) || parsed.accounts.length === 0) {
      return [];
    }

    const filtered = filter?.customerId
      ? parsed.accounts.filter(
          (a) =>
            normalizeCustomerId(a.customerId) ===
            normalizeCustomerId(filter.customerId)
        )
      : parsed.accounts;

    if (filtered.length === 0) return [];
    const res = await importGoogleAdsSnapshotAccounts(filtered, {
      logSync: filter?.logSync,
    });
    return res.accountResults;
  } catch {
    return [];
  }
}
