import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import mysql from 'mysql2/promise';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');

function loadEnvFiles() {
  for (const fileName of ['.env.local', '.env']) {
    const filePath = path.join(projectRoot, fileName);
    if (!fs.existsSync(filePath)) continue;
    const raw = fs.readFileSync(filePath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx === -1) continue;
      const key = trimmed.slice(0, eqIdx).trim();
      let value = trimmed.slice(eqIdx + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      if (process.env[key] === undefined) {
        process.env[key] = value;
      }
    }
  }
}

function hashPasswordScrypt(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derivedKey = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${derivedKey}`;
}

async function runMigrations() {
  loadEnvFiles();

  const host = process.env.MYSQL_HOST || '127.0.0.1';
  const port = Number(process.env.MYSQL_PORT || 3306);
  const user = process.env.MYSQL_USER || 'root';
  const password = (process.env.MYSQL_PASSWORD || '').replace(/\\\$/g, '$');
  const database = process.env.MYSQL_DATABASE || 'dealership_ads_analytics';
  const useSsl = process.env.MYSQL_SSL === 'true';
  const sslConfig = useSsl
    ? {
        minVersion: 'TLSv1.2',
        rejectUnauthorized:
          process.env.MYSQL_SSL_REJECT_UNAUTHORIZED === 'true',
      }
    : undefined;

  if (!/^[a-zA-Z0-9_-]+$/.test(database)) {
    throw new Error(
      `Invalid MYSQL_DATABASE identifier "${database}". Use alphanumeric characters and underscores.`
    );
  }

  console.log(`[db:migrate] Connecting to MySQL at ${host}:${port}...`);

  let conn;
  try {
    conn = await mysql.createConnection({
      host,
      port,
      user,
      password,
      database,
      multipleStatements: true,
      ssl: sslConfig,
    });
  } catch (connErr) {
    if (connErr && connErr.code !== 'ER_BAD_DB_ERROR') {
      throw connErr;
    }
    const bootstrapConn = await mysql.createConnection({
      host,
      port,
      user,
      password,
      ssl: sslConfig,
    });
    try {
      await bootstrapConn.query(
        `CREATE DATABASE IF NOT EXISTS \`${database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
      );
    } finally {
      await bootstrapConn.end();
    }
    conn = await mysql.createConnection({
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
    await conn.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        id INT UNSIGNED NOT NULL AUTO_INCREMENT,
        filename VARCHAR(255) NOT NULL,
        applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY uq_migration_filename (filename)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    const migrationsDir = path.join(projectRoot, 'database', 'migrations');
    const files = fs
      .readdirSync(migrationsDir)
      .filter((f) => f.endsWith('.sql'))
      .sort();

    for (const file of files) {
      const [existing] = await conn.execute(
        'SELECT id FROM schema_migrations WHERE filename = ? LIMIT 1',
        [file]
      );

      if (Array.isArray(existing) && existing.length > 0) {
        console.log(`[db:migrate] Skipping already applied migration: ${file}`);
        continue;
      }

      console.log(`[db:migrate] Applying migration: ${file}`);
      const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
      await conn.query(sql);
      await conn.execute(
        'INSERT INTO schema_migrations (filename) VALUES (?)',
        [file]
      );
      console.log(`[db:migrate] Applied ${file} successfully.`);
    }

    // Bootstrap initial super_admin user if configured via env and no users exist yet
    const adminEmail = (process.env.INITIAL_ADMIN_EMAIL || '').trim().toLowerCase();
    const adminPassword = process.env.INITIAL_ADMIN_PASSWORD || '';
    const adminName = (process.env.INITIAL_ADMIN_NAME || 'Platform Administrator').trim();

    const [userCountRows] = await conn.query('SELECT COUNT(*) AS cnt FROM users');
    const userCount = Number(userCountRows?.[0]?.cnt || 0);

    if (userCount === 0) {
      if (adminEmail && adminPassword.length >= 8) {
        const passwordHash = hashPasswordScrypt(adminPassword);
        await conn.execute(
          `INSERT INTO users (email, full_name, password_hash, role, is_active)
           VALUES (?, ?, ?, 'super_admin', 1)`,
          [adminEmail, adminName, passwordHash]
        );
        console.log(`[db:migrate] Created bootstrap super_admin user: ${adminEmail}`);
      } else {
        console.warn(
          '[db:migrate] Notice: No users exist yet. Set INITIAL_ADMIN_EMAIL and INITIAL_ADMIN_PASSWORD (>= 8 chars) in .env.local and re-run `npm run db:migrate` to create your initial super_admin user.'
        );
      }
    }

    console.log('[db:migrate] All database migrations completed.');
  } finally {
    await conn.end();
  }
}

runMigrations().catch((err) => {
  console.error('[db:migrate] Migration failed:', err.message || err);
  process.exit(1);
});
