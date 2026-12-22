import { NextRequest, NextResponse } from 'next/server';
import type { RowDataPacket } from 'mysql2/promise';
import { isValidIsoDate } from '@/lib/dates';
import { executeStatement, queryOne, queryRows } from '@/lib/db';
import {
  ensureLeadRemarksSchema,
  normalizeLeadScheduleStatus,
} from '@/lib/google-ads/lead-remarks-schema';
import { canAccessDealer, requireAuth } from '@/lib/security/auth';
import {
  ApiError,
  handleApiError,
  parsePositiveInt,
  sanitizeText,
} from '@/lib/security/validation';
import type { LeadRemarkRow, LeadStatus } from '@/types/ads';

async function fetchLeadRemarks(leadId: number): Promise<LeadRemarkRow[]> {
  // ORDER BY id DESC ensures every newly added update always stacks at the very top above previous remarks
  const rows = await queryRows<RowDataPacket>(
    `SELECT id, lead_id, author_name, status_to, is_new_patient, is_scheduled, remark, next_follow_up_date, created_at
     FROM google_ads_lead_remarks
     WHERE lead_id = ?
     ORDER BY id DESC`,
    [leadId]
  );

  return rows.map((r) => ({
    id: Number(r.id),
    leadId: Number(r.lead_id),
    authorName: r.author_name ? String(r.author_name) : null,
    statusTo: normalizeLeadScheduleStatus(r.is_scheduled, r.status_to),
    isNewPatient:
      r.is_new_patient === 'Yes' || r.is_new_patient === 'No'
        ? r.is_new_patient
        : null,
    isScheduled:
      r.is_scheduled === 'Yes' || r.is_scheduled === 'No'
        ? r.is_scheduled
        : null,
    remark: String(r.remark || ''),
    nextFollowUpDate: r.next_follow_up_date
      ? String(r.next_follow_up_date).slice(0, 10)
      : null,
    createdAt: String(r.created_at),
  }));
}

/**
 * GET /api/google-ads/leads/[id]
 * Retrieves full lead record details plus chronological CRM remark history (`remarks`, newest on top).
 */
export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireAuth();
    await ensureLeadRemarksSchema();
    const { id } = await context.params;
    const leadId = parsePositiveInt(id, 'leadId');

    const row = await queryOne<RowDataPacket>(
      `SELECT
         l.*,
         d.dealer_name,
         ga.account_name,
         COALESCE(l.campaign_name, c.campaign_name) AS resolved_campaign_name
       FROM google_ads_leads l
       INNER JOIN dealers d ON d.id = l.dealer_id
       LEFT JOIN google_ads_accounts ga ON ga.id = l.account_id
       LEFT JOIN google_ads_campaigns c
         ON c.account_id = l.account_id AND c.campaign_id = l.campaign_id
       WHERE l.id = ?
       LIMIT 1`,
      [leadId]
    );

    if (!row) {
      throw new ApiError(404, 'LEAD_NOT_FOUND', 'Lead record was not found.');
    }

    if (!canAccessDealer(user, Number(row.dealer_id))) {
      throw new ApiError(
        403,
        'FORBIDDEN_DEALER',
        'You do not have permission to view this dealership lead.'
      );
    }

    let customFields: Record<string, string> | null = null;
    if (row.raw_custom_fields) {
      try {
        customFields =
          typeof row.raw_custom_fields === 'string'
            ? (JSON.parse(row.raw_custom_fields) as Record<string, string>)
            : (row.raw_custom_fields as Record<string, string>);
      } catch {
        customFields = null;
      }
    }

    const remarks = await fetchLeadRemarks(leadId);

    return NextResponse.json({
      success: true,
      lead: {
        id: Number(row.id),
        accountId: row.account_id ? Number(row.account_id) : null,
        accountName: row.account_name ? String(row.account_name) : null,
        dealerId: Number(row.dealer_id),
        dealerName: String(row.dealer_name),
        campaignId: row.campaign_id ? String(row.campaign_id) : null,
        campaignName: row.resolved_campaign_name
          ? String(row.resolved_campaign_name)
          : null,
        externalLeadId: row.external_lead_id
          ? String(row.external_lead_id)
          : null,
        leadFormId: row.lead_form_id ? String(row.lead_form_id) : null,
        leadFormName: row.lead_form_name ? String(row.lead_form_name) : null,
        customerName: row.customer_name ? String(row.customer_name) : null,
        phone: row.phone ? String(row.phone) : null,
        email: row.email ? String(row.email) : null,
        vehicle: row.vehicle ? String(row.vehicle) : null,
        gclid: row.gclid ? String(row.gclid) : null,
        gbraid: row.gbraid ? String(row.gbraid) : null,
        wbraid: row.wbraid ? String(row.wbraid) : null,
        campaignSource: row.campaign_source
          ? String(row.campaign_source)
          : null,
        landingPage: row.landing_page ? String(row.landing_page) : null,
        leadSource: String(row.lead_source),
        leadStatus: normalizeLeadScheduleStatus(row.is_scheduled, row.lead_status),
        consentGranted: Boolean(row.consent_granted),
        adTrackingConsent: Boolean(row.ad_tracking_consent),
        notes: row.notes ? String(row.notes) : null,
        lastRemark: row.last_remark ? String(row.last_remark) : null,
        isNewPatient:
          row.is_new_patient === 'Yes' || row.is_new_patient === 'No'
            ? row.is_new_patient
            : null,
        isScheduled:
          row.is_scheduled === 'Yes' || row.is_scheduled === 'No'
            ? row.is_scheduled
            : null,
        nextFollowUpDate: row.next_follow_up_date
          ? String(row.next_follow_up_date).slice(0, 10)
          : null,
        remarkUpdatedAt: row.remark_updated_at
          ? String(row.remark_updated_at)
          : null,
        customFields,
        submittedAt: String(row.submitted_at),
        createdAt: String(row.created_at),
      },
      remarks,
    });
  } catch (error) {
    return handleApiError(error);
  }
}

