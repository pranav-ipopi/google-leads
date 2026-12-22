import type { RowDataPacket } from 'mysql2/promise';
import { executeStatement, queryRows } from '@/lib/db';
import type { LeadStatus } from '@/types/ads';

export const LEAD_CRM_STATUSES: LeadStatus[] = [
  'Scheduled',
  'Not Scheduled',
  'No Status',
];

export function normalizeLeadScheduleStatus(
  isScheduled: unknown,
  _rawStatus?: unknown
): 'Scheduled' | 'Not Scheduled' | 'No Status' {
  if (isScheduled === 'Yes') {
    return 'Scheduled';
  }
  if (isScheduled === 'No') {
    return 'Not Scheduled';
  }
  return 'No Status';
}

const LEAD_REMARKS_SCHEMA_VERSION = 4;

declare global {
  // eslint-disable-next-line no-var
  var __leadRemarksSchemaVersion: number | undefined;
  // eslint-disable-next-line no-var
  var __leadRemarksSchemaPromise: Promise<void> | undefined;
}

/**
 * Automatically ensures `google_ads_lead_remarks` table and CRM remark columns
 * (`last_remark`, `is_new_patient`, `is_scheduled`, `next_follow_up_date`, `remark_updated_at`,
 * and flexible `lead_status` VARCHAR) exist on local and cloud MySQL databases.
 */
export async function ensureLeadRemarksSchema(): Promise<void> {
  if (globalThis.__leadRemarksSchemaVersion === LEAD_REMARKS_SCHEMA_VERSION) {
    return;
  }

  if (!globalThis.__leadRemarksSchemaPromise) {
    globalThis.__leadRemarksSchemaPromise = (async () => {
      await executeStatement(
        `CREATE TABLE IF NOT EXISTS google_ads_lead_remarks (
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
         ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
      );

      // 1. Check & upgrade `google_ads_leads` columns
      const leadCols = await queryRows<RowDataPacket>(
        `SELECT COLUMN_NAME, DATA_TYPE
         FROM INFORMATION_SCHEMA.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME = 'google_ads_leads'`
      );

      const leadColMap = new Map<string, string>();
      for (const c of leadCols) {
        leadColMap.set(
          String(c.COLUMN_NAME).toLowerCase(),
          String(c.DATA_TYPE).toLowerCase()
        );
      }

      const leadAlterParts: string[] = [];
      if (leadColMap.get('lead_status') === 'enum') {
        leadAlterParts.push(
          `MODIFY COLUMN lead_status VARCHAR(64) NOT NULL DEFAULT 'No Status'`
        );
      }
      if (!leadColMap.has('last_remark')) {
        leadAlterParts.push(`ADD COLUMN last_remark TEXT NULL AFTER notes`);
      }
      if (!leadColMap.has('is_new_patient')) {
        leadAlterParts.push(`ADD COLUMN is_new_patient VARCHAR(8) NULL`);
      }
      if (!leadColMap.has('is_scheduled')) {
        leadAlterParts.push(`ADD COLUMN is_scheduled VARCHAR(8) NULL`);
      }
      if (!leadColMap.has('next_follow_up_date')) {
        leadAlterParts.push(`ADD COLUMN next_follow_up_date DATE NULL`);
      }
      if (!leadColMap.has('remark_updated_at')) {
        leadAlterParts.push(`ADD COLUMN remark_updated_at DATETIME NULL`);
      }

      if (leadAlterParts.length > 0) {
        await executeStatement(
          `ALTER TABLE google_ads_leads ${leadAlterParts.join(', ')}`
        );
      }

      // 2. Check & upgrade `google_ads_lead_remarks` columns (if table was created by v1)
      const remarkCols = await queryRows<RowDataPacket>(
        `SELECT COLUMN_NAME
         FROM INFORMATION_SCHEMA.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME = 'google_ads_lead_remarks'`
      );
      const remarkColSet = new Set<string>(
        remarkCols.map((c) => String(c.COLUMN_NAME).toLowerCase())
      );

      const remarkAlterParts: string[] = [];
      if (!remarkColSet.has('is_new_patient')) {
        remarkAlterParts.push(
          `ADD COLUMN is_new_patient VARCHAR(8) NULL AFTER status_to`
        );
      }
      if (!remarkColSet.has('is_scheduled')) {
        remarkAlterParts.push(`ADD COLUMN is_scheduled VARCHAR(8) NULL`);
      }

      if (remarkAlterParts.length > 0) {
        await executeStatement(
          `ALTER TABLE google_ads_lead_remarks ${remarkAlterParts.join(', ')}`
        );
      }

      // 3. Normalize lead_status strictly to 'Scheduled', 'Not Scheduled', or 'No Status' (when nothing is updated)
      await executeStatement(
        `UPDATE google_ads_leads
         SET lead_status = CASE
           WHEN is_scheduled = 'Yes' THEN 'Scheduled'
           WHEN is_scheduled = 'No' THEN 'Not Scheduled'
           ELSE 'No Status'
         END
         WHERE lead_status NOT IN ('Scheduled', 'Not Scheduled', 'No Status')
            OR (is_scheduled = 'Yes' AND lead_status <> 'Scheduled')
            OR (is_scheduled = 'No' AND lead_status <> 'Not Scheduled')
            OR ((is_scheduled IS NULL OR is_scheduled = '') AND lead_status <> 'No Status')`
      );

      await executeStatement(
        `UPDATE google_ads_lead_remarks
         SET status_to = CASE
           WHEN is_scheduled = 'Yes' THEN 'Scheduled'
           WHEN is_scheduled = 'No' THEN 'Not Scheduled'
           ELSE 'No Status'
         END
         WHERE status_to NOT IN ('Scheduled', 'Not Scheduled', 'No Status')
            OR (is_scheduled = 'Yes' AND status_to <> 'Scheduled')
            OR (is_scheduled = 'No' AND status_to <> 'Not Scheduled')
            OR ((is_scheduled IS NULL OR is_scheduled = '') AND status_to <> 'No Status')`
      );

      globalThis.__leadRemarksSchemaVersion = LEAD_REMARKS_SCHEMA_VERSION;
    })().finally(() => {
      globalThis.__leadRemarksSchemaPromise = undefined;
    });
  }

  await globalThis.__leadRemarksSchemaPromise;
}
