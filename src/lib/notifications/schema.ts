import type { PoolConnection } from 'mysql2/promise';
import { executeStatement } from '@/lib/db';

const NOTIFICATION_SCHEMA_VERSION = 1;

declare global {
  // eslint-disable-next-line no-var
  var __clientNotificationsSchemaVersion: number | undefined;
  // eslint-disable-next-line no-var
  var __clientNotificationsSchemaPromise: Promise<void> | undefined;
}

/**
 * Ensures the `client_notifications` table exists idempotently on MySQL
 * (works seamlessly across local dev and Vercel serverless).
 */
export async function ensureClientNotificationsSchema(): Promise<void> {
  if (
    globalThis.__clientNotificationsSchemaVersion ===
    NOTIFICATION_SCHEMA_VERSION
  ) {
    return;
  }

  if (!globalThis.__clientNotificationsSchemaPromise) {
    globalThis.__clientNotificationsSchemaPromise = (async () => {
      await executeStatement(
        `CREATE TABLE IF NOT EXISTS client_notifications (
           id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
           dealer_id BIGINT UNSIGNED NULL,
           website_id VARCHAR(64) NULL,
           source_type VARCHAR(32) NOT NULL DEFAULT 'website_form',
           reference_key VARCHAR(191) NOT NULL,
           title VARCHAR(255) NOT NULL,
           message VARCHAR(500) NOT NULL,
           customer_name VARCHAR(191) NULL,
           phone VARCHAR(64) NULL,
           action_url VARCHAR(255) NOT NULL DEFAULT '/dashboard/form-reports',
           is_read TINYINT(1) NOT NULL DEFAULT 0,
           read_at DATETIME NULL,
           created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
           PRIMARY KEY (id),
           UNIQUE KEY uq_client_notif_ref (reference_key),
           KEY idx_client_notif_dealer_read (dealer_id, is_read, id),
           KEY idx_client_notif_created (created_at)
         ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
      );
      globalThis.__clientNotificationsSchemaVersion =
        NOTIFICATION_SCHEMA_VERSION;
    })().catch((err) => {
      globalThis.__clientNotificationsSchemaPromise = undefined;
      throw err;
    });
  }

  await globalThis.__clientNotificationsSchemaPromise;
}

export interface CreateClientNotificationParams {
  dealerId: number | null;
  websiteId?: string | null;
  sourceType: 'website_form' | 'google_lead';
  referenceKey: string;
  title: string;
  message: string;
  customerName?: string | null;
  phone?: string | null;
  actionUrl?: string;
}

/**
 * Inserts a client-scoped real-time notification idempotently.
 * Fault-isolated so notification failures never interrupt lead ingestion.
 */
export async function createClientNotification(
  params: CreateClientNotificationParams,
  conn?: PoolConnection
): Promise<void> {
  try {
    await ensureClientNotificationsSchema();
    const actionUrl =
      params.actionUrl ||
      (params.sourceType === 'website_form'
        ? '/dashboard/form-reports'
        : '/dashboard/leads');

    await executeStatement(
      `INSERT INTO client_notifications
         (dealer_id, website_id, source_type, reference_key, title, message, customer_name, phone, action_url, is_read, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, UTC_TIMESTAMP())
       ON DUPLICATE KEY UPDATE id = id`,
      [
        params.dealerId ? Number(params.dealerId) : null,
        params.websiteId ? params.websiteId.slice(0, 64) : null,
        params.sourceType,
        params.referenceKey.slice(0, 191),
        params.title.slice(0, 255),
        params.message.slice(0, 500),
        params.customerName ? params.customerName.slice(0, 191) : null,
        params.phone ? params.phone.slice(0, 64) : null,
        actionUrl.slice(0, 255),
      ],
      conn
    );
  } catch {
    // Auxiliary notification should never fail primary lead capture
  }
}
