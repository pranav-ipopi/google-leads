import type { RowDataPacket } from 'mysql2/promise';
import { executeStatement, queryRows } from '@/lib/db';

const WEBHOOK_SCHEMA_VERSION = 3;

declare global {
  // eslint-disable-next-line no-var
  var __dentalWebhookSchemaVersion: number | undefined;
  // eslint-disable-next-line no-var
  var __dentalWebhookSchemaPromise: Promise<void> | undefined;
}

/**
 * Idempotently ensures the pure Next.js central dental webhook tables
 * (`websites`, `leads`, `webhook_events`, `webhook_logs`, and `webhook_outbox_queue`)
 * exist on both local and serverless MySQL instances.
 */
export async function ensureWebhookSystemSchema(): Promise<void> {
  if (globalThis.__dentalWebhookSchemaVersion === WEBHOOK_SCHEMA_VERSION) {
    return;
  }

  if (!globalThis.__dentalWebhookSchemaPromise) {
    globalThis.__dentalWebhookSchemaPromise = (async () => {
      await executeStatement(
        `CREATE TABLE IF NOT EXISTS websites (
           id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
           dealer_id BIGINT UNSIGNED NULL,
           website_name VARCHAR(191) NOT NULL,
           website_id VARCHAR(64) NOT NULL,
           website_url VARCHAR(500) NOT NULL,
           site_category ENUM('dental') NOT NULL DEFAULT 'dental',
           framework VARCHAR(64) NOT NULL DEFAULT 'Next.js',
           database_type VARCHAR(64) NOT NULL DEFAULT 'MySQL',
           api_key_hash CHAR(64) NOT NULL,
           api_key_prefix VARCHAR(24) NOT NULL,
           api_key_encrypted TEXT NULL,
           supported_events JSON NULL,
           field_mapping JSON NULL,
           status ENUM('active', 'inactive') NOT NULL DEFAULT 'active',
           last_webhook_received DATETIME NULL,
           created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
           updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
           PRIMARY KEY (id),
           UNIQUE KEY uq_websites_website_id (website_id),
           KEY idx_websites_status (status),
           KEY idx_websites_dealer (dealer_id),
           CONSTRAINT fk_websites_dealer FOREIGN KEY (dealer_id) REFERENCES dealers (id) ON DELETE SET NULL
         ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
      );

      const websiteCols = await queryRows<RowDataPacket>(
        `SELECT COLUMN_NAME
         FROM INFORMATION_SCHEMA.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME = 'websites'`
      );
      const colSet = new Set(
        websiteCols.map((c) => String(c.COLUMN_NAME).toLowerCase())
      );
      if (!colSet.has('api_key_encrypted')) {
        await executeStatement(
          `ALTER TABLE websites ADD COLUMN api_key_encrypted TEXT NULL AFTER api_key_prefix`
        );
      }

      await executeStatement(
        `CREATE TABLE IF NOT EXISTS leads (
           id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
           website_id VARCHAR(64) NOT NULL,
           dealer_id BIGINT UNSIGNED NULL,
           event_id VARCHAR(191) NULL,
           local_lead_id VARCHAR(128) NOT NULL,
           customer_name VARCHAR(191) NOT NULL,
           phone VARCHAR(64) NOT NULL,
           email VARCHAR(191) NULL,
           model VARCHAR(191) NULL,
           location VARCHAR(191) NULL,
           source VARCHAR(128) NOT NULL DEFAULT 'Website',
           raw_data JSON NULL,
           event_created_at DATETIME NULL,
           received_at DATETIME NOT NULL,
           created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
           PRIMARY KEY (id),
           UNIQUE KEY uq_leads_website_local_lead (website_id, local_lead_id),
           KEY idx_leads_website_received (website_id, received_at),
           KEY idx_leads_dealer_received (dealer_id, received_at),
           KEY idx_leads_phone (phone),
           CONSTRAINT fk_webhook_leads_website FOREIGN KEY (website_id) REFERENCES websites (website_id) ON DELETE CASCADE ON UPDATE CASCADE,
           CONSTRAINT fk_webhook_leads_dealer FOREIGN KEY (dealer_id) REFERENCES dealers (id) ON DELETE SET NULL
         ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
      );

      await executeStatement(
        `CREATE TABLE IF NOT EXISTS webhook_events (
           id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
           event_id VARCHAR(191) NOT NULL,
           website_id VARCHAR(64) NOT NULL,
           event_type VARCHAR(64) NOT NULL,
           payload JSON NOT NULL,
           processing_status ENUM('pending', 'processed', 'duplicate', 'failed') NOT NULL DEFAULT 'pending',
           error_message VARCHAR(1000) NULL,
           retry_count INT UNSIGNED NOT NULL DEFAULT 0,
           received_at DATETIME NOT NULL,
           processed_at DATETIME NULL,
           PRIMARY KEY (id),
           UNIQUE KEY uq_webhook_events_site_event (website_id, event_id),
           KEY idx_webhook_events_status_received (processing_status, received_at),
           KEY idx_webhook_events_website_received (website_id, received_at),
           CONSTRAINT fk_webhook_events_website FOREIGN KEY (website_id) REFERENCES websites (website_id) ON DELETE CASCADE ON UPDATE CASCADE
         ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
      );

      await executeStatement(
        `CREATE TABLE IF NOT EXISTS webhook_logs (
           id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
           website_id VARCHAR(64) NOT NULL,
           event_id VARCHAR(191) NULL,
           event_type VARCHAR(64) NULL,
           request_status ENUM('success', 'duplicate', 'failed', 'rejected', 'retried') NOT NULL,
           response_code SMALLINT UNSIGNED NOT NULL,
           processing_time_ms INT UNSIGNED NULL,
           ip_address VARCHAR(64) NULL,
           payload_snapshot JSON NULL,
           error_message VARCHAR(1000) NULL,
           created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
           PRIMARY KEY (id),
           KEY idx_webhook_logs_website_created (website_id, created_at),
           KEY idx_webhook_logs_status_created (request_status, created_at),
           KEY idx_webhook_logs_event (website_id, event_id)
         ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
      );

      await executeStatement(
        `CREATE TABLE IF NOT EXISTS webhook_outbox_queue (
           id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
           event_id VARCHAR(191) NOT NULL,
           website_id VARCHAR(64) NOT NULL,
           target_url VARCHAR(500) NOT NULL,
           event_type VARCHAR(64) NOT NULL DEFAULT 'new_lead',
           local_lead_id VARCHAR(128) NOT NULL,
           payload_json JSON NOT NULL,
           status ENUM('pending', 'delivered', 'failed', 'permanently_failed') NOT NULL DEFAULT 'pending',
           attempt_count INT UNSIGNED NOT NULL DEFAULT 0,
           last_response_code SMALLINT UNSIGNED NULL,
           last_error VARCHAR(1000) NULL,
           next_retry_at DATETIME NULL,
           delivered_at DATETIME NULL,
           created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
           updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
           PRIMARY KEY (id),
           UNIQUE KEY uq_nextjs_outbox_event_id (event_id),
           KEY idx_nextjs_outbox_status_retry (status, next_retry_at),
           KEY idx_nextjs_outbox_website (website_id, created_at)
         ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
      );

      globalThis.__dentalWebhookSchemaVersion = WEBHOOK_SCHEMA_VERSION;
    })().finally(() => {
      globalThis.__dentalWebhookSchemaPromise = undefined;
    });
  }

  await globalThis.__dentalWebhookSchemaPromise;
}
