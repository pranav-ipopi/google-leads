import { NextRequest, NextResponse } from 'next/server';
import type { RowDataPacket } from 'mysql2/promise';
import { executeStatement, queryOne, queryRows } from '@/lib/db';
import { ensureLeadRemarksSchema } from '@/lib/google-ads/lead-remarks-schema';
import {
  canAccessDealer,
  requireAuth,
} from '@/lib/security/auth';
import {
  ApiError,
  handleApiError,
  parsePositiveInt,
  sanitizeText,
} from '@/lib/security/validation';
import {
  mapDatabaseRowToFormReport,
  parseJsonSafe,
} from '@/lib/webhooks/form-reports-helpers';
import { ensureWebhookSystemSchema } from '@/lib/webhooks/schema';
import { WEBHOOK_TIMEZONE } from '@/lib/webhooks/time';

/**
 * GET /api/webhooks/form-reports/[id]
 * Returns complete form submission details, all captured fields, remarks history,
 * and raw webhook event payload for a single website form lead.
 */
export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireAuth();
    await ensureWebhookSystemSchema();
    await ensureLeadRemarksSchema();

    const { id: rawId } = await context.params;
    const leadId = parsePositiveInt(rawId, 'id');

    const row = await queryOne<RowDataPacket>(
      `SELECT
         l.*,
         w.website_name,
         w.dealer_id AS site_dealer_id,
         d.dealer_name,
         g.id AS portal_lead_id,
         g.lead_status AS portal_lead_status,
         g.is_scheduled AS portal_is_scheduled,
         g.is_new_patient AS portal_is_new_patient,
         g.last_remark AS portal_last_remark
       FROM leads l
       LEFT JOIN websites w ON w.website_id = l.website_id
       LEFT JOIN dealers d ON d.id = COALESCE(l.dealer_id, w.dealer_id)
       LEFT JOIN google_ads_leads g
         ON g.external_lead_id = LEFT(CONCAT('webhook:', l.website_id, ':', l.local_lead_id), 191)
       WHERE l.id = ?
       LIMIT 1`,
      [leadId]
    );

    if (!row) {
      throw new ApiError(404, 'NOT_FOUND', 'Website form report lead not found.');
    }

    const resolvedDealerId = row.dealer_id
      ? Number(row.dealer_id)
      : row.site_dealer_id
        ? Number(row.site_dealer_id)
        : null;

    if (
      user.role !== 'super_admin' &&
      (!resolvedDealerId || !canAccessDealer(user, resolvedDealerId))
    ) {
      throw new ApiError(
        403,
        'FORBIDDEN',
        'Access denied for this dental clinic.'
      );
    }

    const { _epochMs: _unused, ...formReport } =
      mapDatabaseRowToFormReport(row);
    void _unused;

    // Fetch stacked CRM remarks if linked in google_ads_leads
    let remarks: Array<Record<string, unknown>> = [];
    if (formReport.portalLeadId) {
      const remRows = await queryRows<RowDataPacket>(
        `SELECT id, remark, status_to, is_new_patient, is_scheduled, next_follow_up_date, author_name, created_at
         FROM google_ads_lead_remarks
         WHERE lead_id = ?
         ORDER BY id DESC
         LIMIT 50`,
        [formReport.portalLeadId]
      );
      remarks = remRows.map((rr) => ({
        id: Number(rr.id),
        remark: String(rr.remark || ''),
        leadStatus: rr.status_to ? String(rr.status_to) : null,
        isNewPatient: rr.is_new_patient ? String(rr.is_new_patient) : null,
        isScheduled: rr.is_scheduled ? String(rr.is_scheduled) : null,
        nextFollowUpDate: rr.next_follow_up_date
          ? String(rr.next_follow_up_date).slice(0, 10)
          : null,
        authorName: rr.author_name ? String(rr.author_name) : null,
        createdAt: String(rr.created_at),
      }));
    }

    return NextResponse.json({
      success: true,
      timezone: WEBHOOK_TIMEZONE,
      formReport: {
        ...formReport,
        isNewPatient: row.portal_is_new_patient
          ? String(row.portal_is_new_patient)
          : null,
      },
      remarks,
    });
  } catch (error) {
    return handleApiError(error);
  }
}

/**
 * PATCH /api/webhooks/form-reports/[id]
 * Updates leadStatus (`Scheduled` | `Not Scheduled` | `No Status`), optional `isNewPatient`,
 * and optional `remark` on a single website form report lead.
 */
