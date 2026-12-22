import fs from 'node:fs';
import path from 'node:path';
import mysql, { type RowDataPacket } from 'mysql2/promise';
import { queryRows } from '@/lib/db';
import { ensureServerEnvLoaded } from '@/lib/env';
import { startServerSideGoogleAdsScheduler } from '@/lib/google-ads/scheduler';
import { syncFromLocalSnapshotIfAvailable } from '@/lib/google-ads/snapshot-importer';
import { encryptSecret, hashPassword } from '@/lib/security/encryption';

const BOOTSTRAP_VERSION = 5;

declare global {
  // eslint-disable-next-line no-var
  var __adsDbBootstrapKey: string | undefined;
  // eslint-disable-next-line no-var
  var __adsDbBootstrapInFlight: Promise<void> | undefined;
}

function buildSlugEmail(accountName: string, customerId: string): string {
  const lower = accountName.toLowerCase();
  if (lower.includes('main street')) return 'mainstreet';
  if (lower.includes('care dental')) return 'caredental';
  if (lower.includes('park row')) return 'parkrow';
  if (lower.includes('bright white')) return 'brightwhite';
  if (lower.includes('bryan')) return 'bryan';
  if (lower.includes('bliss')) return 'bliss';

  const clean = lower.replace(/[^a-z0-9]+/g, '').slice(0, 18);
  return clean || `dealer${customerId.slice(-4)}`;
}

/**
 * Ensures the MySQL database, schema tables, live Google Ads accounts/campaigns/leads,
 * isolated per-dealership tenant records, Super Admin login, per-dealership logins,
 * and background Google Ads scheduler are active with zero manual setup prompts.
 */
