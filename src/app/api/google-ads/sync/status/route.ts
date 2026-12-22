import { NextRequest, NextResponse } from 'next/server';
import type { RowDataPacket } from 'mysql2/promise';
import { queryRows } from '@/lib/db';
import { formatCustomerId } from '@/lib/format';
import { getRateLimiterSnapshot } from '@/lib/google-ads/rate-limiter';
import { getServerSchedulerStatus } from '@/lib/google-ads/scheduler';
import {
  buildDealerAccessFilter,
  requireAuth,
} from '@/lib/security/auth';
import {
  handleApiError,
  parseOptionalPositiveInt,
} from '@/lib/security/validation';
import type { SyncLogRow, SyncStatus, SyncType } from '@/types/ads';

/**
 * GET /api/google-ads/sync/status
 * Returns recent `google_ads_sync_logs`, active running sync count,
 * server-side scheduler status, and Google Ads API quota rate-limiter telemetry.
 */
export async function GET(request: NextRequest) {
  try {
    const user = await requireAuth();
    const sp = request.nextUrl.searchParams;
    const dealerId = parseOptionalPositiveInt(sp.get('dealerId'), 'dealerId');
    const accountId = parseOptionalPositiveInt(sp.get('accountId'), 'accountId');
    const limit = Math.min(100, Math.max(5, Number(sp.get('limit') || 30)));

    const scope = buildDealerAccessFilter(user, 'ga.dealer_id', dealerId);
    const params: unknown[] = [...scope.params];
    let acctClause = '';
    if (accountId !== undefined) {
      acctClause = 'AND sl.account_id = ?';
      params.push(accountId);
    }

    const rows = await queryRows<RowDataPacket>(
      `SELECT
         sl.id,
         sl.account_id,
         ga.account_name,
         ga.customer_id,
         sl.sync_type,
         sl.sync_status,
         sl.records_processed,
         sl.error_message,
         sl.started_at,
         sl.completed_at
       FROM google_ads_sync_logs sl
       INNER JOIN google_ads_accounts ga ON ga.id = sl.account_id
       WHERE ${scope.sql}
         ${acctClause}
       ORDER BY sl.started_at DESC, sl.id DESC
       LIMIT ?`,
      [...params, limit]
    );

    const logs: SyncLogRow[] = rows.map((r) => ({
      id: Number(r.id),
      accountId: r.account_id ? Number(r.account_id) : null,
      accountName: r.account_name ? String(r.account_name) : null,
      customerId: r.customer_id
        ? formatCustomerId(String(r.customer_id))
        : null,
      syncType: r.sync_type as SyncType,
      syncStatus: r.sync_status as SyncStatus,
      recordsProcessed: Number(r.records_processed || 0),
      errorMessage: r.error_message ? String(r.error_message) : null,
      startedAt: String(r.started_at),
      completedAt: r.completed_at ? String(r.completed_at) : null,
    }));

    const runningCount = logs.filter((l) => l.syncStatus === 'running').length;

    return NextResponse.json({
      success: true,
      runningCount,
      scheduler: getServerSchedulerStatus(),
      quotaLimiter: getRateLimiterSnapshot(),
      logs,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
