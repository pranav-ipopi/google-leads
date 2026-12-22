import type { RowDataPacket } from 'mysql2/promise';
import { sanitizeTimezone } from '@/lib/dates';
import { executeStatement, queryOne, queryRows } from '@/lib/db';
import { ensureServerEnvLoaded } from '@/lib/env';
import {
  formatCustomerId,
  isValidCustomerId,
  normalizeCustomerId,
} from '@/lib/format';
import {
  discoverAllGoogleAdsAccounts,
  type DiscoveredGoogleAdsCustomer,
} from '@/lib/google-ads/client';
import {
  getValidAccessTokenFromEncryptedRefresh,
  getValidAccessTokenFromRawRefresh,
  getValidServiceAccountAccessToken,
  hasConfiguredServiceAccount,
} from '@/lib/google-ads/oauth';
import { encryptSecret, hashPassword } from '@/lib/security/encryption';
import { redactSensitiveText } from '@/lib/security/validation';

const AUTO_DISCOVERY_COOLDOWN_MS = 3 * 60_000;

export interface NewlyProvisionedAccountSummary {
  accountId: number;
  dealerId: number;
  customerId: string;
  formattedCustomerId: string;
  accountName: string;
  currencyCode: string;
  timezone: string;
  managerCustomerId: string | null;
  provisionedUsername: string | null;
}

export interface MccAutoDiscoveryResult {
  newlyProvisioned: NewlyProvisionedAccountSummary[];
  totalDiscoveredClientAccounts: number;
  healedGroupedCount: number;
  credentialWarnings: string[];
}

interface DiscoveryRuntimeCache {
  lastCompletedAtMs: number;
  lastResult: MccAutoDiscoveryResult | null;
  inFlight?: Promise<MccAutoDiscoveryResult>;
}

declare global {
  // eslint-disable-next-line no-var
  var __googleAdsMccDiscoveryCache: DiscoveryRuntimeCache | undefined;
}

function getDiscoveryCache(): DiscoveryRuntimeCache {
  if (!globalThis.__googleAdsMccDiscoveryCache) {
    globalThis.__googleAdsMccDiscoveryCache = {
      lastCompletedAtMs: 0,
      lastResult: null,
    };
  }
  return globalThis.__googleAdsMccDiscoveryCache;
}

export function buildDealershipSlugUsername(
  accountName: string,
  customerId: string
): string {
  const lower = (accountName || '').toLowerCase();
  if (lower.includes('main street')) return 'mainstreet';
  if (lower.includes('care dental')) return 'caredental';
  if (lower.includes('park row')) return 'parkrow';
  if (lower.includes('bright white')) return 'brightwhite';
  if (lower.includes('bryan')) return 'bryan';
  if (lower.includes('bliss')) return 'bliss';

  const clean = lower.replace(/[^a-z0-9]+/g, '').slice(0, 20);
  if (clean.length >= 2) return clean;
  return `clinic${customerId.slice(-4) || '01'}`;
}

/**
 * Ensures an isolated `dealers` tenant and `dealer_admin` portal login exist
 * for a Google Ads client account so new accounts never silently merge into
 * an unrelated existing dealership or stay hidden from Dealership selectors.
 */
