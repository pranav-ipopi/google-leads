import { executeStatement } from '@/lib/db';

const FCM_TOKENS_SCHEMA_VERSION = 1;

declare global {
  // eslint-disable-next-line no-var
  var __fcmTokensSchemaVersion: number | undefined;
  // eslint-disable-next-line no-var
  var __fcmTokensSchemaPromise: Promise<void> | undefined;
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
