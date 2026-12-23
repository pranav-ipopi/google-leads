import { NextRequest, NextResponse } from 'next/server';
import type { RowDataPacket } from 'mysql2/promise';
import { executeStatement, queryOne, queryRows } from '@/lib/db';
import { ensureClientNotificationsSchema } from '@/lib/notifications/schema';
import {
  buildDealerAccessFilter,
  requireAuth,
} from '@/lib/security/auth';
import {
  ApiError,
  handleApiError,
  parseOptionalPositiveInt,
} from '@/lib/security/validation';
import { formatIstTimestamp } from '@/lib/webhooks/time';

export interface ClientNotificationItem {
  id: number;
  dealerId: number | null;
  dealerName: string | null;
  websiteId: string | null;
  sourceType: 'website_form' | 'google_lead';
  title: string;
  message: string;
  customerName: string | null;
  phone: string | null;
  actionUrl: string;
  isRead: boolean;
  createdAt: string;
  createdAtIst: string;
}

/**
 * Lightweight idempotent sync so leads arriving via any deployment sharing the
 * same MySQL database (for example, live dental embed tags hitting an older
 * webhook endpoint or scheduled Google Ads sync workers) automatically trigger
 * real-time client notifications in `client_notifications`.
 */
async function syncRecentLeadsToNotifications(): Promise<void> {
  try {
    await executeStatement(
      `INSERT IGNORE INTO client_notifications
         (dealer_id, website_id, source_type, reference_key, title, message, customer_name, phone, action_url, is_read, created_at)
       SELECT
         l.dealer_id,
         l.website_id,
         'website_form',
         LEFT(CONCAT('web:', l.website_id, ':', l.local_lead_id), 191),
         LEFT(CONCAT('New Website Lead — ', COALESCE(w.website_name, l.website_id)), 255),
         LEFT(
           CONCAT(
             COALESCE(l.customer_name, 'Website Visitor'),
             ' (',
             COALESCE(l.phone, 'N/A'),
             ') submitted ',
             COALESCE(NULLIF(l.source, ''), 'Website Form')
           ),
           500
         ),
         LEFT(l.customer_name, 191),
         LEFT(l.phone, 64),
         '/dashboard/form-reports',
         0,
         l.received_at
       FROM leads l
       LEFT JOIN websites w ON w.website_id = l.website_id
       WHERE l.received_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 24 HOUR)
       ORDER BY l.id ASC
       LIMIT 100`
    );
  } catch {
    // Non-fatal: `leads` table may not exist in fresh environments yet
  }

  try {
    await executeStatement(
      `INSERT IGNORE INTO client_notifications
         (dealer_id, website_id, source_type, reference_key, title, message, customer_name, phone, action_url, is_read, created_at)
       SELECT
         g.dealer_id,
         NULL,
         'google_lead',
         LEFT(
           CASE
             WHEN g.lead_form_name = 'Google Ads Call Extension'
               THEN CONCAT('gads_call:', g.external_lead_id)
             ELSE CONCAT('gads_form:', g.external_lead_id)
           END,
           191
         ),
         LEFT(CONCAT('New Google Ads Lead — ', COALESCE(a.account_name, 'Google Ads')), 255),
         LEFT(
           CONCAT(
             COALESCE(g.customer_name, 'Google Lead'),
             ' (',
             COALESCE(g.phone, 'N/A'),
             ') · ',
             COALESCE(NULLIF(g.vehicle, ''), NULLIF(g.lead_form_name, ''), 'Google Ads Inquiry')
           ),
           500
         ),
         LEFT(g.customer_name, 191),
         LEFT(g.phone, 64),
         '/dashboard/leads',
         0,
         COALESCE(g.created_at, g.submitted_at, UTC_TIMESTAMP())
       FROM google_ads_leads g
       LEFT JOIN google_ads_accounts a ON a.id = g.account_id
       WHERE g.lead_source = 'google_lead_form'
         AND g.external_lead_id IS NOT NULL
         AND g.external_lead_id != ''
         AND COALESCE(g.created_at, g.submitted_at) >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 24 HOUR)
       ORDER BY g.id ASC
       LIMIT 100`
    );
  } catch {
    // Non-fatal: auxiliary sync
  }
}

/**
 * GET /api/notifications
 * Returns recent real-time notifications strictly scoped to the signed-in client's
 * assigned clinic(s) (or all clinics for `super_admin`, optionally filtered by `dealerId`).
 */
