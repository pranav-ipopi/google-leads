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
import type { CentralWebhookLeadItem } from '@/types/webhooks';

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
 * GET /api/webhooks/leads
 * Lists centrally stored dental website leads from the `leads` table
 * with website, search, and Asia/Kolkata date filtering.
 */
export async function GET(request: NextRequest) {
  try {
    const user = await requireAuth();
    await ensureWebhookSystemSchema();
    const isSuper = user.role === 'super_admin';
    const siteScope = buildDealerAccessFilter(user, 'w.dealer_id');

    const sp = request.nextUrl.searchParams;
    const websiteId = (sp.get('websiteId') || '').trim().toUpperCase();
    const search = (sp.get('search') || '').trim();
    const startDate = sp.get('startDate');
    const endDate = sp.get('endDate');
    const page = Math.max(1, Number(sp.get('page') || 1));
    const pageSize = Math.min(100, Math.max(10, Number(sp.get('pageSize') || 25)));
    const offset = (page - 1) * pageSize;

    const whereClauses: string[] = [isSuper ? '1 = 1' : siteScope.sql];
    const whereParams: unknown[] = isSuper ? [] : [...siteScope.params];

    if (websiteId && websiteId !== 'ALL') {
      whereClauses.push('l.website_id = ?');
      whereParams.push(websiteId);
    }

    if (search) {
      whereClauses.push(
        '(l.customer_name LIKE ? OR l.phone LIKE ? OR l.email LIKE ? OR l.model LIKE ? OR l.location LIKE ? OR l.local_lead_id LIKE ?)'
      );
      const term = `%${search}%`;
      whereParams.push(term, term, term, term, term, term);
    }

    const { startUtc, endUtc } = istDateRangeToUtcMysqlBounds(
      startDate,
      endDate
    );
    if (startUtc) {
      whereClauses.push('l.received_at >= ?');
      whereParams.push(startUtc);
    }
    if (endUtc) {
      whereClauses.push('l.received_at <= ?');
      whereParams.push(endUtc);
    }

    const whereSql = whereClauses.join(' AND ');

    const countRow = await queryOne<RowDataPacket>(
      `SELECT COUNT(*) AS total
       FROM leads l
       LEFT JOIN websites w ON w.website_id = l.website_id
       WHERE ${whereSql}`,
      whereParams
    );
    const total = Number(countRow?.total || 0);

    const rows = await queryRows<RowDataPacket>(
      `SELECT
         l.*,
         w.website_name,
         d.dealer_name
       FROM leads l
       LEFT JOIN websites w ON w.website_id = l.website_id
       LEFT JOIN dealers d ON d.id = l.dealer_id
       WHERE ${whereSql}
       ORDER BY l.id DESC
       LIMIT ? OFFSET ?`,
      [...whereParams, pageSize, offset]
    );

    const leads: CentralWebhookLeadItem[] = rows.map((l) => ({
      id: Number(l.id),
      websiteId: String(l.website_id),
      websiteName: l.website_name ? String(l.website_name) : null,
      dealerId: l.dealer_id ? Number(l.dealer_id) : null,
      dealerName: l.dealer_name ? String(l.dealer_name) : null,
      eventId: l.event_id ? String(l.event_id) : null,
      localLeadId: String(l.local_lead_id),
      customerName: String(l.customer_name),
      phone: String(l.phone),
      email: l.email ? String(l.email) : null,
      model: l.model ? String(l.model) : null,
      location: l.location ? String(l.location) : null,
      source: String(l.source || 'Website'),
      rawData: parseJsonSafe<Record<string, unknown> | null>(l.raw_data, null),
      eventCreatedAt: l.event_created_at ? String(l.event_created_at) : null,
      eventCreatedAtIst: formatIstTimestamp(
        l.event_created_at ? String(l.event_created_at) : null
      ),
      receivedAt: String(l.received_at),
      receivedAtIst:
        formatIstTimestamp(String(l.received_at)) || String(l.received_at),
    }));

    return NextResponse.json({
      success: true,
      timezone: WEBHOOK_TIMEZONE,
      pagination: {
        page,
        pageSize,
        total,
        totalPages: Math.max(1, Math.ceil(total / pageSize)),
      },
      leads,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
