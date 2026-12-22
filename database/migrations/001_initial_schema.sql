-- =============================================================================
-- Migration 001: Multi-Dealership Google Ads & Meta Ads Analytics Schema
-- Engine: InnoDB | Charset: utf8mb4 | Collation: utf8mb4_unicode_ci
-- =============================================================================

CREATE TABLE IF NOT EXISTS dealers (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  dealer_code VARCHAR(64) NOT NULL,
  dealer_name VARCHAR(191) NOT NULL,
  brand VARCHAR(100) NULL,
  city VARCHAR(100) NULL,
  timezone VARCHAR(64) NOT NULL DEFAULT 'UTC',
  currency_code CHAR(3) NOT NULL DEFAULT 'USD',
  website_domain VARCHAR(255) NULL,
  webhook_api_key_hash VARCHAR(128) NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_dealers_code (dealer_code),
  KEY idx_dealers_active (is_active)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- -----------------------------------------------------------------------------
-- Role-Based Access Control (RBAC) Users & Sessions
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS users (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  email VARCHAR(191) NOT NULL,
  full_name VARCHAR(191) NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  role ENUM('super_admin', 'dealer_admin', 'analyst', 'viewer') NOT NULL DEFAULT 'viewer',
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  last_login_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_users_email (email),
  KEY idx_users_role (role)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS user_dealer_access (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id BIGINT UNSIGNED NOT NULL,
  dealer_id BIGINT UNSIGNED NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_user_dealer (user_id, dealer_id),
  KEY idx_uda_dealer (dealer_id),
  CONSTRAINT fk_uda_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT fk_uda_dealer FOREIGN KEY (dealer_id) REFERENCES dealers (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS user_sessions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id BIGINT UNSIGNED NOT NULL,
  session_token_hash CHAR(64) NOT NULL,
  ip_address VARCHAR(64) NULL,
  user_agent VARCHAR(512) NULL,
  expires_at DATETIME NOT NULL,
  revoked_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_session_token_hash (session_token_hash),
  KEY idx_sessions_user_expires (user_id, expires_at),
  CONSTRAINT fk_sessions_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- -----------------------------------------------------------------------------
-- Google OAuth 2.0 CSRF & PKCE State Store
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS oauth_states (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  state_hash CHAR(64) NOT NULL,
  code_verifier_encrypted TEXT NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  dealer_id BIGINT UNSIGNED NOT NULL,
  reconnect_account_id BIGINT UNSIGNED NULL,
  manager_customer_id VARCHAR(32) NULL,
  target_customer_id VARCHAR(32) NULL,
  expires_at DATETIME NOT NULL,
  consumed_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_oauth_state_hash (state_hash),
  KEY idx_oauth_state_expires (expires_at),
  CONSTRAINT fk_oauth_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT fk_oauth_dealer FOREIGN KEY (dealer_id) REFERENCES dealers (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- -----------------------------------------------------------------------------
-- Temporary OAuth Discovery Sessions (for MCC Multi-Account Selection)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS oauth_discovery_sessions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  session_key_hash CHAR(64) NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  dealer_id BIGINT UNSIGNED NOT NULL,
  oauth_email VARCHAR(191) NULL,
  refresh_token_encrypted TEXT NOT NULL,
  discovered_accounts_json JSON NOT NULL,
  expires_at DATETIME NOT NULL,
  consumed_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_discovery_key_hash (session_key_hash),
  CONSTRAINT fk_discovery_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT fk_discovery_dealer FOREIGN KEY (dealer_id) REFERENCES dealers (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- =============================================================================
-- Section 8 Required Google Ads Tables
-- =============================================================================

-- 1. google_ads_accounts
CREATE TABLE IF NOT EXISTS google_ads_accounts (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  dealer_id BIGINT UNSIGNED NOT NULL,
  customer_id VARCHAR(32) NOT NULL,
  manager_customer_id VARCHAR(32) NULL,
  is_manager_account TINYINT(1) NOT NULL DEFAULT 0,
  account_name VARCHAR(255) NOT NULL,
  currency_code CHAR(3) NOT NULL DEFAULT 'USD',
  timezone VARCHAR(64) NOT NULL DEFAULT 'UTC',
  refresh_token_encrypted TEXT NULL,
  oauth_email VARCHAR(191) NULL,
  webhook_secret_encrypted TEXT NULL,
  connection_status ENUM('connected', 'disconnected', 'expired', 'error') NOT NULL DEFAULT 'connected',
  last_error_message VARCHAR(500) NULL,
  last_synced_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_google_ads_dealer_customer (dealer_id, customer_id),
  KEY idx_ga_accounts_customer (customer_id),
  KEY idx_ga_accounts_status (connection_status),
  CONSTRAINT fk_ga_accounts_dealer FOREIGN KEY (dealer_id) REFERENCES dealers (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 2. google_ads_campaigns
CREATE TABLE IF NOT EXISTS google_ads_campaigns (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  account_id BIGINT UNSIGNED NOT NULL,
  campaign_id VARCHAR(64) NOT NULL,
  campaign_name VARCHAR(255) NOT NULL,
  campaign_type VARCHAR(64) NOT NULL,
  advertising_channel VARCHAR(64) NULL,
  campaign_status VARCHAR(32) NOT NULL,
  bidding_strategy VARCHAR(64) NULL,
  daily_budget DECIMAL(18, 4) NOT NULL DEFAULT 0.0000,
  start_date DATE NULL,
  end_date DATE NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_ga_account_campaign (account_id, campaign_id),
  KEY idx_ga_campaigns_status (account_id, campaign_status),
  KEY idx_ga_campaigns_type (account_id, campaign_type),
  KEY idx_ga_campaigns_cid (campaign_id),
  CONSTRAINT fk_ga_campaigns_account FOREIGN KEY (account_id) REFERENCES google_ads_accounts (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 3. google_ads_daily_reports
CREATE TABLE IF NOT EXISTS google_ads_daily_reports (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  account_id BIGINT UNSIGNED NOT NULL,
  campaign_id VARCHAR(64) NOT NULL,
  report_date DATE NOT NULL,
  impressions BIGINT UNSIGNED NOT NULL DEFAULT 0,
  clicks BIGINT UNSIGNED NOT NULL DEFAULT 0,
  ctr DECIMAL(10, 6) NOT NULL DEFAULT 0.000000,
  average_cpc DECIMAL(18, 4) NOT NULL DEFAULT 0.0000,
  spend DECIMAL(18, 4) NOT NULL DEFAULT 0.0000,
  conversions DECIMAL(18, 4) NOT NULL DEFAULT 0.0000,
  conversion_value DECIMAL(18, 4) NOT NULL DEFAULT 0.0000,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_ga_daily_report (account_id, campaign_id, report_date),
  KEY idx_ga_daily_account_date (account_id, report_date),
  KEY idx_ga_daily_date (report_date),
  KEY idx_ga_daily_campaign_date (campaign_id, report_date),
  CONSTRAINT fk_ga_daily_account FOREIGN KEY (account_id) REFERENCES google_ads_accounts (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 4. google_ads_leads
CREATE TABLE IF NOT EXISTS google_ads_leads (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  account_id BIGINT UNSIGNED NULL,
  dealer_id BIGINT UNSIGNED NOT NULL,
  campaign_id VARCHAR(64) NULL,
  campaign_name VARCHAR(255) NULL,
  external_lead_id VARCHAR(191) NULL,
  lead_form_id VARCHAR(64) NULL,
  lead_form_name VARCHAR(255) NULL,
  customer_name VARCHAR(191) NULL,
  phone VARCHAR(64) NULL,
  email VARCHAR(191) NULL,
  vehicle VARCHAR(191) NULL,
  gclid VARCHAR(255) NULL,
  gbraid VARCHAR(255) NULL,
  wbraid VARCHAR(255) NULL,
  campaign_source VARCHAR(191) NULL,
  landing_page VARCHAR(1024) NULL,
  lead_source ENUM('google_lead_form', 'website_form') NOT NULL,
  lead_status VARCHAR(64) NOT NULL DEFAULT 'New',
  consent_granted TINYINT(1) NOT NULL DEFAULT 0,
  ad_tracking_consent TINYINT(1) NOT NULL DEFAULT 0,
  consent_timestamp DATETIME NULL,
  dedupe_fingerprint CHAR(64) NOT NULL,
  raw_custom_fields JSON NULL,
  notes TEXT NULL,
  last_remark TEXT NULL,
  is_new_patient VARCHAR(8) NULL,
  is_scheduled VARCHAR(8) NULL,
  next_follow_up_date DATE NULL,
  remark_updated_at DATETIME NULL,
  submitted_at DATETIME NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_ga_leads_fingerprint (dedupe_fingerprint),
  UNIQUE KEY uq_ga_leads_external_id (external_lead_id),
  KEY idx_ga_leads_dealer_date (dealer_id, submitted_at),
  KEY idx_ga_leads_account_date (account_id, submitted_at),
  KEY idx_ga_leads_campaign (campaign_id),
  KEY idx_ga_leads_status (lead_status),
  KEY idx_ga_leads_phone (phone),
  KEY idx_ga_leads_name (customer_name),
  CONSTRAINT fk_ga_leads_account FOREIGN KEY (account_id) REFERENCES google_ads_accounts (id) ON DELETE SET NULL,
  CONSTRAINT fk_ga_leads_dealer FOREIGN KEY (dealer_id) REFERENCES dealers (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS google_ads_lead_remarks (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  lead_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NULL,
  author_name VARCHAR(191) NULL,
  status_to VARCHAR(64) NOT NULL,
  is_new_patient VARCHAR(8) NULL,
  is_scheduled VARCHAR(8) NULL,
  remark TEXT NOT NULL,
  next_follow_up_date DATE NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_lead_remarks_lead_created (lead_id, created_at),
  CONSTRAINT fk_lead_remarks_lead FOREIGN KEY (lead_id) REFERENCES google_ads_leads (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 5. google_ads_sync_logs
CREATE TABLE IF NOT EXISTS google_ads_sync_logs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  account_id BIGINT UNSIGNED NULL,
  sync_type ENUM('full', 'incremental', 'historical', 'campaigns', 'daily_reports', 'lead_forms', 'webhook') NOT NULL,
  sync_status ENUM('running', 'completed', 'partial', 'failed', 'rate_limited') NOT NULL,
  records_processed INT UNSIGNED NOT NULL DEFAULT 0,
  error_message TEXT NULL,
  started_at DATETIME NOT NULL,
  completed_at DATETIME NULL,
  PRIMARY KEY (id),
  KEY idx_ga_sync_account_started (account_id, started_at),
  KEY idx_ga_sync_status (sync_status, started_at),
  CONSTRAINT fk_ga_sync_account FOREIGN KEY (account_id) REFERENCES google_ads_accounts (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- =============================================================================
-- Section 12 Meta Ads Partner Tables (for Combined Platform Analytics)
-- =============================================================================
CREATE TABLE IF NOT EXISTS meta_ads_accounts (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  dealer_id BIGINT UNSIGNED NOT NULL,
  ad_account_id VARCHAR(64) NOT NULL,
  account_name VARCHAR(255) NOT NULL,
  currency_code CHAR(3) NOT NULL DEFAULT 'USD',
  timezone VARCHAR(64) NOT NULL DEFAULT 'UTC',
  access_token_encrypted TEXT NULL,
  connection_status ENUM('connected', 'disconnected', 'expired', 'error') NOT NULL DEFAULT 'connected',
  last_synced_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_meta_dealer_account (dealer_id, ad_account_id),
  CONSTRAINT fk_meta_accounts_dealer FOREIGN KEY (dealer_id) REFERENCES dealers (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS meta_ads_campaigns (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  account_id BIGINT UNSIGNED NOT NULL,
  campaign_id VARCHAR(64) NOT NULL,
  campaign_name VARCHAR(255) NOT NULL,
  objective VARCHAR(64) NOT NULL DEFAULT 'OUTCOME_LEADS',
  campaign_status VARCHAR(32) NOT NULL DEFAULT 'ACTIVE',
  daily_budget DECIMAL(18, 4) NOT NULL DEFAULT 0.0000,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_meta_account_campaign (account_id, campaign_id),
  CONSTRAINT fk_meta_campaigns_account FOREIGN KEY (account_id) REFERENCES meta_ads_accounts (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS meta_ads_daily_reports (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  account_id BIGINT UNSIGNED NOT NULL,
  campaign_id VARCHAR(64) NOT NULL,
  report_date DATE NOT NULL,
  impressions BIGINT UNSIGNED NOT NULL DEFAULT 0,
  clicks BIGINT UNSIGNED NOT NULL DEFAULT 0,
  ctr DECIMAL(10, 6) NOT NULL DEFAULT 0.000000,
  average_cpc DECIMAL(18, 4) NOT NULL DEFAULT 0.0000,
  spend DECIMAL(18, 4) NOT NULL DEFAULT 0.0000,
  results DECIMAL(18, 4) NOT NULL DEFAULT 0.0000,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_meta_daily_report (account_id, campaign_id, report_date),
  KEY idx_meta_daily_account_date (account_id, report_date),
  CONSTRAINT fk_meta_daily_account FOREIGN KEY (account_id) REFERENCES meta_ads_accounts (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS meta_ads_leads (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  account_id BIGINT UNSIGNED NULL,
  dealer_id BIGINT UNSIGNED NOT NULL,
  campaign_id VARCHAR(64) NULL,
  external_lead_id VARCHAR(191) NULL,
  customer_name VARCHAR(191) NULL,
  phone VARCHAR(64) NULL,
  email VARCHAR(191) NULL,
  vehicle VARCHAR(191) NULL,
  lead_source ENUM('meta_instant_form', 'website_form') NOT NULL DEFAULT 'meta_instant_form',
  lead_status ENUM('New', 'Contacted', 'Qualified', 'Converted', 'Lost') NOT NULL DEFAULT 'New',
  submitted_at DATETIME NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_meta_external_lead (external_lead_id),
  KEY idx_meta_leads_dealer_date (dealer_id, submitted_at),
  CONSTRAINT fk_meta_leads_account FOREIGN KEY (account_id) REFERENCES meta_ads_accounts (id) ON DELETE SET NULL,
  CONSTRAINT fk_meta_leads_dealer FOREIGN KEY (dealer_id) REFERENCES dealers (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
