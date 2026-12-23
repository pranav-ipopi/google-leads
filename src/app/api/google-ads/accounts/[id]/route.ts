import { NextRequest, NextResponse } from 'next/server';
import type { RowDataPacket } from 'mysql2/promise';
import { queryOne, queryRows } from '@/lib/db';
import { formatCustomerId } from '@/lib/format';
import { canAccessDealer, requireAuth } from '@/lib/security/auth';
import {
  ApiError,
  handleApiError,
  parsePositiveInt,
} from '@/lib/security/validation';
import type { ConnectionStatus, GoogleAdsAccountPublic } from '@/types/ads';

/**
 * GET /api/google-ads/accounts/[id]
 * Retrieves account metadata, connection health, campaign summary, and recent sync history.
 * Never exposes OAuth refresh tokens or secrets.
 */
export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireAuth();
    const { id } = await context.params;
    const accountId = parsePositiveInt(id, 'accountId');

    const row = await queryOne<RowDataPacket>(
      `SELECT
         ga.id,
         ga.dealer_id,
         d.dealer_name,
         ga.customer_id,
         ga.manager_customer_id,
         ga.is_manager_account,
         ga.account_name,
         ga.currency_code,
         ga.timezone,
         ga.oauth_email,
         (ga.webhook_secret_encrypted IS NOT NULL) AS has_webhook_secret,
         ga.connection_status,
         ga.last_error_message,
         ga.last_synced_at,
         ga.created_at,
         ga.updated_at,
         (SELECT COUNT(*) FROM google_ads_campaigns c WHERE c.account_id = ga.id) AS campaign_count,
         (SELECT COUNT(*) FROM google_ads_leads l WHERE l.account_id = ga.id AND l.lead_source = 'google_lead_form') AS lead_count
       FROM google_ads_accounts ga
       INNER JOIN dealers d ON d.id = ga.dealer_id
       WHERE ga.id = ?
       LIMIT 1`,
      [accountId]
    );

    if (!row) {
      throw new ApiError(
        404,
        'ACCOUNT_NOT_FOUND',
        'Google Ads account was not found.'
      );
    }

    if (!canAccessDealer(user, Number(row.dealer_id))) {
      throw new ApiError(
        403,
        'FORBIDDEN_DEALER',
        'You do not have permission to view this dealership account.'
      );
    }

    const syncLogs = await queryRows<RowDataPacket>(
      `SELECT id, sync_type, sync_status, records_processed, error_message, started_at, completed_at
       FROM google_ads_sync_logs
       WHERE account_id = ?
       ORDER BY started_at DESC
       LIMIT 15`,
      [accountId]
    );

    const account: GoogleAdsAccountPublic & {
      campaignCount: number;
      leadCount: number;
    } = {
      id: Number(row.id),
      dealerId: Number(row.dealer_id),
      dealerName: String(row.dealer_name),
      customerId: String(row.customer_id),
      formattedCustomerId: formatCustomerId(String(row.customer_id)),
      managerCustomerId: row.manager_customer_id
        ? String(row.manager_customer_id)
        : null,
      isManagerAccount: Boolean(row.is_manager_account),
      accountName: String(row.account_name),
      currencyCode: String(row.currency_code || 'USD'),
      timezone: String(row.timezone || 'UTC'),
      oauthEmail: row.oauth_email ? String(row.oauth_email) : null,
      hasWebhookSecret: Boolean(row.has_webhook_secret),
      connectionStatus: row.connection_status as ConnectionStatus,
      lastErrorMessage: row.last_error_message
        ? String(row.last_error_message)
        : null,
      lastSyncedAt: row.last_synced_at ? String(row.last_synced_at) : null,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
      campaignCount: Number(row.campaign_count || 0),
      leadCount: Number(row.lead_count || 0),
    };

    return NextResponse.json({
      success: true,
      account,
      recentSyncLogs: syncLogs.map((l) => ({
        id: Number(l.id),
        syncType: String(l.sync_type),
        syncStatus: String(l.sync_status),
        recordsProcessed: Number(l.records_processed || 0),
        errorMessage: l.error_message ? String(l.error_message) : null,
        startedAt: String(l.started_at),
        completedAt: l.completed_at ? String(l.completed_at) : null,
      })),
    });
  } catch (error) {
    return handleApiError(error);
  }
}
