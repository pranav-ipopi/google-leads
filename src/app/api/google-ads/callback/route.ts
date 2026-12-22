import { NextRequest, NextResponse } from 'next/server';
import type { RowDataPacket } from 'mysql2/promise';
import { executeStatement, queryOne, queryRows } from '@/lib/db';
import { normalizeCustomerId } from '@/lib/format';
import {
  discoverAllGoogleAdsAccounts,
  fetchCustomerProfile,
} from '@/lib/google-ads/client';
import {
  discoverAndProvisionMccAccounts,
  ensureDedicatedDealershipTenant,
} from '@/lib/google-ads/discovery';
import {
  evictCachedAccessToken,
  exchangeAuthorizationCodeForTokens,
} from '@/lib/google-ads/oauth';
import { syncAllConnectedAccounts } from '@/lib/google-ads/sync';
import {
  OAUTH_CSRF_COOKIE_NAME,
  requireAuth,
} from '@/lib/security/auth';
import {
  encryptSecret,
  generateRandomToken,
  sha256Hex,
  timingSafeCompare,
} from '@/lib/security/encryption';
import { redactSensitiveText } from '@/lib/security/validation';

interface OAuthStateRow extends RowDataPacket {
  id: number;
  code_verifier_encrypted: string;
  user_id: number;
  dealer_id: number;
  reconnect_account_id: number | null;
  manager_customer_id: string | null;
  target_customer_id: string | null;
}

/**
 * GET /api/google-ads/callback
 * Validates OAuth 2.0 CSRF state & PKCE verifier, exchanges authorization code,
 * encrypts refresh_token at rest, discovers Google Ads Customer IDs (including MCC),
 * and either auto-connects the target account or creates an MCC selection session.
 */
