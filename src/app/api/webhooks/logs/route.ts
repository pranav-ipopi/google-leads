import { NextRequest, NextResponse } from 'next/server';
import type { RowDataPacket } from 'mysql2/promise';
import { queryOne, queryRows } from '@/lib/db';
import {
  buildDealerAccessFilter,
  requireAuth,
} from '@/lib/security/auth';
import { handleApiError } from '@/lib/security/validation';
import { ensureWebhookSystemSchema } from '@/lib/webhooks/schema';
import {
  formatIstTimestamp,
  istDateRangeToUtcMysqlBounds,
  WEBHOOK_TIMEZONE,
} from '@/lib/webhooks/time';
import type {
  WebhookDashboardStats,
  WebhookLogItem,
} from '@/types/webhooks';

function parseJsonSafe<T>(val: unknown, fallback: T): T {
  if (val === null || val === undefined) return fallback;
  if (typeof val === 'object') return val as T;
  if (typeof val === 'string') {
    try {
      return JSON.parse(val) as T;
    } catch {
      return fallback;
    }
  }
  return fallback;
}

/**
 * GET /api/webhooks/logs
 * Returns real-time Webhook Dashboard summary statistics and paginated,
 * filterable webhook delivery logs (never publicly accessible; super_admin only).
 */
export async function GET(request: NextRequest) {
  try {
    const user = await requireAuth();
    await ensureWebhookSystemSchema();
    const isSuper = user.role === 'super_admin';
    const siteScope = buildDealerAccessFilter(user, 'w.dealer_id');

    const sp = request.nextUrl.searchParams;
    const websiteId = (sp.get('websiteId') || '').trim().toUpperCase();
    const eventType = (sp.get('eventType') || '').trim().toLowerCase();
    const statusFilter = (sp.get('status') || '').trim().toLowerCase();
    const startDate = sp.get('startDate');
    const endDate = sp.get('endDate');
    const page = Math.max(1, Number(sp.get('page') || 1));
    const pageSize = Math.min(100, Math.max(10, Number(sp.get('pageSize') || 25)));
    const offset = (page - 1) * pageSize;

    // 1. Aggregate Dashboard KPI Statistics (scoped to user's assigned dental clinics when non-super-admin)
    const kpiRow = isSuper
      ? await queryOne<RowDataPacket>(
          `SELECT
             (SELECT COUNT(*) FROM websites WHERE site_category = 'dental') AS total_websites,
             (SELECT COUNT(*) FROM websites WHERE site_category = 'dental' AND status = 'active') AS active_websites,
             (SELECT COUNT(*) FROM webhook_logs) AS total_webhooks,
             (SELECT COUNT(*) FROM webhook_logs WHERE request_status IN ('success', 'duplicate', 'retried')) AS successful_webhooks,
             (SELECT COUNT(*) FROM webhook_logs WHERE request_status IN ('failed', 'rejected')) AS failed_webhooks,
             (SELECT COUNT(*) FROM webhook_events WHERE processing_status = 'pending') AS pending_webhooks,
             (SELECT COUNT(*) FROM leads) AS total_leads`
        )
      : await queryOne<RowDataPacket>(
          `SELECT
             (SELECT COUNT(*) FROM websites w WHERE w.site_category = 'dental' AND ${siteScope.sql}) AS total_websites,
             (SELECT COUNT(*) FROM websites w WHERE w.site_category = 'dental' AND w.status = 'active' AND ${siteScope.sql}) AS active_websites,
             (SELECT COUNT(*) FROM webhook_logs lg INNER JOIN websites w ON w.website_id = lg.website_id WHERE ${siteScope.sql}) AS total_webhooks,
             (SELECT COUNT(*) FROM webhook_logs lg INNER JOIN websites w ON w.website_id = lg.website_id WHERE lg.request_status IN ('success', 'duplicate', 'retried') AND ${siteScope.sql}) AS successful_webhooks,
             (SELECT COUNT(*) FROM webhook_logs lg INNER JOIN websites w ON w.website_id = lg.website_id WHERE lg.request_status IN ('failed', 'rejected') AND ${siteScope.sql}) AS failed_webhooks,
             (SELECT COUNT(*) FROM webhook_events ev INNER JOIN websites w ON w.website_id = ev.website_id WHERE ev.processing_status = 'pending' AND ${siteScope.sql}) AS pending_webhooks,
             (SELECT COUNT(*) FROM leads l INNER JOIN websites w ON w.website_id = l.website_id WHERE ${siteScope.sql}) AS total_leads`,
          [
            ...siteScope.params,
            ...siteScope.params,
            ...siteScope.params,
            ...siteScope.params,
            ...siteScope.params,
            ...siteScope.params,
            ...siteScope.params,
          ]
        );

    const lastEventRow = await queryOne<RowDataPacket>(
      `SELECT ev.event_id, ev.website_id, w.website_name, ev.event_type, ev.received_at
       FROM webhook_events ev
       LEFT JOIN websites w ON w.website_id = ev.website_id
       WHERE ${isSuper ? '1 = 1' : siteScope.sql}
       ORDER BY ev.id DESC
       LIMIT 1`,
      isSuper ? [] : siteScope.params
    );

    const stats: WebhookDashboardStats = {
      totalWebsites: Number(kpiRow?.total_websites || 0),
      activeWebsites: Number(kpiRow?.active_websites || 0),
      totalWebhooksReceived: Number(kpiRow?.total_webhooks || 0),
      successfulWebhooks: Number(kpiRow?.successful_webhooks || 0),
      failedWebhooks: Number(kpiRow?.failed_webhooks || 0),
      pendingWebhooks: Number(kpiRow?.pending_webhooks || 0),
      totalLeadsReceived: Number(kpiRow?.total_leads || 0),
      lastReceivedEvent: lastEventRow
        ? {
            eventId: String(lastEventRow.event_id),
            websiteId: String(lastEventRow.website_id),
            websiteName: lastEventRow.website_name
              ? String(lastEventRow.website_name)
              : null,
            eventType: String(lastEventRow.event_type),
            receivedAt: String(lastEventRow.received_at),
            receivedAtIst:
              formatIstTimestamp(String(lastEventRow.received_at)) ||
              String(lastEventRow.received_at),
          }
        : null,
    };

    // 2. Build filtered Webhook Logs query
    const whereClauses: string[] = [isSuper ? '1 = 1' : siteScope.sql];
    const whereParams: unknown[] = isSuper ? [] : [...siteScope.params];

    if (websiteId && websiteId !== 'ALL') {
      whereClauses.push('lg.website_id = ?');
      whereParams.push(websiteId);
    }

    if (eventType && eventType !== 'all') {
      whereClauses.push('LOWER(lg.event_type) = ?');
      whereParams.push(eventType);
    }

    if (statusFilter && statusFilter !== 'all') {
      if (statusFilter === 'success') {
        whereClauses.push(
          `lg.request_status IN ('success', 'duplicate', 'retried')`
        );
      } else if (statusFilter === 'failed') {
        whereClauses.push(`lg.request_status IN ('failed', 'rejected')`);
      } else if (
        ['duplicate', 'rejected', 'retried'].includes(statusFilter)
      ) {
        whereClauses.push('lg.request_status = ?');
        whereParams.push(statusFilter);
      }
    }

    const { startUtc, endUtc } = istDateRangeToUtcMysqlBounds(
      startDate,
      endDate
    );
    if (startUtc) {
      whereClauses.push('lg.created_at >= ?');
      whereParams.push(startUtc);
    }
    if (endUtc) {
      whereClauses.push('lg.created_at <= ?');
      whereParams.push(endUtc);
    }

    const whereSql = whereClauses.join(' AND ');

    const countRow = await queryOne<RowDataPacket>(
      `SELECT COUNT(*) AS total
       FROM webhook_logs lg
       LEFT JOIN websites w ON w.website_id = lg.website_id
       WHERE ${whereSql}`,
      whereParams
    );
    const total = Number(countRow?.total || 0);

    const rows = await queryRows<RowDataPacket>(
      `SELECT
         lg.id,
         ev.id AS event_row_id,
         lg.website_id,
         w.website_name,
         lg.event_id,
         lg.event_type,
         lg.request_status,
         ev.processing_status,
         lg.response_code,
         lg.processing_time_ms,
         lg.ip_address,
         lg.payload_snapshot,
         lg.error_message,
         COALESCE(ev.retry_count, 0) AS retry_count,
         lg.created_at
       FROM webhook_logs lg
       LEFT JOIN websites w ON w.website_id = lg.website_id
       LEFT JOIN webhook_events ev
         ON ev.website_id = lg.website_id AND ev.event_id = lg.event_id
       WHERE ${whereSql}
       ORDER BY lg.id DESC
       LIMIT ? OFFSET ?`,
      [...whereParams, pageSize, offset]
    );

    const logs: WebhookLogItem[] = rows.map((lg) => {
      const payload = parseJsonSafe<Record<string, unknown> | null>(
        lg.payload_snapshot,
        null
      );
      const reqStatus = lg.request_status as WebhookLogItem['requestStatus'];
      return {
        id: Number(lg.id),
        eventRowId: lg.event_row_id ? Number(lg.event_row_id) : null,
        websiteId: String(lg.website_id),
        websiteName: lg.website_name ? String(lg.website_name) : null,
        eventId: lg.event_id ? String(lg.event_id) : null,
        eventType: lg.event_type ? String(lg.event_type) : null,
        requestStatus: reqStatus,
        processingStatus: lg.processing_status
          ? (String(lg.processing_status) as WebhookLogItem['processingStatus'])
          : null,
        responseCode: Number(lg.response_code),
        processingTimeMs:
          lg.processing_time_ms !== null ? Number(lg.processing_time_ms) : null,
        ipAddress: lg.ip_address ? String(lg.ip_address) : null,
        payload,
        errorMessage: lg.error_message ? String(lg.error_message) : null,
        retryCount: Number(lg.retry_count || 0),
        canRetry:
          isSuper &&
          Boolean(payload) &&
          Boolean(lg.website_name) &&
          (reqStatus === 'failed' ||
            reqStatus === 'rejected' ||
            lg.processing_status === 'pending' ||
            lg.processing_status === 'failed'),
        createdAt: String(lg.created_at),
        createdAtIst:
          formatIstTimestamp(String(lg.created_at)) || String(lg.created_at),
      };
    });

    return NextResponse.json({
      success: true,
      timezone: WEBHOOK_TIMEZONE,
      stats,
      pagination: {
        page,
        pageSize,
        total,
        totalPages: Math.max(1, Math.ceil(total / pageSize)),
      },
      logs,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
