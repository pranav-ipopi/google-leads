import type { RowDataPacket } from 'mysql2/promise';
import { executeStatement, queryOne } from '@/lib/db';
import { sha256Hex } from '@/lib/security/encryption';
import { ApiError } from '@/lib/security/validation';

const FCM_TOKENS_SCHEMA_VERSION = 1;
const ALLOWED_PLATFORMS = new Set(['android', 'ios', 'web']);

declare global {
  // eslint-disable-next-line no-var
  var __fcmTokensSchemaVersion: number | undefined;
  // eslint-disable-next-line no-var
  var __fcmTokensSchemaPromise: Promise<void> | undefined;
}

export type FcmPlatform = 'android' | 'ios' | 'web';

export interface SavedFcmTokenPublic {
  id: number;
  userId: number;
  dealerId: number | null;
  tokenMasked: string;
  platform: FcmPlatform;
  deviceId: string | null;
  deviceName: string | null;
  isActive: boolean;
  lastSeenAt: string;
}

/**
 * Ensures the `fcm_tokens` table exists idempotently on MySQL.
 * Ready to connect to Firebase Cloud Messaging (Admin SDK) once
 * service-account credentials are configured.
 */
export async function ensureFcmTokensSchema(): Promise<void> {
  if (globalThis.__fcmTokensSchemaVersion === FCM_TOKENS_SCHEMA_VERSION) {
    return;
  }

  if (!globalThis.__fcmTokensSchemaPromise) {
    globalThis.__fcmTokensSchemaPromise = (async () => {
      await executeStatement(
        `CREATE TABLE IF NOT EXISTS fcm_tokens (
           id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
           user_id BIGINT UNSIGNED NOT NULL,
           dealer_id BIGINT UNSIGNED NULL,
           token_hash CHAR(64) NOT NULL,
           fcm_token TEXT NOT NULL,
           platform ENUM('android', 'ios', 'web') NOT NULL DEFAULT 'web',
           device_id VARCHAR(191) NULL,
           device_name VARCHAR(191) NULL,
           is_active TINYINT(1) NOT NULL DEFAULT 1,
           last_seen_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
           created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
           updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
           PRIMARY KEY (id),
           UNIQUE KEY uq_fcm_token_hash (token_hash),
           KEY idx_fcm_user_active (user_id, is_active),
           KEY idx_fcm_dealer_active (dealer_id, is_active)
         ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
      );
      globalThis.__fcmTokensSchemaVersion = FCM_TOKENS_SCHEMA_VERSION;
    })().catch((err) => {
      globalThis.__fcmTokensSchemaPromise = undefined;
      throw err;
    });
  }

  await globalThis.__fcmTokensSchemaPromise;
}

export function maskFcmToken(token: string): string {
  const clean = token.trim();
  if (clean.length <= 12) return '••••';
  return `${clean.slice(0, 8)}••••${clean.slice(-4)}`;
}

export function isFcmPushConfigured(): boolean {
  return Boolean(
    process.env.FIREBASE_PROJECT_ID &&
      process.env.FIREBASE_CLIENT_EMAIL &&
      process.env.FIREBASE_PRIVATE_KEY
  );
}

export function normalizeFcmPlatform(raw: unknown): FcmPlatform {
  const value = String(raw || 'web').trim().toLowerCase();
  if (!ALLOWED_PLATFORMS.has(value)) {
    throw new ApiError(
      400,
      'INVALID_PLATFORM',
      "Platform must be one of: 'android', 'ios', or 'web'."
    );
  }
  return value as FcmPlatform;
}

export function validateFcmTokenString(raw: unknown): string {
  const token = typeof raw === 'string' ? raw.trim() : '';
  if (token.length < 10 || token.length > 4096) {
    throw new ApiError(
      400,
      'INVALID_FCM_TOKEN',
      'Provide a valid fcmToken string (10 to 4096 characters).'
    );
  }
  return token;
}

/**
 * Registers or refreshes an FCM device token for an authenticated user.
 */
export async function upsertFcmTokenForUser(params: {
  userId: number;
  role: string;
  userDealerIds: number[];
  fcmToken: string;
  platform?: FcmPlatform;
  deviceId?: string | null;
  deviceName?: string | null;
  requestedDealerId?: number | null;
}): Promise<SavedFcmTokenPublic | null> {
  await ensureFcmTokensSchema();

  const platform = params.platform ?? 'web';
  const deviceId = params.deviceId
    ? String(params.deviceId).trim().slice(0, 191)
    : null;
  const deviceName = params.deviceName
    ? String(params.deviceName).trim().slice(0, 191)
    : null;

  let resolvedDealerId: number | null = null;
  if (params.requestedDealerId !== undefined && params.requestedDealerId !== null) {
    const reqId = Number(params.requestedDealerId);
    if (!Number.isInteger(reqId) || reqId <= 0) {
      throw new ApiError(
        400,
        'INVALID_DEALER_ID',
        'dealerId must be a positive integer.'
      );
    }
    if (
      params.role !== 'super_admin' &&
      !params.userDealerIds.includes(reqId)
    ) {
      throw new ApiError(
        403,
        'FORBIDDEN_DEALER',
        'You do not have access to register tokens for this client.'
      );
    }
    resolvedDealerId = reqId;
  } else if (params.role !== 'super_admin' && params.userDealerIds.length > 0) {
    resolvedDealerId = Number(params.userDealerIds[0]);
  }

  const tokenHash = sha256Hex(params.fcmToken);

  await executeStatement(
    `INSERT INTO fcm_tokens
       (user_id, dealer_id, token_hash, fcm_token, platform, device_id, device_name, is_active, last_seen_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, UTC_TIMESTAMP(), UTC_TIMESTAMP())
     ON DUPLICATE KEY UPDATE
       user_id = VALUES(user_id),
       dealer_id = COALESCE(VALUES(dealer_id), dealer_id),
       fcm_token = VALUES(fcm_token),
       platform = VALUES(platform),
       device_id = COALESCE(VALUES(device_id), device_id),
       device_name = COALESCE(VALUES(device_name), device_name),
       is_active = 1,
       last_seen_at = UTC_TIMESTAMP()`,
    [
      params.userId,
      resolvedDealerId,
      tokenHash,
      params.fcmToken,
      platform,
      deviceId,
      deviceName,
    ]
  );

  const saved = await queryOne<RowDataPacket>(
    `SELECT id, user_id, dealer_id, fcm_token, platform, device_id, device_name, is_active, last_seen_at
     FROM fcm_tokens
     WHERE token_hash = ?
     LIMIT 1`,
    [tokenHash]
  );

  if (!saved) return null;

  return {
    id: Number(saved.id),
    userId: Number(saved.user_id),
    dealerId: saved.dealer_id ? Number(saved.dealer_id) : null,
    tokenMasked: maskFcmToken(String(saved.fcm_token || '')),
    platform: String(saved.platform || platform) as FcmPlatform,
    deviceId: saved.device_id ? String(saved.device_id) : null,
    deviceName: saved.device_name ? String(saved.device_name) : null,
    isActive: Boolean(saved.is_active),
    lastSeenAt: String(saved.last_seen_at),
  };
}