export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireAuth();
    if (!['super_admin', 'dealer_admin', 'analyst'].includes(user.role)) {
      throw new ApiError(403, 'FORBIDDEN', 'Insufficient permissions.');
    }

    await ensureWebhookSystemSchema();
    await ensureLeadRemarksSchema();

    const { id: rawId } = await context.params;
    const leadId = parsePositiveInt(rawId, 'id');

    const body = (await request.json()) as {
      leadStatus?: string;
      isNewPatient?: 'Yes' | 'No' | null;
      remark?: string;
    };

    const row = await queryOne<RowDataPacket>(
      `SELECT
         l.*,
         w.dealer_id AS site_dealer_id,
         g.id AS portal_lead_id
       FROM leads l
       LEFT JOIN websites w ON w.website_id = l.website_id
       LEFT JOIN google_ads_leads g
         ON g.external_lead_id = LEFT(CONCAT('webhook:', l.website_id, ':', l.local_lead_id), 191)
       WHERE l.id = ?
       LIMIT 1`,
      [leadId]
    );

    if (!row) {
      throw new ApiError(404, 'NOT_FOUND', 'Website form report lead not found.');
    }

    const resolvedDealerId = row.dealer_id
      ? Number(row.dealer_id)
      : row.site_dealer_id
        ? Number(row.site_dealer_id)
        : null;

    if (
      user.role !== 'super_admin' &&
      (!resolvedDealerId || !canAccessDealer(user, resolvedDealerId))
    ) {
      throw new ApiError(
        403,
        'FORBIDDEN',
        'Access denied for this dental clinic.'
      );
    }

    const nextStatus = String(body.leadStatus || 'No Status').trim();
    if (!['Scheduled', 'Not Scheduled', 'No Status'].includes(nextStatus)) {
      throw new ApiError(
        400,
        'INVALID_STATUS',
        'leadStatus must be Scheduled, Not Scheduled, or No Status.'
      );
    }

    const isNewPatient =
      body.isNewPatient === 'Yes' || body.isNewPatient === 'No'
        ? body.isNewPatient
        : null;
    const remarkText = sanitizeText(body.remark, 2000);

    const raw = parseJsonSafe<Record<string, unknown>>(row.raw_data, {});
    raw.crm_status = nextStatus;

    await executeStatement(`UPDATE leads SET raw_data = ? WHERE id = ?`, [
      JSON.stringify(raw),
      leadId,
    ]);

    const isScheduledVal =
      nextStatus === 'Scheduled'
        ? 'Yes'
        : nextStatus === 'Not Scheduled'
          ? 'No'
          : null;
    const extId = `webhook:${String(row.website_id)}:${String(row.local_lead_id)}`.slice(
      0,
      191
    );

    await executeStatement(
      `UPDATE google_ads_leads
       SET lead_status = ?,
           is_scheduled = ?,
           is_new_patient = COALESCE(?, is_new_patient),
           last_remark = COALESCE(?, last_remark),
           remark_updated_at = UTC_TIMESTAMP()
       WHERE external_lead_id = ?`,
      [nextStatus, isScheduledVal, isNewPatient, remarkText, extId]
    );

    if (remarkText && row.portal_lead_id) {
      await executeStatement(
        `INSERT INTO google_ads_lead_remarks
          (lead_id, user_id, author_name, status_to, is_new_patient, is_scheduled, remark)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          Number(row.portal_lead_id),
          user.id,
          user.fullName,
          nextStatus,
          isNewPatient,
          isScheduledVal,
          remarkText,
        ]
      );
    }

    return NextResponse.json({
      success: true,
      leadId,
      leadStatus: nextStatus,
      isNewPatient,
      remark: remarkText,
    });
  } catch (error) {
    return handleApiError(error);
  }
}

/**
 * DELETE /api/webhooks/form-reports/[id]
 * Deletes a test website form submission from `leads` and its mirrored `google_ads_leads` entry (Super Admin only).
 */
export async function DELETE(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireAuth();
    if (user.role !== 'super_admin') {
      throw new ApiError(403, 'FORBIDDEN', 'Super Admin access required.');
    }
    await ensureWebhookSystemSchema();

    const { id: rawId } = await context.params;
    const leadId = parsePositiveInt(rawId, 'id');

    const row = await queryOne<RowDataPacket>(
      `SELECT id, website_id, local_lead_id, event_id FROM leads WHERE id = ? LIMIT 1`,
      [leadId]
    );
    if (!row) {
      throw new ApiError(404, 'NOT_FOUND', 'Website form report lead not found.');
    }

    const extId = `webhook:${String(row.website_id)}:${String(row.local_lead_id)}`.slice(
      0,
      191
    );

    await executeStatement(`DELETE FROM leads WHERE id = ?`, [leadId]);
    await executeStatement(
      `DELETE FROM google_ads_leads WHERE external_lead_id = ?`,
      [extId]
    );
    if (row.event_id) {
      await executeStatement(
        `DELETE FROM webhook_events WHERE website_id = ? AND event_id = ?`,
        [String(row.website_id), String(row.event_id)]
      );
    }

    return NextResponse.json({
      success: true,
      deletedLeadId: leadId,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