export async function ensureDatabaseBootstrapped(): Promise<void> {
  ensureServerEnvLoaded();

  const targetHost = process.env.MYSQL_HOST || '127.0.0.1';
  const targetDb = process.env.MYSQL_DATABASE || 'dealership_ads_analytics';
  const expectedKey = `${BOOTSTRAP_VERSION}|${targetHost}|${targetDb}`;

  if (globalThis.__adsDbBootstrapKey !== expectedKey) {
    if (!globalThis.__adsDbBootstrapInFlight) {
      globalThis.__adsDbBootstrapInFlight = (async () => {
        const host = process.env.MYSQL_HOST || '127.0.0.1';
        const port = Number(process.env.MYSQL_PORT || 3306);
        const user = process.env.MYSQL_USER || 'root';
        const password = (process.env.MYSQL_PASSWORD || '').replace(
          /\\\$/g,
          '$'
        );
        const database =
          process.env.MYSQL_DATABASE || 'dealership_ads_analytics';
        const useSsl = process.env.MYSQL_SSL === 'true';
        const sslConfig = useSsl
          ? {
              minVersion: 'TLSv1.2' as const,
              rejectUnauthorized:
                process.env.MYSQL_SSL_REJECT_UNAUTHORIZED === 'true',
            }
          : undefined;

        if (!/^[a-zA-Z0-9_-]+$/.test(database)) {
          throw new Error(`Invalid MYSQL_DATABASE name: ${database}`);
        }

        // Fast-path readiness check reusing the shared singleton pool (ZERO extra unpooled connections
        // on Vercel cold starts — prevents exhausting Hostinger's 500 max_connections_per_hour limit).
        try {
          const readyRows = await queryRows<RowDataPacket>(
            `SELECT
               (SELECT COUNT(*) FROM users WHERE role = 'super_admin') AS admin_cnt,
               (SELECT COUNT(*) FROM users WHERE role = 'dealer_admin') AS dealer_user_cnt,
               (SELECT COUNT(*) FROM google_ads_accounts WHERE is_manager_account = 0) AS acct_cnt,
               (SELECT COUNT(*) FROM google_ads_leads) AS lead_cnt`
          );
          const r = readyRows?.[0];
          if (
            r &&
            Number(r.admin_cnt) >= 1 &&
            Number(r.dealer_user_cnt) >= 6 &&
            Number(r.acct_cnt) >= 6 &&
            Number(r.lead_cnt) >= 65
          ) {
            globalThis.__adsDbBootstrapKey = expectedKey;
            return;
          }
        } catch (poolErr: unknown) {
          const poolErrCode = (poolErr as { code?: string })?.code || '';
          // Re-throw fatal connectivity / quota errors immediately instead of opening a second connection
          if (
            poolErrCode === 'ER_USER_LIMIT_REACHED' ||
            poolErrCode === 'ER_CON_COUNT_ERROR' ||
            poolErrCode === 'ER_ACCESS_DENIED_ERROR' ||
            poolErrCode === 'ECONNREFUSED' ||
            poolErrCode === 'ETIMEDOUT'
          ) {
            throw poolErr;
          }
          // Otherwise tables or DB do not exist yet; proceed with full schema migration below
        }

        let dbConn: mysql.Connection;
        try {
          // Connect directly to the target database first (works on cloud MySQL where DB is pre-created)
          dbConn = await mysql.createConnection({
            host,
            port,
            user,
            password,
            database,
            multipleStatements: true,
            ssl: sslConfig,
          });
        } catch (connErr: unknown) {
          const errCode = (connErr as { code?: string })?.code;
          if (errCode !== 'ER_BAD_DB_ERROR') {
            throw connErr;
          }
          // Local/self-hosted MySQL where database does not exist yet: create it first
          const rootConn = await mysql.createConnection({
            host,
            port,
            user,
            password,
            ssl: sslConfig,
          });
          try {
            await rootConn.query(
              `CREATE DATABASE IF NOT EXISTS \`${database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
            );
          } finally {
            await rootConn.end();
          }

          dbConn = await mysql.createConnection({
            host,
            port,
            user,
            password,
            database,
            multipleStatements: true,
            ssl: sslConfig,
          });
        }

        try {
          // Fast-path check for Vercel serverless cold starts: if tables & initial accounts/users/leads
          // are already populated in this database, skip re-running DDL and 800-row snapshot imports.
          try {
            const [readyRows] = await dbConn.query<RowDataPacket[]>(
              `SELECT
                 (SELECT COUNT(*) FROM users WHERE role = 'super_admin') AS admin_cnt,
                 (SELECT COUNT(*) FROM users WHERE role = 'dealer_admin') AS dealer_user_cnt,
                 (SELECT COUNT(*) FROM google_ads_accounts WHERE is_manager_account = 0) AS acct_cnt,
                 (SELECT COUNT(*) FROM google_ads_leads) AS lead_cnt`
            );
            const r = readyRows?.[0];
            if (
              r &&
              Number(r.admin_cnt) >= 1 &&
              Number(r.dealer_user_cnt) >= 6 &&
              Number(r.acct_cnt) >= 6 &&
              Number(r.lead_cnt) >= 65
            ) {
              globalThis.__adsDbBootstrapKey = expectedKey;
              return;
            }
          } catch {
            // Tables do not exist yet; proceed with full schema migration & seed below
          }

          const schemaFile = path.join(
            process.cwd(),
            'database',
            'migrations',
            '001_initial_schema.sql'
          );
          if (fs.existsSync(schemaFile)) {
            const sql = fs.readFileSync(schemaFile, 'utf8');
            await dbConn.query(sql);
          }

          // 1. Ensure initial Super Admin user exists
          const rawAdminIdent = (
            process.env.INITIAL_ADMIN_EMAIL || 'ipopidental'
          )
            .trim()
            .toLowerCase();
          const adminEmail = rawAdminIdent.includes('@')
            ? rawAdminIdent.split('@')[0]
            : rawAdminIdent;
          const adminPassword =
            process.env.INITIAL_ADMIN_PASSWORD || 'IpopiAdsAdmin!2026';
          const adminName = (
            process.env.INITIAL_ADMIN_NAME || 'Ipopi Super Admin'
          ).trim();

          if (adminEmail && adminPassword.length >= 8) {
            const [existingAdmin] = await dbConn.query<RowDataPacket[]>(
              `SELECT id FROM users WHERE role = 'super_admin' LIMIT 1`
            );
            if (!existingAdmin || existingAdmin.length === 0) {
              const passwordHash = await hashPassword(adminPassword);
              await dbConn.query(
                `INSERT INTO users (email, full_name, password_hash, role, is_active)
                 VALUES (?, ?, ?, 'super_admin', 1)`,
                [adminEmail, adminName, passwordHash]
              );
            }
          }

          // 2. Auto-import verified Google Ads accounts, campaigns, daily spend, and leads
          //    idempotently so the dashboard works immediately upon login with zero setup prompts
          await syncFromLocalSnapshotIfAvailable({ logSync: false });

          // 3. If GOOGLE_OAUTH_REFRESH_TOKEN is configured in .env.local, encrypt and attach
          //    it automatically to any account missing a stored refresh token
          const envRefreshToken = (
            process.env.GOOGLE_OAUTH_REFRESH_TOKEN || ''
          ).trim();
          if (envRefreshToken.length > 15) {
            const encryptedEnvToken = encryptSecret(envRefreshToken);
            await dbConn.query(
              `UPDATE google_ads_accounts
               SET refresh_token_encrypted = ?,
                   connection_status = 'connected'
               WHERE refresh_token_encrypted IS NULL`,
              [encryptedEnvToken]
            );
          }

          // 4. Isolate grouped MCC client accounts so each clinic/dealership is its own
          //    isolated tenant in `dealers` (enabling strict per-dealership user logins)
          const [groupedDealers] = await dbConn.query<RowDataPacket[]>(
            `SELECT dealer_id, COUNT(*) AS acct_cnt
             FROM google_ads_accounts
             WHERE is_manager_account = 0
             GROUP BY dealer_id
             HAVING COUNT(*) > 1`
          );

          for (const grp of groupedDealers) {
            const oldDealerId = Number(grp.dealer_id);
            const [accountsToSplit] = await dbConn.query<RowDataPacket[]>(
              `SELECT id, customer_id, account_name, currency_code, timezone
               FROM google_ads_accounts
               WHERE dealer_id = ? AND is_manager_account = 0
               ORDER BY id ASC`,
              [oldDealerId]
            );

            for (const acct of accountsToSplit) {
              const cid = String(acct.customer_id);
              const dCode = `DLR-${cid}`;
              const [existingD] = await dbConn.query<RowDataPacket[]>(
                `SELECT id FROM dealers WHERE dealer_code = ? LIMIT 1`,
                [dCode]
              );

              let dedicatedDealerId: number;
              if (existingD && existingD.length > 0) {
                dedicatedDealerId = Number(existingD[0].id);
                await dbConn.query(
                  `UPDATE dealers SET is_active = 1, dealer_name = ? WHERE id = ?`,
                  [String(acct.account_name).slice(0, 191), dedicatedDealerId]
                );
              } else {
                const [insD] = await dbConn.query<mysql.ResultSetHeader>(
                  `INSERT INTO dealers (dealer_code, dealer_name, timezone, currency_code, is_active)
                   VALUES (?, ?, ?, ?, 1)`,
                  [
                    dCode,
                    String(acct.account_name).slice(0, 191),
                    String(acct.timezone || 'America/Chicago'),
                    String(acct.currency_code || 'USD'),
                  ]
                );
                dedicatedDealerId = Number(insD.insertId);
              }

              await dbConn.query(
                `UPDATE google_ads_accounts SET dealer_id = ? WHERE id = ?`,
                [dedicatedDealerId, Number(acct.id)]
              );
              await dbConn.query(
                `UPDATE google_ads_leads SET dealer_id = ? WHERE account_id = ?`,
                [dedicatedDealerId, Number(acct.id)]
              );
            }

            const [remRows] = await dbConn.query<RowDataPacket[]>(
              `SELECT COUNT(*) AS cnt FROM google_ads_accounts WHERE dealer_id = ?`,
              [oldDealerId]
            );
            if (Number(remRows?.[0]?.cnt || 0) === 0) {
              await dbConn.query(
                `UPDATE dealers SET is_active = 0 WHERE id = ?`,
                [oldDealerId]
              );
            }
          }

          // 5. Provision a dedicated Dealership Login user for any active dealership
          //    that does not yet have an assigned dealership user login
          const [activeDealers] = await dbConn.query<RowDataPacket[]>(
            `SELECT d.id, d.dealer_name, ga.customer_id
             FROM dealers d
             LEFT JOIN google_ads_accounts ga
               ON ga.dealer_id = d.id AND ga.is_manager_account = 0
             WHERE d.is_active = 1`
          );

          const defaultDealerPasswordHash = await hashPassword('Dealer@2026');

          for (const d of activeDealers) {
            const dId = Number(d.id);
            const [assignedUsers] = await dbConn.query<RowDataPacket[]>(
              `SELECT user_id FROM user_dealer_access WHERE dealer_id = ? LIMIT 1`,
              [dId]
            );
            if (assignedUsers && assignedUsers.length > 0) continue;

            const email = buildSlugEmail(
              String(d.dealer_name),
              String(d.customer_id || dId)
            );

            const [existingUserByEmail] = await dbConn.query<RowDataPacket[]>(
              `SELECT id FROM users WHERE email = ? LIMIT 1`,
              [email]
            );

            let targetUserId: number;
            if (existingUserByEmail && existingUserByEmail.length > 0) {
              targetUserId = Number(existingUserByEmail[0].id);
            } else {
              const [insU] = await dbConn.query<mysql.ResultSetHeader>(
                `INSERT INTO users (email, full_name, password_hash, role, is_active)
                 VALUES (?, ?, ?, 'dealer_admin', 1)`,
                [
                  email,
                  String(d.dealer_name).slice(0, 191),
                  defaultDealerPasswordHash,
                ]
              );
              targetUserId = Number(insU.insertId);
            }

            await dbConn.query(
              `INSERT IGNORE INTO user_dealer_access (user_id, dealer_id)
               VALUES (?, ?)`,
              [targetUserId, dId]
            );
          }

          globalThis.__adsDbBootstrapKey = expectedKey;
        } finally {
          await dbConn.end();
        }
      })().finally(() => {
        globalThis.__adsDbBootstrapInFlight = undefined;
      });
    }

    await globalThis.__adsDbBootstrapInFlight;
  }

  startServerSideGoogleAdsScheduler();
}