/**
 * PATCH /api/google-ads/leads/[id]
 * Updates lead status, New Patient (Yes/No), Scheduled (Yes/No), next follow-up date,
 * and appends a new remark entry into `google_ads_lead_remarks` (stacked newest on top).
 */
export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireAuth({
      roles: ['super_admin', 'dealer_admin', 'analyst'],
    });
    await ensureLeadRemarksSchema();
    const { id } = await context.params;
    const leadId = parsePositiveInt(id, 'leadId');

    const existing = await queryOne<RowDataPacket>(
      `SELECT id, dealer_id, lead_status, last_remark, is_new_patient, is_scheduled, next_follow_up_date
       FROM google_ads_leads
       WHERE id = ?
       LIMIT 1`,
      [leadId]
    );

    if (!existing) {
      throw new ApiError(404, 'LEAD_NOT_FOUND', 'Lead record was not found.');
    }

    if (!canAccessDealer(user, Number(existing.dealer_id))) {
      throw new ApiError(
        403,
        'FORBIDDEN_DEALER',
        'You do not have permission to update this dealership lead.'
      );
    }

    const body = (await request.json()) as {
      leadStatus?: LeadStatus;
      isNewPatient?: 'Yes' | 'No' | '' | null;
      isScheduled?: 'Yes' | 'No' | '' | null;
      remark?: string | null;
      nextFollowUpDate?: string | null;
      vehicle?: string | null;
      notes?: string | null;
    };

    const updates: string[] = [];
    const params: unknown[] = [];

    let targetStatus: LeadStatus = normalizeLeadScheduleStatus(
      existing.is_scheduled,
      existing.lead_status
    );

    if (body.leadStatus !== undefined) {
      targetStatus = normalizeLeadScheduleStatus(
        body.isScheduled !== undefined ? body.isScheduled : existing.is_scheduled,
        body.leadStatus
      );
      updates.push('lead_status = ?');
      params.push(targetStatus);
    }

    let cleanedNewPatient: 'Yes' | 'No' | null =
      existing.is_new_patient === 'Yes' || existing.is_new_patient === 'No'
        ? existing.is_new_patient
        : null;
    if (body.isNewPatient !== undefined) {
      if (
        body.isNewPatient !== null &&
        body.isNewPatient !== '' &&
        body.isNewPatient !== 'Yes' &&
        body.isNewPatient !== 'No'
      ) {
        throw new ApiError(
          400,
          'VALIDATION_ERROR',
          'Invalid isNewPatient: expected "Yes" or "No".'
        );
      }
      cleanedNewPatient =
        body.isNewPatient === 'Yes' || body.isNewPatient === 'No'
          ? body.isNewPatient
          : null;
      updates.push('is_new_patient = ?');
      params.push(cleanedNewPatient);
    }

    let cleanedScheduled: 'Yes' | 'No' | null =
      existing.is_scheduled === 'Yes' || existing.is_scheduled === 'No'
        ? existing.is_scheduled
        : null;
    if (body.isScheduled !== undefined) {
      if (
        body.isScheduled !== null &&
        body.isScheduled !== '' &&
        body.isScheduled !== 'Yes' &&
        body.isScheduled !== 'No'
      ) {
        throw new ApiError(
          400,
          'VALIDATION_ERROR',
          'Invalid isScheduled: expected "Yes" or "No".'
        );
      }
      cleanedScheduled =
        body.isScheduled === 'Yes' || body.isScheduled === 'No'
          ? body.isScheduled
          : null;
      updates.push('is_scheduled = ?');
      params.push(cleanedScheduled);

      if (cleanedScheduled === 'Yes') {
        targetStatus = 'Scheduled';
        if (body.leadStatus === undefined) {
          updates.push('lead_status = ?');
          params.push(targetStatus);
        }
      } else if (cleanedScheduled === 'No') {
        targetStatus = 'Not Scheduled';
        if (body.leadStatus === undefined) {
          updates.push('lead_status = ?');
          params.push(targetStatus);
        }
      } else {
        targetStatus = 'No Status';
        if (body.leadStatus === undefined) {
          updates.push('lead_status = ?');
          params.push(targetStatus);
        }
      }
    }

    if (body.vehicle !== undefined) {
      updates.push('vehicle = ?');
      params.push(sanitizeText(body.vehicle, 191));
    }

    if (body.notes !== undefined) {
      updates.push('notes = ?');
      params.push(sanitizeText(body.notes, 2000));
    }

    let cleanedFollowUpDate: string | null | undefined = undefined;
    if (body.nextFollowUpDate !== undefined) {
      const rawDate = (body.nextFollowUpDate || '').trim();
      if (!rawDate) {
        cleanedFollowUpDate = null;
      } else if (!isValidIsoDate(rawDate)) {
        throw new ApiError(
          400,
          'VALIDATION_ERROR',
          'Invalid nextFollowUpDate: expected YYYY-MM-DD.'
        );
      } else {
        cleanedFollowUpDate = rawDate;
      }
      updates.push('next_follow_up_date = ?');
      params.push(cleanedFollowUpDate);
    }

    const cleanedRemark =
      body.remark !== undefined ? sanitizeText(body.remark, 2000) : undefined;
    const isRemarkSubmission =
      body.remark !== undefined ||
      body.nextFollowUpDate !== undefined ||
      body.isNewPatient !== undefined ||
      body.isScheduled !== undefined;

    if (isRemarkSubmission) {
      const autoSummaryParts: string[] = [];
      if (cleanedNewPatient) autoSummaryParts.push(`New Patient: ${cleanedNewPatient}`);
      if (cleanedScheduled) autoSummaryParts.push(`Scheduled: ${cleanedScheduled}`);
      if (cleanedFollowUpDate) autoSummaryParts.push(`Follow-up: ${cleanedFollowUpDate}`);

      const effectiveRemarkText =
        cleanedRemark ||
        (autoSummaryParts.length > 0
          ? autoSummaryParts.join(' · ')
          : `Status updated to ${targetStatus}`);

      await executeStatement(
        `INSERT INTO google_ads_lead_remarks
          (lead_id, user_id, author_name, status_to, is_new_patient, is_scheduled, remark, next_follow_up_date, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP())`,
        [
          leadId,
          user.id,
          user.fullName || user.email,
          targetStatus,
          cleanedNewPatient,
          cleanedScheduled,
          effectiveRemarkText,
          cleanedFollowUpDate !== undefined
            ? cleanedFollowUpDate
            : existing.next_follow_up_date
              ? String(existing.next_follow_up_date).slice(0, 10)
              : null,
        ]
      );

      updates.push('last_remark = ?');
      params.push(effectiveRemarkText);
      updates.push('remark_updated_at = UTC_TIMESTAMP()');
    } else if (
      body.leadStatus !== undefined &&
      body.leadStatus !== String(existing.lead_status)
    ) {
      updates.push('remark_updated_at = UTC_TIMESTAMP()');
    }

    if (updates.length === 0) {
      throw new ApiError(
        400,
        'VALIDATION_ERROR',
        'Provide at least one field to update.'
      );
    }

    params.push(leadId);
    await executeStatement(
      `UPDATE google_ads_leads SET ${updates.join(', ')} WHERE id = ?`,
      params
    );

    const updatedLead = await queryOne<RowDataPacket>(
      `SELECT id, lead_status, last_remark, is_new_patient, is_scheduled, next_follow_up_date, remark_updated_at
       FROM google_ads_leads
       WHERE id = ?
       LIMIT 1`,
      [leadId]
    );

    const remarks = await fetchLeadRemarks(leadId);

    return NextResponse.json({
      success: true,
      leadId,
      leadSummary: updatedLead
        ? {
            id: Number(updatedLead.id),
            leadStatus: normalizeLeadScheduleStatus(
              updatedLead.is_scheduled,
              updatedLead.lead_status
            ),
            lastRemark: updatedLead.last_remark
              ? String(updatedLead.last_remark)
              : null,
            isNewPatient:
              updatedLead.is_new_patient === 'Yes' ||
              updatedLead.is_new_patient === 'No'
                ? updatedLead.is_new_patient
                : null,
            isScheduled:
              updatedLead.is_scheduled === 'Yes' ||
              updatedLead.is_scheduled === 'No'
                ? updatedLead.is_scheduled
                : null,
            nextFollowUpDate: updatedLead.next_follow_up_date
              ? String(updatedLead.next_follow_up_date).slice(0, 10)
              : null,
            remarkUpdatedAt: updatedLead.remark_updated_at
              ? String(updatedLead.remark_updated_at)
              : null,
          }
        : null,
      remarks,
      message: 'Lead remark and status updated successfully.',
    });
  } catch (error) {
    return handleApiError(error);
  }
}