export async function GET(request: NextRequest) {
  try {
    const user = await requireAuth();
    await ensureClientNotificationsSchema();
    await syncRecentLeadsToNotifications();

    const sp = request.nextUrl.searchParams;
    const dealerId = parseOptionalPositiveInt(sp.get('dealerId'), 'dealerId');
    const limit = Math.min(50, Math.max(5, Number(sp.get('limit') || 25)));

    const isSuper = user.role === 'super_admin';
    const scope = buildDealerAccessFilter(user, 'n.dealer_id', dealerId);

    const whereSql =
      isSuper && dealerId === undefined ? '1 = 1' : scope.sql;
    const whereParams =
      isSuper && dealerId === undefined ? [] : [...scope.params];

    const [rows, countRow] = await Promise.all([
      queryRows<RowDataPacket>(
        `SELECT
           n.id,
           n.dealer_id,
           d.dealer_name,
           n.website_id,
           n.source_type,
           n.title,
           n.message,
           n.customer_name,
           n.phone,
           n.action_url,
           n.is_read,
           n.created_at
         FROM client_notifications n
         LEFT JOIN dealers d ON d.id = n.dealer_id
         WHERE ${whereSql}
         ORDER BY n.id DESC
         LIMIT ?`,
        [...whereParams, limit]
      ),
      queryOne<RowDataPacket>(
        `SELECT
           COALESCE(SUM(CASE WHEN n.is_read = 0 THEN 1 ELSE 0 END), 0) AS unread_count,
           COALESCE(MAX(n.id), 0) AS latest_id
         FROM client_notifications n
         WHERE ${whereSql}`,
        whereParams
      ),
    ]);

    const notifications: ClientNotificationItem[] = rows.map((r) => ({
      id: Number(r.id),
      dealerId: r.dealer_id ? Number(r.dealer_id) : null,
      dealerName: r.dealer_name ? String(r.dealer_name) : null,
      websiteId: r.website_id ? String(r.website_id) : null,
      sourceType:
        r.source_type === 'google_lead' ? 'google_lead' : 'website_form',
      title: String(r.title || 'New Lead Notification'),
      message: String(r.message || ''),
      customerName: r.customer_name ? String(r.customer_name) : null,
      phone: r.phone ? String(r.phone) : null,
      actionUrl: String(r.action_url || '/dashboard/form-reports'),
      isRead: Boolean(r.is_read),
      createdAt: String(r.created_at),
      createdAtIst:
        formatIstTimestamp(r.created_at ? String(r.created_at) : null) ||
        String(r.created_at),
    }));

    return NextResponse.json({
      success: true,
      unreadCount: Number(countRow?.unread_count || 0),
      latestId: Number(countRow?.latest_id || 0),
      notifications,
    });
  } catch (error) {
    return handleApiError(error);
  }
}

/**
 * PATCH /api/notifications
 * Marks a single notification (`{ id }`) or all visible notifications (`{ markAll: true }`)
 * as read for the signed-in client / super admin.
 */
export async function PATCH(request: NextRequest) {
  try {
    const user = await requireAuth();
    await ensureClientNotificationsSchema();

    const body = (await request.json()) as {
      id?: number;
      markAll?: boolean;
      dealerId?: number | null;
    };

    const isSuper = user.role === 'super_admin';
    const filterDealerId =
      body.dealerId && Number.isInteger(Number(body.dealerId))
        ? Number(body.dealerId)
        : undefined;
    const scope = buildDealerAccessFilter(user, 'dealer_id', filterDealerId);

    if (body.markAll) {
      const whereSql =
        isSuper && filterDealerId === undefined
          ? 'is_read = 0'
          : `is_read = 0 AND (${scope.sql})`;
      const params =
        isSuper && filterDealerId === undefined ? [] : [...scope.params];

      const res = await executeStatement(
        `UPDATE client_notifications
         SET is_read = 1, read_at = UTC_TIMESTAMP()
         WHERE ${whereSql}`,
        params
      );

      return NextResponse.json({
        success: true,
        markedCount: Number(res.affectedRows || 0),
      });
    }

    const notifId = Number(body.id);
    if (!Number.isInteger(notifId) || notifId <= 0) {
      throw new ApiError(
        400,
        'INVALID_NOTIFICATION_ID',
        'Provide a valid notification id or markAll: true.'
      );
    }

    const whereSql = isSuper
      ? 'id = ?'
      : `id = ? AND (${scope.sql})`;
    const params = isSuper ? [notifId] : [notifId, ...scope.params];

    await executeStatement(
      `UPDATE client_notifications
       SET is_read = 1, read_at = UTC_TIMESTAMP()
       WHERE ${whereSql}`,
      params
    );

    return NextResponse.json({
      success: true,
      id: notifId,
      isRead: true,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
