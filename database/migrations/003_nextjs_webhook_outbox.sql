-- =============================================================================
-- Migration 003: Pure Next.js Webhook Outbox Retry Queue & Framework Default
-- Engine: InnoDB | Charset: utf8mb4 | Collation: utf8mb4_unicode_ci
-- =============================================================================

ALTER TABLE websites
  MODIFY COLUMN framework VARCHAR(64) NOT NULL DEFAULT 'Next.js';

UPDATE websites
  SET framework = 'Next.js'
  WHERE framework = 'CodeIgniter 4';

CREATE TABLE IF NOT EXISTS webhook_outbox_queue (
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