export async function GET(request: NextRequest) {
  const appBase = (
    process.env.NEXT_PUBLIC_APP_URL || request.nextUrl.origin
  ).replace(/\/+$/, '');
  const redirectTarget = new URL(`${appBase}/dashboard/accounts`);

  const clearCsrfAndRedirect = () => {
    const res = NextResponse.redirect(redirectTarget.toString());
    res.cookies.delete(OAUTH_CSRF_COOKIE_NAME);
    return res;
  };

  try {
    const user = await requireAuth({ roles: ['super_admin', 'dealer_admin'] });
    const searchParams = request.nextUrl.searchParams;

    const oauthError = searchParams.get('error');
    if (oauthError) {
      redirectTarget.searchParams.set(
        'oauth_error',
        `Google authorization cancelled or denied (${oauthError}).`
      );
      return clearCsrfAndRedirect();
    }

    const code = searchParams.get('code') || '';
    const returnedState = searchParams.get('state') || '';
    const cookieState =
      request.cookies.get(OAUTH_CSRF_COOKIE_NAME)?.value || '';

    if (
      !code ||
      !returnedState ||
      !cookieState ||
      !timingSafeCompare(returnedState, cookieState)
    ) {
      redirectTarget.searchParams.set(
        'oauth_error',
        'OAuth CSRF state validation failed. Please initiate the connection again.'
      );
      return clearCsrfAndRedirect();
    }

    const stateHash = sha256Hex(returnedState);
    const stateRecord = await queryOne<OAuthStateRow>(
      `SELECT *
       FROM oauth_states
       WHERE state_hash = ?
         AND user_id = ?
         AND consumed_at IS NULL
         AND expires_at > UTC_TIMESTAMP()
       LIMIT 1`,
      [stateHash, user.id]
    );

    if (!stateRecord) {
      redirectTarget.searchParams.set(
        'oauth_error',
        'OAuth state expired or already consumed. Please start again.'
      );
      return clearCsrfAndRedirect();
    }

    // Consume state immediately to prevent replay attacks
    await executeStatement(
      `UPDATE oauth_states SET consumed_at = UTC_TIMESTAMP() WHERE id = ?`,
      [stateRecord.id]
    );

    const { refreshToken, accessToken, oauthEmail } =
      await exchangeAuthorizationCodeForTokens({
        code,
        codeVerifierEncrypted: stateRecord.code_verifier_encrypted,
      });

    const encryptedRefresh = encryptSecret(refreshToken);

    // Case 1: Reconnecting an existing Google Ads account
    if (stateRecord.reconnect_account_id) {
      const existing = await queryOne<RowDataPacket>(
        `SELECT id, customer_id, manager_customer_id
         FROM google_ads_accounts
         WHERE id = ? AND dealer_id = ?
         LIMIT 1`,
        [stateRecord.reconnect_account_id, stateRecord.dealer_id]
      );

      if (!existing) {
        redirectTarget.searchParams.set(
          'oauth_error',
          'Target Google Ads account for reconnection was not found.'
        );
        return clearCsrfAndRedirect();
      }

      const effectiveMcc =
        stateRecord.manager_customer_id || existing.manager_customer_id;
      const profile = await fetchCustomerProfile({
        customerId: String(existing.customer_id),
        managerCustomerId: effectiveMcc,
        accessToken,
      });

      await executeStatement(
        `UPDATE google_ads_accounts
         SET account_name = ?,
             currency_code = ?,
             timezone = ?,
             manager_customer_id = ?,
             is_manager_account = ?,
             refresh_token_encrypted = ?,
             oauth_email = ?,
             connection_status = 'connected',
             last_error_message = NULL
         WHERE id = ?`,
        [
          profile.accountName,
          profile.currencyCode,
          profile.timezone,
          effectiveMcc ?? null,
          profile.isManager ? 1 : 0,
          encryptedRefresh,
          oauthEmail,
          Number(existing.id),
        ]
      );

      evictCachedAccessToken(Number(existing.id));

      // If Super Admin reconnected an MCC-managed account, propagate the fresh token to all sibling MCC accounts
      if (user.role === 'super_admin' && effectiveMcc) {
        const siblings = await queryRows<RowDataPacket>(
          `SELECT id FROM google_ads_accounts WHERE manager_customer_id = ? AND id <> ?`,
          [effectiveMcc, Number(existing.id)]
        );
        await executeStatement(
          `UPDATE google_ads_accounts
           SET refresh_token_encrypted = ?,
               oauth_email = ?,
               connection_status = 'connected',
               last_error_message = NULL
           WHERE manager_customer_id = ? AND id <> ?`,
          [encryptedRefresh, oauthEmail, effectiveMcc, Number(existing.id)]
        );
        for (const s of siblings) {
          evictCachedAccessToken(Number(s.id));
        }
      }

      if (user.role === 'super_admin') {
        await discoverAndProvisionMccAccounts({ force: true }).catch(() => null);
      }

      void syncAllConnectedAccounts({
        syncType: 'incremental',
        requireOAuthToken: true,
      }).catch(() => {});

      redirectTarget.searchParams.set('oauth_success', 'reconnected');
      return clearCsrfAndRedirect();
    }

    // Case 2: Admin pre-specified a target 10-digit Customer ID
    if (stateRecord.target_customer_id) {
      const profile = await fetchCustomerProfile({
        customerId: stateRecord.target_customer_id,
        managerCustomerId: stateRecord.manager_customer_id,
        accessToken,
      });

      let targetDealerId = stateRecord.dealer_id;
      if (user.role === 'super_admin' && !profile.isManager) {
        const tenant = await ensureDedicatedDealershipTenant({
          customerId: profile.customerId,
          accountName: profile.accountName,
          currencyCode: profile.currencyCode,
          timezone: profile.timezone,
          preferredDealerId: stateRecord.dealer_id,
        });
        targetDealerId = tenant.dealerId;
      }

      await executeStatement(
        `INSERT INTO google_ads_accounts
          (dealer_id, customer_id, manager_customer_id, is_manager_account, account_name,
           currency_code, timezone, refresh_token_encrypted, oauth_email, connection_status, last_error_message)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'connected', NULL)
         ON DUPLICATE KEY UPDATE
           manager_customer_id = VALUES(manager_customer_id),
           is_manager_account = VALUES(is_manager_account),
           account_name = VALUES(account_name),
           currency_code = VALUES(currency_code),
           timezone = VALUES(timezone),
           refresh_token_encrypted = VALUES(refresh_token_encrypted),
           oauth_email = VALUES(oauth_email),
           connection_status = 'connected',
           last_error_message = NULL`,
        [
          targetDealerId,
          profile.customerId,
          profile.managerCustomerId,
          profile.isManager ? 1 : 0,
          profile.accountName,
          profile.currencyCode,
          profile.timezone,
          encryptedRefresh,
          oauthEmail,
        ]
      );

      redirectTarget.searchParams.set('oauth_success', 'connected');
      return clearCsrfAndRedirect();
    }

    // Case 3: Discover all accessible Customer IDs (including MCC child sub-accounts)
    const discovered = await discoverAllGoogleAdsAccounts({
      accessToken,
      preferredManagerCustomerId: stateRecord.manager_customer_id,
    });

    const nonMccAccounts = discovered.filter((a) => !a.isManager);

    if (discovered.length === 0) {
      redirectTarget.searchParams.set(
        'oauth_error',
        'No active Google Ads accounts were found for this Google login, or your Google Cloud Project lacks approved Google Ads API access.'
      );
      return clearCsrfAndRedirect();
    }

    // Automatically attach encrypted refresh_token to any already-registered matching accounts
    const existingAccounts =
      user.role === 'super_admin'
        ? await queryRows<RowDataPacket>(
            `SELECT id, customer_id FROM google_ads_accounts`
          )
        : await queryRows<RowDataPacket>(
            `SELECT id, customer_id FROM google_ads_accounts WHERE dealer_id = ?`,
            [stateRecord.dealer_id]
          );
    const existingCustomerIds = new Set(
      existingAccounts.map((r) => normalizeCustomerId(String(r.customer_id)))
    );
    const discoveredById = new Map(
      discovered.map((d) => [normalizeCustomerId(d.customerId), d])
    );
    let autoAttachedCount = 0;
    for (const row of existingAccounts) {
      const match = discoveredById.get(
        normalizeCustomerId(String(row.customer_id))
      );
      if (!match) continue;
      await executeStatement(
        `UPDATE google_ads_accounts
         SET manager_customer_id = COALESCE(?, manager_customer_id),
             account_name = ?,
             currency_code = ?,
             timezone = ?,
             refresh_token_encrypted = ?,
             oauth_email = ?,
             connection_status = 'connected',
             last_error_message = NULL,
             last_synced_at = NULL
         WHERE id = ?`,
        [
          match.managerCustomerId,
          match.accountName,
          match.currencyCode,
          match.timezone,
          encryptedRefresh,
          oauthEmail,
          Number(row.id),
        ]
      );
      evictCachedAccessToken(Number(row.id));
      autoAttachedCount++;
    }

    // Identify newly discovered client accounts that are NOT yet registered in `google_ads_accounts`
    const unlinkedNonMcc = nonMccAccounts.filter(
      (a) => !existingCustomerIds.has(normalizeCustomerId(a.customerId))
    );

    // Only exit early when NO new unlinked client accounts exist
    if (unlinkedNonMcc.length === 0 && autoAttachedCount > 0) {
      if (user.role === 'super_admin') {
        await discoverAndProvisionMccAccounts({ force: true }).catch(() => null);
      }

      void syncAllConnectedAccounts({
        syncType: 'incremental',
        requireOAuthToken: true,
      }).catch(() => {});
      redirectTarget.searchParams.set('oauth_success', 'connected');
      return clearCsrfAndRedirect();
    }

    // If exactly 1 client account exists and zero prior accounts existed, connect it directly
    if (
      nonMccAccounts.length === 1 &&
      discovered.length === 1 &&
      existingAccounts.length === 0
    ) {
      const single = nonMccAccounts[0];
      let targetDealerId = stateRecord.dealer_id;
      if (user.role === 'super_admin') {
        const tenant = await ensureDedicatedDealershipTenant({
          customerId: single.customerId,
          accountName: single.accountName,
          currencyCode: single.currencyCode,
          timezone: single.timezone,
          preferredDealerId: stateRecord.dealer_id,
        });
        targetDealerId = tenant.dealerId;
      }

      await executeStatement(
        `INSERT INTO google_ads_accounts
          (dealer_id, customer_id, manager_customer_id, is_manager_account, account_name,
           currency_code, timezone, refresh_token_encrypted, oauth_email, connection_status, last_error_message)
         VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?, 'connected', NULL)
         ON DUPLICATE KEY UPDATE
           manager_customer_id = VALUES(manager_customer_id),
           account_name = VALUES(account_name),
           currency_code = VALUES(currency_code),
           timezone = VALUES(timezone),
           refresh_token_encrypted = VALUES(refresh_token_encrypted),
           oauth_email = VALUES(oauth_email),
           connection_status = 'connected',
           last_error_message = NULL`,
        [
          targetDealerId,
          single.customerId,
          single.managerCustomerId,
          single.accountName,
          single.currencyCode,
          single.timezone,
          encryptedRefresh,
          oauthEmail,
        ]
      );
      redirectTarget.searchParams.set('oauth_success', 'connected');
      return clearCsrfAndRedirect();
    }

    // Multiple accounts or MCC hierarchy discovered -> save short-lived discovery session so admin picks accounts
    const rawDiscoveryKey = generateRandomToken(24);
    const discoveryHash = sha256Hex(rawDiscoveryKey);
    const expiresAt = new Date(Date.now() + 20 * 60 * 1000)
      .toISOString()
      .slice(0, 19)
      .replace('T', ' ');

    await executeStatement(
      `INSERT INTO oauth_discovery_sessions
        (session_key_hash, user_id, dealer_id, oauth_email, refresh_token_encrypted, discovered_accounts_json, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        discoveryHash,
        user.id,
        stateRecord.dealer_id,
        oauthEmail,
        encryptedRefresh,
        JSON.stringify(discovered),
        expiresAt,
      ]
    );

    redirectTarget.searchParams.set('discovery_session', rawDiscoveryKey);
    redirectTarget.searchParams.set('dealerId', String(stateRecord.dealer_id));
    return clearCsrfAndRedirect();
  } catch (error) {
    const safeMsg =
      error instanceof Error
        ? redactSensitiveText(error.message)
        : 'OAuth callback failed.';
    redirectTarget.searchParams.set('oauth_error', safeMsg.slice(0, 280));
    return clearCsrfAndRedirect();
  }
}
