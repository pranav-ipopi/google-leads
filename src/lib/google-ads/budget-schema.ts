import type { RowDataPacket } from 'mysql2/promise';
import { executeStatement, queryRows } from '@/lib/db';

const MONTHLY_BUDGET_SCHEMA_VERSION = 2;

declare global {
  // eslint-disable-next-line no-var
  var __monthlyBudgetSchemaVersion: number | undefined;
  // eslint-disable-next-line no-var
  var __monthlyBudgetSchemaPromise: Promise<void> | undefined;
}

/**
 * Ensures Google Ads Billing tables (`google_ads_billing_profiles`,
 * `google_ads_billing_transactions`, `google_ads_monthly_budgets`) and
 * `google_ads_campaigns.total_budget` exist idempotently on local & cloud MySQL.
 */
export async function ensureMonthlyBudgetSchema(): Promise<void> {
  if (
    globalThis.__monthlyBudgetSchemaVersion === MONTHLY_BUDGET_SCHEMA_VERSION
  ) {
    return;
  }

  if (!globalThis.__monthlyBudgetSchemaPromise) {
    globalThis.__monthlyBudgetSchemaPromise = (async () => {
      await executeStatement(
        `CREATE TABLE IF NOT EXISTS google_ads_monthly_budgets (
           id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
           dealer_id BIGINT UNSIGNED NOT NULL,
           account_id BIGINT UNSIGNED NOT NULL,
           budget_month CHAR(7) NOT NULL,
           budget_amount DECIMAL(18, 4) NOT NULL DEFAULT 0.0000,
           currency_code CHAR(3) NOT NULL DEFAULT 'USD',
           budget_source ENUM('google_account_budget', 'manual_override') NOT NULL DEFAULT 'google_account_budget',
           notes VARCHAR(255) NULL,
           updated_by_user_id BIGINT UNSIGNED NULL,
           created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
           updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
           PRIMARY KEY (id),
           UNIQUE KEY uq_monthly_budget_account_month (account_id, budget_month),
           KEY idx_monthly_budget_dealer_month (dealer_id, budget_month)
         ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
      );

      await executeStatement(
        `CREATE TABLE IF NOT EXISTS google_ads_billing_profiles (
           account_id BIGINT UNSIGNED NOT NULL,
           dealer_id BIGINT UNSIGNED NOT NULL,
           billing_setup_id VARCHAR(64) NULL,
           billing_status VARCHAR(32) NOT NULL DEFAULT 'APPROVED',
           payments_account_id VARCHAR(64) NULL,
           payments_account_name VARCHAR(191) NULL,
           payments_profile_id VARCHAR(64) NULL,
           payments_profile_name VARCHAR(191) NULL,
           spending_limit_type VARCHAR(32) NOT NULL DEFAULT 'INFINITE',
           active_spending_limit DECIMAL(18, 4) NOT NULL DEFAULT 0.0000,
           amount_served DECIMAL(18, 4) NOT NULL DEFAULT 0.0000,
           total_adjustments DECIMAL(18, 4) NOT NULL DEFAULT 0.0000,
           currency_code CHAR(3) NOT NULL DEFAULT 'USD',
           last_billing_synced_at DATETIME NULL,
           updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
           PRIMARY KEY (account_id),
           KEY idx_billing_profile_dealer (dealer_id)
         ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
      );

      await executeStatement(
        `CREATE TABLE IF NOT EXISTS google_ads_billing_transactions (
           id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
           dealer_id BIGINT UNSIGNED NOT NULL,
           account_id BIGINT UNSIGNED NOT NULL,
           transaction_date DATE NOT NULL,
           transaction_type ENUM('payment', 'account_budget_order', 'credit_adjustment', 'invoice') NOT NULL DEFAULT 'payment',
           amount DECIMAL(18, 4) NOT NULL DEFAULT 0.0000,
           currency_code CHAR(3) NOT NULL DEFAULT 'USD',
           description VARCHAR(255) NOT NULL,
           external_ref VARCHAR(191) NULL,
           source ENUM('google_ads_api', 'billing_csv_import', 'manual_entry') NOT NULL DEFAULT 'google_ads_api',
           dedupe_hash CHAR(64) NOT NULL,
           created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
           PRIMARY KEY (id),
           UNIQUE KEY uq_billing_tx_dedupe (dedupe_hash),
           KEY idx_billing_tx_account_date (account_id, transaction_date),
           KEY idx_billing_tx_dealer_date (dealer_id, transaction_date)
         ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
      );

      const campCols = await queryRows<RowDataPacket>(
        `SELECT COLUMN_NAME
         FROM INFORMATION_SCHEMA.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME = 'google_ads_campaigns'`
      );
      const colSet = new Set(
        campCols.map((c) => String(c.COLUMN_NAME).toLowerCase())
      );

      if (!colSet.has('total_budget')) {
        await executeStatement(
          `ALTER TABLE google_ads_campaigns
           ADD COLUMN total_budget DECIMAL(18, 4) NOT NULL DEFAULT 0.0000 AFTER daily_budget`
        );
      }

      globalThis.__monthlyBudgetSchemaVersion = MONTHLY_BUDGET_SCHEMA_VERSION;
    })().finally(() => {
      globalThis.__monthlyBudgetSchemaPromise = undefined;
    });
  }

  await globalThis.__monthlyBudgetSchemaPromise;
}
