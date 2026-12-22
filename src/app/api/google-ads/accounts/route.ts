import { NextRequest, NextResponse } from 'next/server';
import type { RowDataPacket } from 'mysql2/promise';
import { executeStatement, queryOne, queryRows } from '@/lib/db';
import {
  formatCustomerId,
  isValidCustomerId,
  normalizeCustomerId,
} from '@/lib/format';
import {
  type DiscoveredGoogleAdsCustomer,
  fetchCustomerProfile,
} from '@/lib/google-ads/client';
import {
  discoverAndProvisionMccAccounts,
  ensureDedicatedDealershipTenant,
} from '@/lib/google-ads/discovery';
import { GoogleAdsApiError } from '@/lib/google-ads/errors';
import { hasConfiguredServiceAccount } from '@/lib/google-ads/oauth';
import {
  buildDealerAccessFilter,
  canAccessDealer,
  requireAuth,
} from '@/lib/security/auth';
import {
  encryptSecret,
  sha256Hex,
} from '@/lib/security/encryption';
import {
  ApiError,
  handleApiError,
  parseOptionalPositiveInt,
  parsePositiveInt,
} from '@/lib/security/validation';
import type { ConnectionStatus, GoogleAdsAccountPublic } from '@/types/ads';

function mapAccountPublic(row: RowDataPacket): GoogleAdsAccountPublic {
  const cid = String(row.customer_id);
  return {
    id: Number(row.id),
    dealerId: Number(row.dealer_id),
    dealerName: row.dealer_name ? String(row.dealer_name) : undefined,
    customerId: cid,
    formattedCustomerId: formatCustomerId(cid),
    managerCustomerId: row.manager_customer_id
      ? String(row.manager_customer_id)
      : null,
    isManagerAccount: Boolean(row.is_manager_account),
    accountName: String(row.account_name),
    currencyCode: String(row.currency_code || 'USD'),
    timezone: String(row.timezone || 'UTC'),
    oauthEmail: row.oauth_email ? String(row.oauth_email) : null,
    hasOAuthToken:
      Boolean(row.has_oauth_token) || hasConfiguredServiceAccount(),
    hasWebhookSecret: Boolean(row.webhook_secret_encrypted),
    connectionStatus: row.connection_status as ConnectionStatus,
    lastErrorMessage: row.last_error_message
      ? String(row.last_error_message)
      : null,
    lastSyncedAt: row.last_synced_at ? String(row.last_synced_at) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

/**
 * GET /api/google-ads/accounts
 * Lists Google Ads accounts authorized for the current user (never returning tokens/secrets).
 * Also supports ?discoverySession=<token> to inspect MCC discovered accounts after OAuth callback.
 */
export async function GET(request: NextRequest) {
  try {
    const user = await requireAuth();
    const searchParams = request.nextUrl.searchParams;

    const discoveryKey = searchParams.get('discoverySession');
    if (discoveryKey) {
      const hash = sha256Hex(discoveryKey.trim());
      const session = await queryOne<RowDataPacket>(
        `SELECT id, dealer_id, oauth_email, discovered_accounts_json
         FROM oauth_discovery_sessions
         WHERE session_key_hash = ?
           AND user_id = ?
           AND consumed_at IS NULL
           AND expires_at > UTC_TIMESTAMP()
         LIMIT 1`,
        [hash, user.id]
      );

      if (!session) {
        throw new ApiError(
          404,
          'DISCOVERY_SESSION_EXPIRED',
          'OAuth account discovery session expired or was already completed.'
        );
      }

      const parsedAccounts =
        typeof session.discovered_accounts_json === 'string'
          ? (JSON.parse(
              session.discovered_accounts_json
            ) as DiscoveredGoogleAdsCustomer[])
          : (session.discovered_accounts_json as DiscoveredGoogleAdsCustomer[]);

      const existingLinkedRows = await queryRows<RowDataPacket>(
        `SELECT customer_id FROM google_ads_accounts WHERE connection_status <> 'disconnected'`
      );
      const alreadyLinkedIds = existingLinkedRows.map((r) =>
        normalizeCustomerId(String(r.customer_id))
      );

      return NextResponse.json({
        success: true,
        discovery: {
          dealerId: Number(session.dealer_id),
          oauthEmail: session.oauth_email ? String(session.oauth_email) : null,
          accounts: parsedAccounts,
          alreadyLinkedCustomerIds: alreadyLinkedIds,
        },
      });
    }

    if (user.role === 'super_admin') {
      const forceDiscover = searchParams.get('discover') === '1';
      await discoverAndProvisionMccAccounts({ force: forceDiscover }).catch(
        () => null
      );
    }

    const dealerId = parseOptionalPositiveInt(
      searchParams.get('dealerId'),
      'dealerId'
    );
    const scope = buildDealerAccessFilter(user, 'ga.dealer_id', dealerId);

    const rows = await queryRows<RowDataPacket>(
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
         (ga.refresh_token_encrypted IS NOT NULL) AS has_oauth_token,
         (ga.webhook_secret_encrypted IS NOT NULL) AS webhook_secret_encrypted,
         ga.connection_status,
         ga.last_error_message,
         ga.last_synced_at,
         ga.created_at,
         ga.updated_at
       FROM google_ads_accounts ga
       INNER JOIN dealers d ON d.id = ga.dealer_id
       WHERE ${scope.sql}
       ORDER BY d.dealer_name ASC, ga.account_name ASC`,
      scope.params
    );

    return NextResponse.json({
      success: true,
      accounts: rows.map(mapAccountPublic),
    });
  } catch (error) {
    return handleApiError(error);
  }
}

/**
 * POST /api/google-ads/accounts
 * Connects Google Ads account(s) via:
 * 1) Selecting discovered MCC / client accounts from an active OAuth discovery session
 * 2) Direct admin credential connection (verifies against live Google Ads REST API before saving)
 * 3) Configuring Google Lead Form webhook secret for an existing account
 */
export async function POST(request: NextRequest) {
  try {
    const user = await requireAuth({ roles: ['super_admin', 'dealer_admin'] });
    const body = (await request.json()) as {
      // Mode 1: OAuth discovery selection
      discoverySession?: string;
      selectedCustomerIds?: string[];
      // Mode 2: Direct connection (OAuth refresh token OR headless Service Account)
      dealerId?: number;
      customerId?: string;
      managerCustomerId?: string | null;
      refreshToken?: string;
      webhookSecret?: string | null;
      autoProvisionTenant?: boolean;
      username?: string;
      fallbackAccountName?: string;
      fallbackCurrencyCode?: string;
      fallbackTimezone?: string;
      skipLiveVerifyOnQuota?: boolean;
      // Mode 3: Webhook secret update on existing account
      accountId?: number;
    };

    // Mode 3: Update Lead Form Webhook Secret (`google_key`) on an existing account
    if (body.accountId && body.webhookSecret !== undefined && !body.refreshToken) {
      const accountId = parsePositiveInt(body.accountId, 'accountId');
      const existing = await queryOne<RowDataPacket>(
        `SELECT id, dealer_id FROM google_ads_accounts WHERE id = ? LIMIT 1`,
        [accountId]
      );
      if (!existing) {
        throw new ApiError(404, 'ACCOUNT_NOT_FOUND', 'Google Ads account not found.');
      }
      if (!canAccessDealer(user, Number(existing.dealer_id))) {
        throw new ApiError(403, 'FORBIDDEN_DEALER', 'Unauthorized dealership access.');
      }

      const encryptedSecret =
        body.webhookSecret && body.webhookSecret.trim()
          ? encryptSecret(body.webhookSecret.trim())
          : null;

      await executeStatement(
        `UPDATE google_ads_accounts SET webhook_secret_encrypted = ? WHERE id = ?`,
        [encryptedSecret, accountId]
      );

      return NextResponse.json({
        success: true,
        message: encryptedSecret
          ? 'Google Ads Lead Form webhook verification key saved (encrypted at rest).'
          : 'Google Ads Lead Form webhook key cleared.',
      });
    }

    // Mode 1: Link accounts from OAuth discovery session
    if (body.discoverySession) {
      const hash = sha256Hex(body.discoverySession.trim());
      const session = await queryOne<RowDataPacket>(
        `SELECT *
         FROM oauth_discovery_sessions
         WHERE session_key_hash = ?
           AND user_id = ?
           AND consumed_at IS NULL
           AND expires_at > UTC_TIMESTAMP()
         LIMIT 1`,
        [hash, user.id]
      );

      if (!session) {
        throw new ApiError(
          404,
          'DISCOVERY_SESSION_EXPIRED',
          'OAuth discovery session expired. Please authorize again.'
        );
      }

      const dealerId = body.dealerId
        ? parsePositiveInt(body.dealerId, 'dealerId')
        : Number(session.dealer_id);

      if (!canAccessDealer(user, dealerId)) {
        throw new ApiError(403, 'FORBIDDEN_DEALER', 'Unauthorized dealership.');
      }

      const selectedIds = Array.isArray(body.selectedCustomerIds)
        ? body.selectedCustomerIds.map((id) => normalizeCustomerId(id))
        : [];

      if (selectedIds.length === 0) {
        throw new ApiError(
          400,
          'VALIDATION_ERROR',
          'Select at least one Google Ads Customer ID to connect.'
        );
      }

      const discoveredList =
        typeof session.discovered_accounts_json === 'string'
          ? (JSON.parse(
              session.discovered_accounts_json
            ) as DiscoveredGoogleAdsCustomer[])
          : (session.discovered_accounts_json as DiscoveredGoogleAdsCustomer[]);

      const discoveredMap = new Map(
        discoveredList.map((a) => [normalizeCustomerId(a.customerId), a])
      );

      let connectedCount = 0;
      for (const cid of selectedIds) {
        const match = discoveredMap.get(cid);
        if (!match) continue;

        let targetDealerForAcct = dealerId;
        if (user.role === 'super_admin' && !match.isManager) {
          const tenant = await ensureDedicatedDealershipTenant({
            customerId: match.customerId,
            accountName: match.accountName,
            currencyCode: match.currencyCode,
            timezone: match.timezone,
            preferredDealerId: dealerId,
          });
          targetDealerForAcct = tenant.dealerId;
        } else {
          const existingAcct = await queryOne<RowDataPacket>(
            `SELECT dealer_id FROM google_ads_accounts WHERE customer_id = ? LIMIT 1`,
            [match.customerId]
          );
          if (existingAcct) {
            targetDealerForAcct = Number(existingAcct.dealer_id);
          }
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
            targetDealerForAcct,
            match.customerId,
            match.managerCustomerId,
            match.isManager ? 1 : 0,
            match.accountName,
            match.currencyCode,
            match.timezone,
            String(session.refresh_token_encrypted),
            session.oauth_email ? String(session.oauth_email) : null,
          ]
        );
        connectedCount++;
      }

      await executeStatement(
        `UPDATE oauth_discovery_sessions SET consumed_at = UTC_TIMESTAMP() WHERE id = ?`,
        [session.id]
      );

      return NextResponse.json(
        {
          success: true,
          connectedCount,
          message: `Connected ${connectedCount} Google Ads account(s) successfully.`,
        },
        { status: 201 }
      );
    }

    // Mode 2: Direct credential or Service Account connection (verifies live Google Ads API access first)
    const cleanCustomerId = normalizeCustomerId(body.customerId);
    if (!isValidCustomerId(cleanCustomerId)) {
      throw new ApiError(
        400,
        'INVALID_CUSTOMER_ID',
        'Invalid Google Ads Customer ID. Expected a 10-digit numeric ID (e.g., 123-456-7890).'
      );
    }

    const defaultEnvMcc = normalizeCustomerId(
      process.env.GOOGLE_ADS_MANAGER_CUSTOMER_ID || ''
    );
    const cleanMcc = body.managerCustomerId
      ? normalizeCustomerId(body.managerCustomerId)
      : isValidCustomerId(defaultEnvMcc)
        ? defaultEnvMcc
        : null;
    if (cleanMcc && !isValidCustomerId(cleanMcc)) {
      throw new ApiError(
        400,
        'INVALID_CUSTOMER_ID',
        'Invalid Manager Customer ID (MCC). Expected a 10-digit numeric ID.'
      );
    }

    const rawRefreshToken = (body.refreshToken || '').trim();
    let storedMccRefreshTokenEncrypted: string | null = null;
    let storedMccOAuthEmail: string | null = null;

    if (!rawRefreshToken && user.role === 'super_admin') {
      const existingTokenRow = await queryOne<RowDataPacket>(
        `SELECT refresh_token_encrypted, oauth_email
         FROM google_ads_accounts
         WHERE refresh_token_encrypted IS NOT NULL
           AND connection_status = 'connected'
         ORDER BY (manager_customer_id = ?) DESC, updated_at DESC
         LIMIT 1`,
        [cleanMcc || '']
      );
      if (existingTokenRow?.refresh_token_encrypted) {
        storedMccRefreshTokenEncrypted = String(
          existingTokenRow.refresh_token_encrypted
        );
        storedMccOAuthEmail = existingTokenRow.oauth_email
          ? String(existingTokenRow.oauth_email)
          : null;
      }
    }

    const useServiceAccount =
      !rawRefreshToken &&
      !storedMccRefreshTokenEncrypted &&
      hasConfiguredServiceAccount();
    if (
      !rawRefreshToken &&
      !storedMccRefreshTokenEncrypted &&
      !useServiceAccount
    ) {
      throw new ApiError(
        400,
        'VALIDATION_ERROR',
        'OAuth Refresh Token is required when connecting manually, or authorize Google OAuth / configure a Google Cloud Service Account first.'
      );
    }

    // Perform a live Google Ads API lookup; if Super Admin supplies verified metadata and API quota (429)
    // is temporarily exhausted, fall back cleanly so the account is queued for the next quota reset.
    let liveProfile: DiscoveredGoogleAdsCustomer;
    let deferredSyncReason: string | null = null;

    if (
      body.skipLiveVerifyOnQuota &&
      body.fallbackAccountName &&
      user.role === 'super_admin' &&
      (useServiceAccount || Boolean(storedMccRefreshTokenEncrypted))
    ) {
      liveProfile = {
        customerId: cleanCustomerId,
        accountName: body.fallbackAccountName.trim().slice(0, 191),
        currencyCode: (body.fallbackCurrencyCode || 'USD')
          .trim()
          .toUpperCase()
          .slice(0, 3),
        timezone: (body.fallbackTimezone || 'America/Chicago').trim(),
        isManager: false,
        managerCustomerId: cleanMcc,
        status: 'ENABLED',
      };
      deferredSyncReason =
        'Linked account; waiting for Google Ads API daily Explorer quota reset to pull initial metrics.';
    } else {
      try {
        try {
          liveProfile = await fetchCustomerProfile({
            customerId: cleanCustomerId,
            managerCustomerId: cleanMcc,
            rawRefreshToken: rawRefreshToken || null,
            refreshTokenEncrypted: storedMccRefreshTokenEncrypted,
          });
        } catch (firstVerifyErr) {
          // If the new account is standalone (not yet linked under cleanMcc), retry direct lookup without login-customer-id
          if (
            cleanMcc &&
            firstVerifyErr instanceof GoogleAdsApiError &&
            (firstVerifyErr.category === 'UNAUTHORIZED_ADS_ACCOUNT' ||
              firstVerifyErr.category === 'MISSING_PERMISSIONS')
          ) {
            liveProfile = await fetchCustomerProfile({
              customerId: cleanCustomerId,
              managerCustomerId: null,
              rawRefreshToken: rawRefreshToken || null,
              refreshTokenEncrypted: storedMccRefreshTokenEncrypted,
            });
          } else if (
            storedMccRefreshTokenEncrypted &&
            hasConfiguredServiceAccount()
          ) {
            // If stored OAuth token lacked access, fall back cleanly to configured Service Account
            storedMccRefreshTokenEncrypted = null;
            storedMccOAuthEmail = null;
            liveProfile = await fetchCustomerProfile({
              customerId: cleanCustomerId,
              managerCustomerId: cleanMcc,
            });
          } else {
            throw firstVerifyErr;
          }
        }
      } catch (err) {
        if (
          err instanceof GoogleAdsApiError &&
          err.category === 'API_QUOTA_EXCEEDED' &&
          body.fallbackAccountName &&
          user.role === 'super_admin' &&
          (useServiceAccount || Boolean(storedMccRefreshTokenEncrypted))
        ) {
          liveProfile = {
            customerId: cleanCustomerId,
            accountName: body.fallbackAccountName.trim().slice(0, 191),
            currencyCode: (body.fallbackCurrencyCode || 'USD')
              .trim()
              .toUpperCase()
              .slice(0, 3),
            timezone: (body.fallbackTimezone || 'America/Chicago').trim(),
            isManager: false,
            managerCustomerId: cleanMcc,
            status: 'ENABLED',
          };
          deferredSyncReason =
            'Linked account; Google Ads API daily Explorer quota is currently exhausted and will auto-sync on quota reset.';
        } else {
          throw err;
        }
      }
    }

    let dealerId: number;
    let provisionedUsername: string | null = null;

    const shouldAutoIsolate =
      user.role === 'super_admin' &&
      !liveProfile.isManager &&
      (body.autoProvisionTenant !== false || !body.dealerId);

    if (shouldAutoIsolate) {
      const tenant = await ensureDedicatedDealershipTenant({
        customerId: liveProfile.customerId,
        accountName: liveProfile.accountName,
        currencyCode: liveProfile.currencyCode,
        timezone: liveProfile.timezone,
        preferredDealerId: body.autoProvisionTenant
          ? null
          : body.dealerId
            ? Number(body.dealerId)
            : null,
        preferredUsername: body.username || null,
      });
      dealerId = tenant.dealerId;
      provisionedUsername = tenant.provisionedUsername;
    } else {
      dealerId = parsePositiveInt(body.dealerId, 'dealerId');
      if (!canAccessDealer(user, dealerId)) {
        throw new ApiError(403, 'FORBIDDEN_DEALER', 'Unauthorized dealership.');
      }
    }

    const encryptedRefresh = rawRefreshToken
      ? encryptSecret(rawRefreshToken)
      : storedMccRefreshTokenEncrypted;
    const encryptedWebhookSecret =
      body.webhookSecret && body.webhookSecret.trim()
        ? encryptSecret(body.webhookSecret.trim())
        : null;

    const result = await executeStatement(
      `INSERT INTO google_ads_accounts
        (dealer_id, customer_id, manager_customer_id, is_manager_account, account_name,
         currency_code, timezone, refresh_token_encrypted, oauth_email, webhook_secret_encrypted, connection_status, last_error_message)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'connected', NULL)
       ON DUPLICATE KEY UPDATE
         manager_customer_id = VALUES(manager_customer_id),
         is_manager_account = VALUES(is_manager_account),
         account_name = VALUES(account_name),
         currency_code = VALUES(currency_code),
         timezone = VALUES(timezone),
         refresh_token_encrypted = COALESCE(VALUES(refresh_token_encrypted), refresh_token_encrypted),
         oauth_email = COALESCE(VALUES(oauth_email), oauth_email),
         webhook_secret_encrypted = COALESCE(VALUES(webhook_secret_encrypted), webhook_secret_encrypted),
         connection_status = 'connected',
         last_error_message = NULL`,
      [
        dealerId,
        liveProfile.customerId,
        liveProfile.managerCustomerId,
        liveProfile.isManager ? 1 : 0,
        liveProfile.accountName,
        liveProfile.currencyCode,
        liveProfile.timezone,
        encryptedRefresh,
        storedMccOAuthEmail,
        encryptedWebhookSecret,
      ]
    );

    const savedRow = await queryOne<RowDataPacket>(
      `SELECT id FROM google_ads_accounts WHERE dealer_id = ? AND customer_id = ? LIMIT 1`,
      [dealerId, liveProfile.customerId]
    );

    return NextResponse.json(
      {
        success: true,
        accountId: Number(savedRow?.id || result.insertId),
        dealerId,
        provisionedUsername,
        verifiedProfile: {
          customerId: liveProfile.customerId,
          formattedCustomerId: formatCustomerId(liveProfile.customerId),
          accountName: liveProfile.accountName,
          currencyCode: liveProfile.currencyCode,
          timezone: liveProfile.timezone,
          isManagerAccount: liveProfile.isManager,
        },
        message:
          deferredSyncReason ||
          `Verified live Google Ads API access and connected "${liveProfile.accountName}" (${liveProfile.currencyCode}, ${liveProfile.timezone}).`,
      },
      { status: 201 }
    );
  } catch (error) {
    return handleApiError(error);
  }
}
