import { cookies, headers } from 'next/headers';
import type { NextRequest } from 'next/server';
import type { RowDataPacket } from 'mysql2/promise';
import { ensureDatabaseBootstrapped } from '@/lib/bootstrap';
import { executeStatement, queryOne, queryRows } from '@/lib/db';
import { ensureServerEnvLoaded } from '@/lib/env';
import {
  generateRandomToken,
  sha256Hex,
  timingSafeCompare,
} from '@/lib/security/encryption';
import { ApiError } from '@/lib/security/validation';
import type { AuthenticatedUser, UserRole } from '@/types/ads';

export const SESSION_COOKIE_NAME = 'ads_analytics_session';
export const OAUTH_CSRF_COOKIE_NAME = 'google_ads_oauth_csrf';
const SESSION_TTL_DAYS = 7;

declare global {
  // eslint-disable-next-line no-var
  var __adsUsernamesMigrated: boolean | undefined;
}

/**
 * Converts legacy email-style user identifiers (e.g. "mainstreet@ipopi.com")
 * in `users.email` into clean plain usernames (e.g. "mainstreet") idempotently.
 */
export async function ensureUsernameLoginsMigrated(): Promise<void> {
  if (globalThis.__adsUsernamesMigrated) return;
  try {
    const legacyRows = await queryRows<RowDataPacket>(
      `SELECT id, email FROM users WHERE email LIKE '%@%' ORDER BY id ASC`
    );
    for (const row of legacyRows) {
      const uid = Number(row.id);
      const raw = String(row.email || '').trim().toLowerCase();
      const prefix = raw
        .split('@')[0]
        .replace(/[^a-z0-9._-]/g, '')
        .slice(0, 100);
      if (prefix.length < 2) continue;

      const conflict = await queryOne<RowDataPacket>(
        `SELECT id FROM users WHERE LOWER(email) = ? AND id <> ? LIMIT 1`,
        [prefix, uid]
      );
      const nextUsername = conflict ? `${prefix}${uid}` : prefix;
      await executeStatement(`UPDATE users SET email = ? WHERE id = ?`, [
        nextUsername,
        uid,
      ]);
    }
    globalThis.__adsUsernamesMigrated = true;
  } catch {
    // Non-fatal: login query still supports matching both full value and @-prefix
  }
}

interface SessionJoinRow extends RowDataPacket {
  user_id: number;
  email: string;
  full_name: string;
  role: UserRole;
  is_active: number;
}

interface DealerAccessRow extends RowDataPacket {
  dealer_id: number;
}