export async function ensureDedicatedDealershipTenant(options: {
  customerId: string;
  accountName: string;
  currencyCode?: string | null;
  timezone?: string | null;
  preferredDealerId?: number | null;
  preferredUsername?: string | null;
}): Promise<{ dealerId: number; provisionedUsername: string | null }> {
  const cleanCid = normalizeCustomerId(options.customerId);
  const safeName = (options.accountName || `Google Ads ${cleanCid}`)
    .trim()
    .slice(0, 191);
  const safeCurrency = (options.currencyCode || 'USD')
    .trim()
    .toUpperCase()
    .slice(0, 3);
  const safeTz = sanitizeTimezone(options.timezone || 'America/Chicago');

  // 1. Reuse existing dealer if this exact customer_id is already registered alone under it
  const existingAcct = await queryOne<RowDataPacket>(
    `SELECT id, dealer_id
     FROM google_ads_accounts
     WHERE customer_id = ? AND is_manager_account = 0
     LIMIT 1`,
    [cleanCid]
  );

  let dealerId = 0;

  if (existingAcct) {
    const currentDealerId = Number(existingAcct.dealer_id);
    const siblings = await queryOne<RowDataPacket>(
      `SELECT COUNT(*) AS cnt
       FROM google_ads_accounts
       WHERE dealer_id = ? AND is_manager_account = 0 AND customer_id <> ?`,
      [currentDealerId, cleanCid]
    );
    if (Number(siblings?.cnt || 0) === 0) {
      dealerId = currentDealerId;
      await executeStatement(
        `UPDATE dealers
         SET is_active = 1,
             dealer_name = ?,
             currency_code = ?,
             timezone = ?
         WHERE id = ?`,
        [safeName, safeCurrency, safeTz, dealerId]
      );
    }
  } else if (options.preferredDealerId) {
    // Only reuse preferredDealerId if that dealership does not yet own another non-MCC Google Ads account
    const existingOnPreferred = await queryOne<RowDataPacket>(
      `SELECT COUNT(*) AS cnt
       FROM google_ads_accounts
       WHERE dealer_id = ? AND is_manager_account = 0 AND customer_id <> ?`,
      [options.preferredDealerId, cleanCid]
    );
    if (Number(existingOnPreferred?.cnt || 0) === 0) {
      dealerId = Number(options.preferredDealerId);
      await executeStatement(
        `UPDATE dealers SET is_active = 1 WHERE id = ?`,
        [dealerId]
      );
    }
  }

  if (!dealerId) {
    const dCode = `DLR-${cleanCid}`;
    const existingDealerByCode = await queryOne<RowDataPacket>(
      `SELECT id FROM dealers WHERE dealer_code = ? LIMIT 1`,
      [dCode]
    );
    if (existingDealerByCode) {
      dealerId = Number(existingDealerByCode.id);
      await executeStatement(
        `UPDATE dealers
         SET dealer_name = ?,
             currency_code = ?,
             timezone = ?,
             is_active = 1
         WHERE id = ?`,
        [safeName, safeCurrency, safeTz, dealerId]
      );
    } else {
      const insD = await executeStatement(
        `INSERT INTO dealers (dealer_code, dealer_name, timezone, currency_code, is_active)
         VALUES (?, ?, ?, ?, 1)`,
        [dCode, safeName, safeTz, safeCurrency]
      );
      dealerId = Number(insD.insertId);
    }
  }

  // 2. Ensure at least one portal user login is scoped to this dealership
  const existingAccess = await queryOne<RowDataPacket>(
    `SELECT u.email
     FROM user_dealer_access uda
     INNER JOIN users u ON u.id = uda.user_id
     WHERE uda.dealer_id = ?
     LIMIT 1`,
    [dealerId]
  );

  if (existingAccess) {
    return {
      dealerId,
      provisionedUsername: String(existingAccess.email),
    };
  }

  const rawCandidate = (
    options.preferredUsername ||
    buildDealershipSlugUsername(safeName, cleanCid)
  )
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, '')
    .slice(0, 60);
  const baseSlug =
    rawCandidate.length >= 2
      ? rawCandidate
      : `clinic${cleanCid.slice(-4) || dealerId}`;

  const conflict = await queryOne<RowDataPacket>(
    `SELECT id FROM users WHERE LOWER(email) = ? LIMIT 1`,
    [baseSlug]
  );
  const finalUsername = conflict
    ? `${baseSlug}${cleanCid.slice(-4) || dealerId}`
    : baseSlug;

  const defaultPwHash = await hashPassword('Dealer@2026');
  const insU = await executeStatement(
    `INSERT INTO users (email, full_name, password_hash, role, is_active)
     VALUES (?, ?, ?, 'dealer_admin', 1)`,
    [finalUsername, safeName, defaultPwHash]
  );

  await executeStatement(
    `INSERT IGNORE INTO user_dealer_access (user_id, dealer_id)
     VALUES (?, ?)`,
    [Number(insU.insertId), dealerId]
  );

  return {
    dealerId,
    provisionedUsername: finalUsername,
  };
}

/**
 * Self-heals any Google Ads accounts stored in MySQL that were:
 * 1) Attached to an inactive `dealers` record (`is_active = 0`) while still connected, or
 * 2) Missing a dedicated dealership portal user login.
 * Note: Preserves dealerships that intentionally have 2+ Google Ads accounts linked to the same client.
 */
