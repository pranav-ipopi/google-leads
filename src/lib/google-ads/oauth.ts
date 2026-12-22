import fs from 'node:fs';
import path from 'node:path';
import { CodeChallengeMethod, JWT, OAuth2Client } from 'google-auth-library';
import { executeStatement } from '@/lib/db';
import { ensureServerEnvLoaded } from '@/lib/env';
import {
  classifyOAuthError,
  GoogleAdsApiError,
} from '@/lib/google-ads/errors';
import {
  decryptSecret,
  encryptSecret,
  generateRandomToken,
  sha256Hex,
} from '@/lib/security/encryption';

export const GOOGLE_ADS_OAUTH_SCOPES = [
  'https://www.googleapis.com/auth/adwords',
  'https://www.googleapis.com/auth/userinfo.email',
];

interface CachedAccessToken {
  accessToken: string;
  expiresAtMs: number;
}

declare global {
  // eslint-disable-next-line no-var
  var __googleAdsAccessTokenCache: Map<string, CachedAccessToken> | undefined;
}

function getTokenCache(): Map<string, CachedAccessToken> {
  if (!globalThis.__googleAdsAccessTokenCache) {
    globalThis.__googleAdsAccessTokenCache = new Map();
  }
  return globalThis.__googleAdsAccessTokenCache;
}

export function getGoogleOAuthConfig() {
  ensureServerEnvLoaded();
  const clientId = (process.env.GOOGLE_CLIENT_ID || '').trim();
  const clientSecret = (process.env.GOOGLE_CLIENT_SECRET || '').trim();
  const vercelHost =
    process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL || '';
  const defaultAppUrl = vercelHost
    ? `https://${vercelHost}`
    : 'http://localhost:3000';
  const appUrl = (
    process.env.NEXT_PUBLIC_APP_URL || defaultAppUrl
  ).replace(/\/+$/, '');
  const redirectUri = (
    process.env.GOOGLE_REDIRECT_URI || `${appUrl}/api/google-ads/callback`
  ).trim();

  if (!clientId || !clientSecret) {
    throw new GoogleAdsApiError({
      statusCode: 500,
      category: 'INVALID_OAUTH_CREDENTIALS',
      message:
        'Google OAuth 2.0 is not configured on the server. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in environment variables.',
    });
  }

  return { clientId, clientSecret, redirectUri, appUrl };
}

export function createGoogleOAuthClient(): OAuth2Client {
  const { clientId, clientSecret, redirectUri } = getGoogleOAuthConfig();
  return new OAuth2Client({
    clientId,
    clientSecret,
    redirectUri,
  });
}

/**
 * Creates a Google OAuth 2.0 authorization URL protected by both CSRF state
 * and PKCE S256 challenge.
 */
