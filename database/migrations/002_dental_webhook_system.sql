-- =============================================================================
-- Migration 002: Central Dental Website Webhook Integration System
-- Engine: InnoDB | Charset: utf8mb4 | Collation: utf8mb4_unicode_ci
-- Scope: Restricted strictly to dental-based clinic websites
-- =============================================================================

-- 1. websites: Registered external CodeIgniter 4 dental clinic websites
CREATE TABLE IF NOT EXISTS websites (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  dealer_id BIGINT UNSIGNED NULL,
  website_name VARCHAR(191) NOT NULL,
  website_id VARCHAR(64) NOT NULL,
  website_url VARCHAR(500) NOT NULL,
  site_category ENUM('dental') NOT NULL DEFAULT 'dental',
  framework VARCHAR(64) NOT NULL DEFAULT 'CodeIgniter 4',
  database_type VARCHAR(64) NOT NULL DEFAULT 'MySQL',
  api_key_hash CHAR(64) NOT NULL,
  api_key_prefix VARCHAR(24) NOT NULL,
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 2. leads: Centrally ingested leads from external dental websites
CREATE TABLE IF NOT EXISTS leads (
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 3. webhook_events: Idempotent event store with (website_id, event_id) duplicate protection
CREATE TABLE IF NOT EXISTS webhook_events (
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 4. webhook_logs: Immutable delivery & retry audit log (never stores API keys)
CREATE TABLE IF NOT EXISTS webhook_logs (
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