export async function healGroupedAndUnprovisionedAccounts(): Promise<number> {
  const healedCount = 0;

  // 1. Activate any inactive dealer that owns a non-disconnected client Ads account
  await executeStatement(
    `UPDATE dealers d
     INNER JOIN google_ads_accounts ga ON ga.dealer_id = d.id
     SET d.is_active = 1
     WHERE d.is_active = 0
       AND ga.is_manager_account = 0
       AND ga.connection_status <> 'disconnected'`
  );

  // 2. Provision a dealership user login for any active dealership missing one
  const unprovisionedDealers = await queryRows<RowDataPacket>(
    `SELECT MIN(d.id) AS id, MAX(d.dealer_name) AS dealer_name, MIN(ga.customer_id) AS customer_id
     FROM dealers d
     LEFT JOIN google_ads_accounts ga
       ON ga.dealer_id = d.id AND ga.is_manager_account = 0
     LEFT JOIN user_dealer_access uda
       ON uda.dealer_id = d.id
     WHERE d.is_active = 1
       AND uda.id IS NULL
     GROUP BY d.id`
  );

  for (const d of unprovisionedDealers) {
    const dId = Number(d.id);
    const cid = normalizeCustomerId(String(d.customer_id || dId));
    const slugBase = buildDealershipSlugUsername(
      String(d.dealer_name || ''),
      cid
    );
    const conflict = await queryOne<RowDataPacket>(
      `SELECT id FROM users WHERE LOWER(email) = ? LIMIT 1`,
      [slugBase]
    );
    const finalUsername = conflict
      ? `${slugBase}${cid.slice(-4) || dId}`
      : slugBase;
    const defaultPwHash = await hashPassword('Dealer@2026');

    const insU = await executeStatement(
      `INSERT INTO users (email, full_name, password_hash, role, is_active)
       VALUES (?, ?, ?, 'dealer_admin', 1)`,
      [finalUsername, String(d.dealer_name).slice(0, 191), defaultPwHash]
    );
    await executeStatement(
      `INSERT IGNORE INTO user_dealer_access (user_id, dealer_id)
       VALUES (?, ?)`,
      [Number(insU.insertId), dId]
    );
  }

  return healedCount;
}

interface DiscoveredWithCredential {
  customer: DiscoveredGoogleAdsCustomer;
  refreshTokenEncrypted: string | null;
  oauthEmail: string | null;
}

/**
 * Automatically queries Google Ads (via stored MCC OAuth refresh tokens and/or
 * the configured Google Cloud Service Account) to discover any newly added
 * Google Ads sub-accounts under the MCC (or standalone accessible accounts)
 * and provisions them into MySQL with isolated dealerships & portal logins.
 */