export async function buildGoogleAdsAuthorizationFlow(options: {
  userId: number;
  dealerId: number;
  reconnectAccountId?: number | null;
  managerCustomerId?: string | null;
  targetCustomerId?: string | null;
}): Promise<{ authorizationUrl: string; rawState: string }> {
  const oauthClient = createGoogleOAuthClient();
  const rawState = generateRandomToken(32);
  const stateHash = sha256Hex(rawState);

  const pkce = await oauthClient.generateCodeVerifierAsync();
  if (!pkce.codeVerifier || !pkce.codeChallenge) {
    throw new Error('Failed to generate PKCE verifier for Google OAuth 2.0.');
  }

  const encryptedVerifier = encryptSecret(pkce.codeVerifier);
  const expiresAt = new Date(Date.now() + 15 * 60 * 1000)
    .toISOString()
    .slice(0, 19)
    .replace('T', ' ');

  await executeStatement(
    `INSERT INTO oauth_states
      (state_hash, code_verifier_encrypted, user_id, dealer_id, reconnect_account_id, manager_customer_id, target_customer_id, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      stateHash,
      encryptedVerifier,
      options.userId,
      options.dealerId,
      options.reconnectAccountId ?? null,
      options.managerCustomerId ?? null,
      options.targetCustomerId ?? null,
      expiresAt,
    ]
  );

  const authorizationUrl = oauthClient.generateAuthUrl({
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: true,
    scope: GOOGLE_ADS_OAUTH_SCOPES,
    state: rawState,
    code_challenge: pkce.codeChallenge,
    code_challenge_method: CodeChallengeMethod.S256,
  });

  return { authorizationUrl, rawState };
}

/**
 * Exchanges the authorization code + PKCE verifier for an OAuth refresh token
 * and fetches the authorized Google user's email address.
 */
export async function exchangeAuthorizationCodeForTokens(options: {
  code: string;
  codeVerifierEncrypted: string;
}): Promise<{
  refreshToken: string;
  accessToken: string;
  oauthEmail: string | null;
}> {
  const oauthClient = createGoogleOAuthClient();
  const codeVerifier = decryptSecret(options.codeVerifierEncrypted);

  try {
    const { tokens } = await oauthClient.getToken({
      code: options.code,
      codeVerifier,
    });

    if (!tokens.refresh_token) {
      throw new GoogleAdsApiError({
        statusCode: 400,
        category: 'EXPIRED_REFRESH_TOKEN',
        message:
          'Google OAuth did not return a refresh_token. Please revoke previous app consent in your Google Account permissions or re-authorize with consent prompt.',
      });
    }

    const accessToken = tokens.access_token || '';
    let oauthEmail: string | null = null;

    if (accessToken) {
      try {
        const userInfoRes = await fetch(
          'https://www.googleapis.com/oauth2/v2/userinfo',
          {
            headers: { Authorization: `Bearer ${accessToken}` },
          }
        );
        if (userInfoRes.ok) {
          const profile = (await userInfoRes.json()) as { email?: string };
          if (profile.email) {
            oauthEmail = profile.email.trim().toLowerCase();
          }
        }
      } catch {
        // Non-fatal if userinfo email lookup fails
      }
    }

    return {
      refreshToken: tokens.refresh_token,
      accessToken,
      oauthEmail,
    };
  } catch (error) {
    throw classifyOAuthError(error);
  }
}

/**
 * Obtains a valid Google OAuth 2.0 access token from an encrypted refresh token,
 * automatically refreshing expired access tokens and marking the DB account as
 * 'expired' if Google reports `invalid_grant`.
 */
export async function getValidAccessTokenFromEncryptedRefresh(options: {
  refreshTokenEncrypted: string;
  accountId?: number;
  forceRefresh?: boolean;
}): Promise<string> {
  const cacheKey = options.accountId
    ? `acct:${options.accountId}`
    : `hash:${sha256Hex(options.refreshTokenEncrypted)}`;
  const cache = getTokenCache();

  if (!options.forceRefresh) {
    const cached = cache.get(cacheKey);
    if (cached && cached.expiresAtMs - Date.now() > 120_000) {
      return cached.accessToken;
    }
  }

  const refreshToken = decryptSecret(options.refreshTokenEncrypted);
  return getValidAccessTokenFromRawRefresh({
    refreshToken,
    accountId: options.accountId,
    cacheKey,
  });
}

export async function getValidAccessTokenFromRawRefresh(options: {
  refreshToken: string;
  accountId?: number;
  cacheKey?: string;
}): Promise<string> {
  const oauthClient = createGoogleOAuthClient();
  oauthClient.setCredentials({ refresh_token: options.refreshToken });

  try {
    const tokenRes = await oauthClient.getAccessToken();
    const accessToken = tokenRes.token;

    if (!accessToken) {
      throw new GoogleAdsApiError({
        statusCode: 401,
        category: 'EXPIRED_REFRESH_TOKEN',
        message: 'Failed to refresh Google OAuth access token.',
      });
    }

    const expiryMs =
      oauthClient.credentials.expiry_date || Date.now() + 50 * 60 * 1000;
    const key =
      options.cacheKey ||
      (options.accountId
        ? `acct:${options.accountId}`
        : `raw:${sha256Hex(options.refreshToken)}`);

    getTokenCache().set(key, {
      accessToken,
      expiresAtMs: expiryMs,
    });

    return accessToken;
  } catch (error) {
    const classified = classifyOAuthError(error);

    if (
      options.accountId &&
      classified.category === 'EXPIRED_REFRESH_TOKEN'
    ) {
      getTokenCache().delete(`acct:${options.accountId}`);
      await executeStatement(
        `UPDATE google_ads_accounts
         SET connection_status = 'expired',
             last_error_message = ?
         WHERE id = ?`,
        [classified.message.slice(0, 500), options.accountId]
      );
    }

    throw classified;
  }
}

export function evictCachedAccessToken(accountId: number): void {
  getTokenCache().delete(`acct:${accountId}`);
}

export async function revokeGoogleRefreshTokenBestEffort(
  refreshTokenEncrypted: string | null
): Promise<void> {
  if (!refreshTokenEncrypted) return;
  try {
    const refreshToken = decryptSecret(refreshTokenEncrypted);
    const oauthClient = createGoogleOAuthClient();
    await oauthClient.revokeToken(refreshToken);
  } catch {
    // Ignore revoke failure if token was already expired/revoked remotely
  }
}

interface ServiceAccountKeyJson {
  client_email?: string;
  private_key?: string;
}

function loadServiceAccountCredentials(): ServiceAccountKeyJson | null {
  ensureServerEnvLoaded();

  // 1. Inline JSON or Base64-encoded JSON (ideal for Vercel Environment Variables)
  const inlineJson = (process.env.GOOGLE_SERVICE_ACCOUNT_JSON || '').trim();
  if (inlineJson) {
    const candidates = [inlineJson];
    if (!inlineJson.startsWith('{')) {
      try {
        candidates.push(Buffer.from(inlineJson, 'base64').toString('utf8'));
      } catch {
        // Ignore invalid base64
      }
    }
    for (const candidate of candidates) {
      try {
        const parsed = JSON.parse(candidate) as ServiceAccountKeyJson;
        if (parsed.client_email && parsed.private_key) return parsed;
      } catch {
        // Try next format
      }
    }
  }

  // 2. Separate email + private key environment variables (alternative for Vercel UI)
  const envEmail = (process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL || '').trim();
  const envKey = (process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY || '').trim();
  if (envEmail && envKey) {
    return {
      client_email: envEmail,
      private_key: envKey.replace(/^["']|["']$/g, '').replace(/\\n/g, '\n'),
    };
  }

  // 3. Local JSON key file (./service-account.json)
  const configuredPath = (
    process.env.GOOGLE_SERVICE_ACCOUNT_KEY_PATH || './service-account.json'
  ).trim();
  const resolvedPath = path.isAbsolute(configuredPath)
    ? configuredPath
    : path.join(process.cwd(), configuredPath);

  if (!fs.existsSync(resolvedPath)) {
    return null;
  }

  try {
    const raw = fs.readFileSync(resolvedPath, 'utf8');
    const parsed = JSON.parse(raw) as ServiceAccountKeyJson;
    if (parsed.client_email && parsed.private_key) return parsed;
  } catch {
    return null;
  }
  return null;
}

export function hasConfiguredServiceAccount(): boolean {
  return loadServiceAccountCredentials() !== null;
}

/**
 * Mints a server-to-server Google Ads API access token using a Google Cloud
 * Service Account JSON key (no personal Gmail login, OAuth screen, or 2FA phone needed).
 */
export async function getValidServiceAccountAccessToken(
  forceRefresh: boolean = false
): Promise<string> {
  const creds = loadServiceAccountCredentials();
  if (!creds?.client_email || !creds?.private_key) {
    throw new GoogleAdsApiError({
      statusCode: 401,
      category: 'INVALID_OAUTH_CREDENTIALS',
      message:
        'Google Cloud Service Account JSON key is missing or invalid (place service-account.json in the project root or set GOOGLE_SERVICE_ACCOUNT_KEY_PATH).',
    });
  }

  const subject =
    (process.env.GOOGLE_SERVICE_ACCOUNT_SUBJECT || '').trim() || undefined;
  const cacheKey = `sa:${creds.client_email}:${subject || 'direct'}`;
  const cache = getTokenCache();

  if (!forceRefresh) {
    const cached = cache.get(cacheKey);
    if (cached && cached.expiresAtMs - Date.now() > 120_000) {
      return cached.accessToken;
    }
  }

  try {
    const jwtClient = new JWT({
      email: creds.client_email,
      key: creds.private_key.replace(/\\n/g, '\n'),
      scopes: ['https://www.googleapis.com/auth/adwords'],
      subject,
    });
    const tokenRes = await jwtClient.getAccessToken();
    const accessToken = tokenRes.token;
    if (!accessToken) {
      throw new Error('Empty access token returned for service account.');
    }

    cache.set(cacheKey, {
      accessToken,
      expiresAtMs:
        jwtClient.credentials.expiry_date || Date.now() + 50 * 60 * 1000,
    });

    return accessToken;
  } catch (error) {
    const rawMsg = error instanceof Error ? error.message : String(error);
    if (
      rawMsg.toLowerCase().includes('invalid_grant') ||
      rawMsg.toLowerCase().includes('invalid jwt')
    ) {
      throw new GoogleAdsApiError({
        statusCode: 401,
        category: 'INVALID_OAUTH_CREDENTIALS',
        message:
          'Google Cloud rejected the Service Account private key (invalid_grant). Note: Google Cloud automatically disables Service Account keys pushed to GitHub — generate a fresh JSON key in Google Cloud Console -> IAM -> Service Accounts -> ads-sync-bot -> Keys and add it only to Vercel Environment Variables (not GitHub).',
      });
    }
    throw classifyOAuthError(error);
  }
}