export async function createUserSession(options: {
  userId: number;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<{ rawToken: string; expiresAt: Date }> {
  const rawToken = generateRandomToken(32);
  const tokenHash = sha256Hex(rawToken);
  const expiresAt = new Date(Date.now() + SESSION_TTL_DAYS * 24 * 60 * 60 * 1000);
  const expiresMysql = expiresAt.toISOString().slice(0, 19).replace('T', ' ');

  await executeStatement(
    `INSERT INTO user_sessions (user_id, session_token_hash, ip_address, user_agent, expires_at)
     VALUES (?, ?, ?, ?, ?)`,
    [
      options.userId,
      tokenHash,
      options.ipAddress?.slice(0, 64) ?? null,
      options.userAgent?.slice(0, 512) ?? null,
      expiresMysql,
    ]
  );

  await executeStatement(
    `UPDATE users SET last_login_at = UTC_TIMESTAMP() WHERE id = ?`,
    [options.userId]
  );

  return { rawToken, expiresAt };
}

async function extractRequestAuthToken(): Promise<string | null> {
  try {
    const headerStore = await headers();
    const authHeader = (headerStore.get('authorization') || '').trim();
    if (/^Bearer\s+/i.test(authHeader)) {
      const bearer = authHeader.replace(/^Bearer\s+/i, '').trim();
      if (bearer) return bearer;
    }
    const altHeader = (headerStore.get('x-auth-token') || '').trim();
    if (altHeader) return altHeader;
  } catch {
    // Ignore header access errors outside request context
  }

  const cookieStore = await cookies();
  return cookieStore.get(SESSION_COOKIE_NAME)?.value || null;
}

export async function revokeCurrentSession(): Promise<void> {
  const rawToken = await extractRequestAuthToken();
  if (rawToken) {
    const tokenHash = sha256Hex(rawToken);
    await executeStatement(
      `UPDATE user_sessions SET revoked_at = UTC_TIMESTAMP() WHERE session_token_hash = ?`,
      [tokenHash]
    );
  }
}

export async function getCurrentUser(): Promise<AuthenticatedUser | null> {
  try {
    ensureServerEnvLoaded();
    await ensureDatabaseBootstrapped();
    await ensureUsernameLoginsMigrated();

    const rawToken = await extractRequestAuthToken();
    if (!rawToken) {
      return null;
    }

    const tokenHash = sha256Hex(rawToken);
    const row = await queryOne<SessionJoinRow>(
      `SELECT u.id AS user_id, u.email, u.full_name, u.role, u.is_active
       FROM user_sessions s
       INNER JOIN users u ON u.id = s.user_id
       WHERE s.session_token_hash = ?
         AND s.revoked_at IS NULL
         AND s.expires_at > UTC_TIMESTAMP()
         AND u.is_active = 1
       LIMIT 1`,
      [tokenHash]
    );

    if (!row) {
      return null;
    }

    let dealerIds: number[] = [];
    if (row.role !== 'super_admin') {
      const accessRows = await queryRows<DealerAccessRow>(
        `SELECT uda.dealer_id
         FROM user_dealer_access uda
         INNER JOIN dealers d ON d.id = uda.dealer_id
         WHERE uda.user_id = ? AND d.is_active = 1`,
        [row.user_id]
      );
      dealerIds = accessRows.map((r) => Number(r.dealer_id));
    }

    return {
      id: Number(row.user_id),
      email: row.email,
      fullName: row.full_name,
      role: row.role,
      dealerIds,
    };
  } catch {
    return null;
  }
}

export function canAccessDealer(
  user: AuthenticatedUser,
  dealerId: number
): boolean {
  if (user.role === 'super_admin') return true;
  return user.dealerIds.includes(Number(dealerId));
}

export async function requireAuth(options?: {
  roles?: UserRole[];
  dealerId?: number;
}): Promise<AuthenticatedUser> {
  const user = await getCurrentUser();
  if (!user) {
    throw new ApiError(
      401,
      'UNAUTHORIZED',
      'Authentication required. Please sign in to continue.'
    );
  }

  if (options?.roles && !options.roles.includes(user.role)) {
    throw new ApiError(
      403,
      'FORBIDDEN_ROLE',
      `Insufficient permissions. Required role: ${options.roles.join(' or ')}.`
    );
  }

  if (
    options?.dealerId !== undefined &&
    !canAccessDealer(user, options.dealerId)
  ) {
    throw new ApiError(
      403,
      'FORBIDDEN_DEALER',
      'You do not have permission to access this dealership account.'
    );
  }

  return user;
}

/**
 * Builds a parameterized SQL WHERE fragment enforcing dealership RBAC visibility.
 */
export function buildDealerAccessFilter(
  user: AuthenticatedUser,
  dealerIdColumn: string,
  requestedDealerId?: number
): { sql: string; params: unknown[] } {
  if (requestedDealerId !== undefined) {
    if (!canAccessDealer(user, requestedDealerId)) {
      throw new ApiError(
        403,
        'FORBIDDEN_DEALER',
        'You do not have permission to access the requested dealership.'
      );
    }
    return {
      sql: `${dealerIdColumn} = ?`,
      params: [requestedDealerId],
    };
  }

  if (user.role === 'super_admin') {
    return { sql: '1 = 1', params: [] };
  }

  if (user.dealerIds.length === 0) {
    return { sql: '1 = 0', params: [] };
  }

  return {
    sql: `${dealerIdColumn} IN (?)`,
    params: [user.dealerIds],
  };
}

/**
 * Authorizes either a server-side cron job (Authorization: Bearer <CRON_SECRET>)
 * or an authenticated admin user.
 */
export async function requireCronOrAdmin(
  request: NextRequest
): Promise<{ actor: 'cron' | 'user'; user?: AuthenticatedUser }> {
  const authHeader = request.headers.get('authorization') || '';
  const cronSecret = (process.env.CRON_SECRET || '').trim();

  if (/^Bearer\s+/i.test(authHeader) && cronSecret.length >= 16) {
    const providedToken = authHeader.replace(/^Bearer\s+/i, '').trim();
    if (timingSafeCompare(providedToken, cronSecret)) {
      return { actor: 'cron' };
    }
    // Otherwise fall through so standard user login Bearer tokens work seamlessly via requireAuth()
  }

  const user = await requireAuth({ roles: ['super_admin', 'dealer_admin'] });
  return { actor: 'user', user };
}

/**
 * Validates a dealership's website lead intake API key (X-Dealer-Api-Key).
 */
export async function verifyDealerApiKey(
  dealerId: number,
  providedKey: string | null
): Promise<boolean> {
  if (!providedKey) return false;
  const row = await queryOne<RowDataPacket>(
    `SELECT webhook_api_key_hash FROM dealers WHERE id = ? AND is_active = 1 LIMIT 1`,
    [dealerId]
  );
  if (!row || !row.webhook_api_key_hash) return false;
  const incomingHash = sha256Hex(providedKey.trim());
  return timingSafeCompare(incomingHash, String(row.webhook_api_key_hash));
}
