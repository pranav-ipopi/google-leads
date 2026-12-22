import mysql, {
  type Pool,
  type PoolConnection,
  type ResultSetHeader,
  type RowDataPacket,
} from 'mysql2/promise';
import { ensureServerEnvLoaded } from '@/lib/env';

declare global {
  // eslint-disable-next-line no-var
  var __adsAnalyticsMysqlPool: Pool | undefined;
  // eslint-disable-next-line no-var
  var __adsAnalyticsMysqlPoolSig: string | undefined;
}

function getPoolSignature(): string {
  const pw = process.env.MYSQL_PASSWORD || '';
  return [
    process.env.MYSQL_HOST || '127.0.0.1',
    process.env.MYSQL_PORT || '3306',
    process.env.MYSQL_USER || 'root',
    process.env.MYSQL_DATABASE || 'dealership_ads_analytics',
    process.env.MYSQL_SSL || 'false',
    String(pw.length),
  ].join('|');
}

function buildPoolConfig(): mysql.PoolOptions {
  ensureServerEnvLoaded();
  const host = process.env.MYSQL_HOST || '127.0.0.1';
  const port = Number(process.env.MYSQL_PORT || 3306);
  const user = process.env.MYSQL_USER || 'root';
  const password = (process.env.MYSQL_PASSWORD || '').replace(/\\\$/g, '$');
  const database = process.env.MYSQL_DATABASE || 'dealership_ads_analytics';
  const isServerless = Boolean(process.env.VERCEL);
  const requestedLimit = Number(
    process.env.MYSQL_CONNECTION_LIMIT || (isServerless ? 1 : 3)
  );
  // Keep 1 persistent connection per Vercel Lambda (and <=3 locally) with a 5-min idle timeout
  // so shared MySQL hosts (e.g. Hostinger's 500 max_connections_per_hour limit) reuse connections instead of reopening them.
  const connectionLimit = isServerless
    ? 1
    : Math.max(1, Math.min(5, requestedLimit || 3));
  const useSsl = process.env.MYSQL_SSL === 'true';
  const sslConfig = useSsl
    ? {
        minVersion: 'TLSv1.2' as const,
        rejectUnauthorized:
          process.env.MYSQL_SSL_REJECT_UNAUTHORIZED === 'true',
      }
    : undefined;

  return {
    host,
    port,
    user,
    password,
    database,
    waitForConnections: true,
    connectionLimit,
    maxIdle: connectionLimit,
    idleTimeout: 300_000,
    connectTimeout: 15000,
    queueLimit: 0,
    enableKeepAlive: true,
    keepAliveInitialDelay: 10000,
    dateStrings: true,
    decimalNumbers: true,
    timezone: 'Z',
    ssl: sslConfig,
  };
}

export function getDbPool(): Pool {
  ensureServerEnvLoaded();
  const sig = getPoolSignature();
  if (
    !globalThis.__adsAnalyticsMysqlPool ||
    globalThis.__adsAnalyticsMysqlPoolSig !== sig
  ) {
    const prevPool = globalThis.__adsAnalyticsMysqlPool;
    globalThis.__adsAnalyticsMysqlPool = mysql.createPool(buildPoolConfig());
    globalThis.__adsAnalyticsMysqlPoolSig = sig;
    if (prevPool) {
      void prevPool.end().catch(() => {});
    }
  }
  return globalThis.__adsAnalyticsMysqlPool;
}

export async function queryRows<T extends RowDataPacket = RowDataPacket>(
  sql: string,
  params: unknown[] = [],
  conn?: PoolConnection
): Promise<T[]> {
  const executor = conn ?? getDbPool();
  const [rows] = await executor.query<T[]>(sql, params);
  return rows;
}

export async function queryOne<T extends RowDataPacket = RowDataPacket>(
  sql: string,
  params: unknown[] = [],
  conn?: PoolConnection
): Promise<T | null> {
  const rows = await queryRows<T>(sql, params, conn);
  return rows.length > 0 ? rows[0] : null;
}

export async function executeStatement(
  sql: string,
  params: unknown[] = [],
  conn?: PoolConnection
): Promise<ResultSetHeader> {
  const executor = conn ?? getDbPool();
  const [result] = await executor.query<ResultSetHeader>(sql, params);
  return result;
}

export async function withTransaction<T>(
  fn: (conn: PoolConnection) => Promise<T>
): Promise<T> {
  const pool = getDbPool();
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const result = await fn(conn);
    await conn.commit();
    return result;
  } catch (error) {
    try {
      await conn.rollback();
    } catch {
      // Ignore rollback secondary errors
    }
    throw error;
  } finally {
    conn.release();
  }
}