export async function discoverAndProvisionMccAccounts(options?: {
  force?: boolean;
  reconnectDisconnected?: boolean;
}): Promise<MccAutoDiscoveryResult> {
  ensureServerEnvLoaded();
  const cache = getDiscoveryCache();

  if (
    !options?.force &&
    cache.lastResult &&
    Date.now() - cache.lastCompletedAtMs < AUTO_DISCOVERY_COOLDOWN_MS
  ) {
    return cache.lastResult;
  }

  if (cache.inFlight) {
    return cache.inFlight;
  }

  cache.inFlight = (async (): Promise<MccAutoDiscoveryResult> => {
    const newlyProvisioned: NewlyProvisionedAccountSummary[] = [];
    const credentialWarnings: string[] = [];

    const healedGroupedCount = await healGroupedAndUnprovisionedAccounts();

    const existingRows = await queryRows<RowDataPacket>(
      `SELECT
         id,
         dealer_id,
         customer_id,
         manager_customer_id,
         is_manager_account,
         refresh_token_encrypted,
         oauth_email,
         connection_status
       FROM google_ads_accounts`
    );

    const existingByCustomerId = new Map<string, RowDataPacket>();
    const knownMccIds = new Set<string>();

    const envMcc = normalizeCustomerId(
      process.env.GOOGLE_ADS_MANAGER_CUSTOMER_ID || ''
    );
    if (isValidCustomerId(envMcc)) {
      knownMccIds.add(envMcc);
    }

    // Collect distinct stored OAuth tokens (preferring most recently added/connected)
    const storedOAuthTokens = new Map<
      string,
      {
        refreshTokenEncrypted: string;
        oauthEmail: string | null;
        sampleAccountId: number;
      }
    >();

    for (const row of existingRows) {
      const cid = normalizeCustomerId(String(row.customer_id));
      if (cid) {
        // Prefer non-manager record if both exist
        if (
          !existingByCustomerId.has(cid) ||
          Number(row.is_manager_account) === 0
        ) {
          existingByCustomerId.set(cid, row);
        }
      }
      if (Number(row.is_manager_account) === 1 && isValidCustomerId(cid)) {
        knownMccIds.add(cid);
      }
      const rowMcc = normalizeCustomerId(
        row.manager_customer_id ? String(row.manager_customer_id) : ''
      );
      if (isValidCustomerId(rowMcc)) {
        knownMccIds.add(rowMcc);
      }

      if (
        row.refresh_token_encrypted &&
        String(row.connection_status) !== 'disconnected'
      ) {
        const enc = String(row.refresh_token_encrypted);
        if (!storedOAuthTokens.has(enc)) {
          storedOAuthTokens.set(enc, {
            refreshTokenEncrypted: enc,
            oauthEmail: row.oauth_email ? String(row.oauth_email) : null,
            sampleAccountId: Number(row.id),
          });
        }
      }
    }

    const envRawRefresh = (
      process.env.GOOGLE_OAUTH_REFRESH_TOKEN || ''
    ).trim();
    const additionalMccs = Array.from(knownMccIds);
    const primaryMcc = isValidCustomerId(envMcc)
      ? envMcc
      : additionalMccs[0] || null;

    const discoveredClients = new Map<string, DiscoveredWithCredential>();

    const mergeDiscoveredList = (
      list: DiscoveredGoogleAdsCustomer[],
      refreshTokenEncrypted: string | null,
      oauthEmail: string | null
    ) => {
      for (const item of list) {
        if (item.isManager) continue;
        const cleanId = normalizeCustomerId(item.customerId);
        if (!isValidCustomerId(cleanId)) continue;
        const prev = discoveredClients.get(cleanId);
        // Prefer entries backed by an OAuth refresh token (enables lead_form_submission_data in addition to call_view)
        if (
          !prev ||
          (!prev.refreshTokenEncrypted && Boolean(refreshTokenEncrypted))
        ) {
          discoveredClients.set(cleanId, {
            customer: {
              ...item,
              customerId: cleanId,
            },
            refreshTokenEncrypted,
            oauthEmail,
          });
        }
      }
    };

    // Source 1: Stored OAuth 2.0 refresh tokens in `google_ads_accounts`
    for (const tokenEntry of storedOAuthTokens.values()) {
      try {
        const accessToken = await getValidAccessTokenFromEncryptedRefresh({
          refreshTokenEncrypted: tokenEntry.refreshTokenEncrypted,
          accountId: tokenEntry.sampleAccountId,
        });
        const found = await discoverAllGoogleAdsAccounts({
          accessToken,
          preferredManagerCustomerId: primaryMcc,
          additionalManagerCustomerIds: additionalMccs,
        });
        mergeDiscoveredList(
          found,
          tokenEntry.refreshTokenEncrypted,
          tokenEntry.oauthEmail
        );
      } catch (err) {
        const msg =
          err instanceof Error
            ? redactSensitiveText(err.message)
            : 'Stored OAuth discovery failed';
        credentialWarnings.push(`OAuth token discovery: ${msg}`);
      }
    }

    // Source 2: Environment `GOOGLE_OAUTH_REFRESH_TOKEN` if configured
    if (envRawRefresh.length > 15) {
      try {
        const accessToken = await getValidAccessTokenFromRawRefresh({
          refreshToken: envRawRefresh,
        });
        const encryptedEnv = encryptSecret(envRawRefresh);
        const found = await discoverAllGoogleAdsAccounts({
          accessToken,
          preferredManagerCustomerId: primaryMcc,
          additionalManagerCustomerIds: additionalMccs,
        });
        mergeDiscoveredList(found, encryptedEnv, null);
      } catch (err) {
        const msg =
          err instanceof Error
            ? redactSensitiveText(err.message)
            : 'Env OAuth token discovery failed';
        credentialWarnings.push(`Env OAuth discovery: ${msg}`);
      }
    }

    // Source 3: Configured Google Cloud Service Account (`service-account.json` or Vercel env)
    if (hasConfiguredServiceAccount()) {
      try {
        const saAccessToken = await getValidServiceAccountAccessToken();
        const found = await discoverAllGoogleAdsAccounts({
          accessToken: saAccessToken,
          preferredManagerCustomerId: primaryMcc,
          additionalManagerCustomerIds: additionalMccs,
        });
        mergeDiscoveredList(found, null, null);
      } catch (err) {
        const msg =
          err instanceof Error
            ? redactSensitiveText(err.message)
            : 'Service Account discovery failed';
        credentialWarnings.push(`Service Account discovery: ${msg}`);
      }
    }

    // Provision any newly discovered client Google Ads accounts into MySQL
    for (const [cleanCid, entry] of discoveredClients.entries()) {
      const { customer, refreshTokenEncrypted, oauthEmail } = entry;
      const existing = existingByCustomerId.get(cleanCid);

      if (existing) {
        const currentStatus = String(existing.connection_status || '');
        if (
          currentStatus === 'disconnected' &&
          !options?.reconnectDisconnected
        ) {
          // Respect accounts explicitly disconnected by an administrator
          continue;
        }

        // Heal existing account if it lacked an OAuth token or was in error/expired state
        const needsTokenUpgrade =
          !existing.refresh_token_encrypted && Boolean(refreshTokenEncrypted);
        const needsStatusHeal =
          currentStatus === 'error' ||
          currentStatus === 'expired' ||
          (currentStatus === 'disconnected' && options?.reconnectDisconnected);

        if (needsTokenUpgrade || needsStatusHeal) {
          await executeStatement(
            `UPDATE google_ads_accounts
             SET account_name = ?,
                 currency_code = ?,
                 timezone = ?,
                 manager_customer_id = COALESCE(?, manager_customer_id),
                 refresh_token_encrypted = COALESCE(?, refresh_token_encrypted),
                 oauth_email = COALESCE(?, oauth_email),
                 connection_status = 'connected',
                 last_error_message = NULL
             WHERE id = ?`,
            [
              customer.accountName.slice(0, 255),
              (customer.currencyCode || 'USD').slice(0, 3),
              sanitizeTimezone(customer.timezone || 'America/Chicago'),
              customer.managerCustomerId,
              refreshTokenEncrypted,
              oauthEmail,
              Number(existing.id),
            ]
          );
        }
        continue;
      }

      // Brand-new Google Ads account! Provision dedicated dealership + user login + google_ads_accounts row
      const safeTz = sanitizeTimezone(customer.timezone || 'America/Chicago');
      const safeCurrency = (customer.currencyCode || 'USD')
        .trim()
        .toUpperCase()
        .slice(0, 3);

      const { dealerId, provisionedUsername } =
        await ensureDedicatedDealershipTenant({
          customerId: cleanCid,
          accountName: customer.accountName,
          currencyCode: safeCurrency,
          timezone: safeTz,
        });

      const insAcct = await executeStatement(
        `INSERT INTO google_ads_accounts
          (dealer_id, customer_id, manager_customer_id, is_manager_account, account_name,
           currency_code, timezone, refresh_token_encrypted, oauth_email, connection_status, last_error_message, last_synced_at)
         VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?, 'connected', NULL, NULL)
         ON DUPLICATE KEY UPDATE
           manager_customer_id = COALESCE(VALUES(manager_customer_id), manager_customer_id),
           is_manager_account = 0,
           account_name = VALUES(account_name),
           currency_code = VALUES(currency_code),
           timezone = VALUES(timezone),
           refresh_token_encrypted = COALESCE(VALUES(refresh_token_encrypted), refresh_token_encrypted),
           oauth_email = COALESCE(VALUES(oauth_email), oauth_email),
           connection_status = 'connected',
           last_error_message = NULL`,
        [
          dealerId,
          cleanCid,
          customer.managerCustomerId,
          customer.accountName.slice(0, 255),
          safeCurrency,
          safeTz,
          refreshTokenEncrypted,
          oauthEmail,
        ]
      );

      const dbRow = await queryOne<RowDataPacket>(
        `SELECT id FROM google_ads_accounts WHERE dealer_id = ? AND customer_id = ? LIMIT 1`,
        [dealerId, cleanCid]
      );
      const accountId = Number(dbRow?.id || insAcct.insertId);

      newlyProvisioned.push({
        accountId,
        dealerId,
        customerId: cleanCid,
        formattedCustomerId: formatCustomerId(cleanCid),
        accountName: customer.accountName,
        currencyCode: safeCurrency,
        timezone: safeTz,
        managerCustomerId: customer.managerCustomerId,
        provisionedUsername,
      });
    }

    const result: MccAutoDiscoveryResult = {
      newlyProvisioned,
      totalDiscoveredClientAccounts: discoveredClients.size,
      healedGroupedCount,
      credentialWarnings,
    };

    cache.lastCompletedAtMs = Date.now();
    cache.lastResult = result;
    return result;
  })().finally(() => {
    cache.inFlight = undefined;
  });

  return cache.inFlight;
}
