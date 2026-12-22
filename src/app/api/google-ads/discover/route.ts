import { NextRequest, NextResponse } from 'next/server';
import { discoverAndProvisionMccAccounts } from '@/lib/google-ads/discovery';
import {
  syncGoogleAdsAccount,
  type SyncAccountResult,
} from '@/lib/google-ads/sync';
import { requireCronOrAdmin } from '@/lib/security/auth';
import {
  handleApiError,
  redactSensitiveText,
} from '@/lib/security/validation';

export const maxDuration = 60;

/**
 * POST /api/google-ads/discover
 * Forces an immediate live scan of all accessible Google Ads accounts & MCC child
 * sub-accounts (using stored MCC OAuth refresh tokens and/or the configured Service Account),
 * provisions dedicated isolated dealerships + portal logins for any new accounts,
 * and triggers an initial 30-day campaign/spend/lead sync for newly found accounts.
 */
export async function POST(request: NextRequest) {
  try {
    const authContext = await requireCronOrAdmin(request);

    let body: { reconnectDisconnected?: boolean; syncNew?: boolean } = {};
    try {
      body = await request.json();
    } catch {
      // Optional JSON body
    }

    const discovery = await discoverAndProvisionMccAccounts({
      force: true,
      reconnectDisconnected: Boolean(body.reconnectDisconnected),
    });

    const syncResults: SyncAccountResult[] = [];
    const syncFailures: Array<{ accountId: number; accountName: string; error: string }> = [];

    if (body.syncNew !== false && discovery.newlyProvisioned.length > 0) {
      for (const acct of discovery.newlyProvisioned) {
        try {
          const res = await syncGoogleAdsAccount({
            accountId: acct.accountId,
            syncType: 'incremental',
          });
          syncResults.push(res);
        } catch (err) {
          syncFailures.push({
            accountId: acct.accountId,
            accountName: acct.accountName,
            error:
              err instanceof Error
                ? redactSensitiveText(err.message)
                : 'Initial sync deferred',
          });
        }
      }
    }

    let message: string;
    if (discovery.newlyProvisioned.length > 0) {
      const names = discovery.newlyProvisioned
        .map((a) => `${a.accountName} (${a.formattedCustomerId})`)
        .join(', ');
      message = `Discovered and linked ${discovery.newlyProvisioned.length} new Google Ads account(s): ${names}.`;
    } else if (discovery.healedGroupedCount > 0) {
      message = `Separated ${discovery.healedGroupedCount} grouped Google Ads account(s) into dedicated dealership workspaces.`;
    } else if (
      discovery.totalDiscoveredClientAccounts === 0 &&
      discovery.credentialWarnings.length > 0
    ) {
      message = `Unable to scan MCC child accounts: ${discovery.credentialWarnings[0]}`;
    } else {
      message = `Scanned Google Ads MCC (${discovery.totalDiscoveredClientAccounts} active client account(s) verified) — all accounts are already linked.`;
    }

    return NextResponse.json({
      success:
        discovery.newlyProvisioned.length > 0 ||
        discovery.healedGroupedCount > 0 ||
        discovery.totalDiscoveredClientAccounts > 0 ||
        discovery.credentialWarnings.length === 0,
      triggeredBy: authContext.actor,
      newlyProvisioned: discovery.newlyProvisioned,
      healedGroupedCount: discovery.healedGroupedCount,
      totalDiscoveredClientAccounts: discovery.totalDiscoveredClientAccounts,
      credentialWarnings: discovery.credentialWarnings,
      syncResults,
      syncFailures,
      message,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
