import type { RowDataPacket } from 'mysql2/promise';
import { normalizeLeadScheduleStatus } from '@/lib/google-ads/lead-remarks-schema';
import { formatIstTimestamp } from '@/lib/webhooks/time';

export type FormReportCategory =
  | 'appointment'
  | 'banner_appointment'
  | 'request_appointment'
  | 'contact';

export interface FormReportFieldItem {
  label: string;
  name: string;
  value: string;
}

export interface FormReportLeadRow {
  id: number;
  portalLeadId: number | null;
  websiteId: string;
  websiteName: string;
  dealerId: number | null;
  dealerName: string | null;
  localLeadId: string;
  formCategory: FormReportCategory;
  formCategoryLabel: string;
  formName: string;
  formType: string | null;
  formId: string | null;
  formAction: string | null;
  customerName: string;
  phone: string;
  rawPhone: string;
  email: string | null;
  subject: string | null;
  service: string | null;
  preferredDate: string | null;
  preferredTime: string | null;
  location: string | null;
  message: string | null;
  pageUrl: string | null;
  pagePath: string | null;
  pageTitle: string | null;
  source: string;
  leadStatus: 'Scheduled' | 'Not Scheduled' | 'No Status';
  lastRemark: string | null;
  allFields: FormReportFieldItem[];
  rawData: Record<string, unknown>;
  submittedAt: string;
  submittedAtIst: string;
  receivedAt: string;
  receivedAtIst: string;
}

export const CATEGORY_LABELS: Record<FormReportCategory, string> = {
  appointment: 'Appointment',
  banner_appointment: 'Banner Form',
  request_appointment: 'Request An Appointment',
  contact: 'Contact Us',
};

export function parseJsonSafe<T>(val: unknown, fallback: T): T {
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

export function humanizeLabel(key: string): string {
  return key
    .replace(/^field:/i, '')
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

export function classifyFormCategory(
  raw: Record<string, unknown>,
  source: string
): FormReportCategory {
  const explicit = String(raw.form_category || raw.table_name || '')
    .trim()
    .toLowerCase();
  if (
    explicit === 'appointment' ||
    explicit === 'banner_appointment' ||
    explicit === 'request_appointment' ||
    explicit === 'contact'
  ) {
    return explicit;
  }

  const formId = String(raw.form_id || '').toLowerCase();
  const formType = String(raw.form_type || raw.type || '').toLowerCase();
  const formAction = String(raw.form_action || '').toLowerCase();
  const formName = String(raw.form_name || '').toLowerCase();
  const pagePath = String(raw.page_path || '').toLowerCase();
  const srcLow = String(source || '').toLowerCase();
  const hasSubject = Boolean(raw.subject && String(raw.subject).trim() !== '');

  if (
    formType === 'request_appointment' ||
    formId.includes('appointment-page') ||
    pagePath.startsWith('/appointment') ||
    srcLow.includes('(/appointment')
  ) {
    return 'request_appointment';
  }
  if (
    formId.includes('banner') ||
    formAction.includes('banner-appointment') ||
    formType.includes('banner') ||
    formName.includes('banner') ||
    srcLow.includes('banner') ||
    (pagePath === '/' && !hasSubject && !formId.includes('modal'))
  ) {
    return 'banner_appointment';
  }
  if (
    formId.includes('contact') ||
    formAction.includes('/contact') ||
    pagePath.startsWith('/contact') ||
    srcLow.includes('contact') ||
    hasSubject
  ) {
    return 'contact';
  }
  return 'appointment';
}

export function buildCompleteFieldList(
  row: RowDataPacket,
  raw: Record<string, unknown>
): FormReportFieldItem[] {
  const fields: FormReportFieldItem[] = [];
  const seen = new Set<string>();

  if (Array.isArray(raw.form_fields) && raw.form_fields.length > 0) {
    for (const item of raw.form_fields) {
      if (item && typeof item === 'object') {
        const obj = item as Record<string, unknown>;
        const name = String(obj.name || '').trim();
        const label = String(
          obj.label || humanizeLabel(name || 'Field')
        ).trim();
        const value = String(obj.value ?? '').trim();
        if (value) {
          fields.push({ label, name: name || label, value });
          if (name) seen.add(name.toLowerCase());
        }
      }
    }
  }

  const ensure = (label: string, name: string, val: unknown) => {
    if (val === null || val === undefined) return;
    const sv = String(val).trim();
    if (!sv || seen.has(name.toLowerCase())) return;
    seen.add(name.toLowerCase());
    fields.push({ label, name, value: sv });
  };

  if (fields.length === 0) {
    ensure('Name', 'name', row.customer_name);
    ensure('Phone Number', 'phone', raw.raw_phone || row.phone);
    ensure('Email', 'email', row.email);
    ensure('Subject', 'subject', raw.subject);
    const msgStr = raw.message ? String(raw.message).trim() : '';
    const modelStr = row.model ? String(row.model).trim() : '';
    if (raw.service) {
      ensure('Service / Treatment', 'service', raw.service);
    } else if (
      modelStr &&
      modelStr !== msgStr &&
      modelStr !== String(raw.subject || '')
    ) {
      ensure('Service / Treatment', 'model', modelStr);
    }
    if (
      raw.preferred_date &&
      !String(raw.preferred_date).startsWith('1969-') &&
      !String(raw.preferred_date).startsWith('1970-01-01')
    ) {
      ensure('Preferred Date', 'preferred_date', raw.preferred_date);
    }
    ensure('Preferred Time', 'preferred_time', raw.preferred_time);
    ensure('Form Type', 'type', raw.form_type || raw.type);
    ensure('Location', 'location', row.location);
    ensure('Message', 'message', raw.message);
  }

  const metaSkip = new Set([
    'form_fields',
    'submitted_fields',
    'form_category',
    'table_name',
    'form_name',
    'form_id',
    'form_type',
    'form_action',
    'page_url',
    'page_path',
    'page_title',
    'raw_phone',
    'crm_status',
    'original_status',
    'gclid',
    'gbraid',
    'wbraid',
    'utm_source',
    'utm_medium',
    'utm_campaign',
    'utm_term',
  ]);

  for (const [k, v] of Object.entries(raw)) {
    const low = k.toLowerCase();
    if (metaSkip.has(low) || seen.has(low)) continue;
    if (v !== null && v !== undefined && typeof v !== 'object') {
      const sv = String(v).trim();
      if (
        sv &&
        !sv.startsWith('1969-12-31') &&
        !sv.startsWith('1970-01-01T00:00')
      ) {
        seen.add(low);
        fields.push({ label: humanizeLabel(k), name: k, value: sv });
      }
    }
  }

  return fields;
}

export function resolveRowStatus(
  row: RowDataPacket,
  raw: Record<string, unknown>
): 'Scheduled' | 'Not Scheduled' | 'No Status' {
  if (row.portal_is_scheduled || row.portal_lead_status) {
    return normalizeLeadScheduleStatus(
      row.portal_is_scheduled ? String(row.portal_is_scheduled) : null,
      row.portal_lead_status ? String(row.portal_lead_status) : null
    );
  }
  const savedCrm = String(raw.crm_status || raw.original_status || '').trim();
  if (savedCrm === 'Scheduled' || savedCrm.toLowerCase() === 'visited') {
    return 'Scheduled';
  }
  if (
    savedCrm === 'Not Scheduled' ||
    savedCrm.toLowerCase() === 'not visited'
  ) {
    return 'Not Scheduled';
  }
  return 'No Status';
}

export function parseMysqlUtcToMs(val: unknown): number {
  if (!val) return 0;
  if (val instanceof Date) return val.getTime();
  const s = String(val).trim();
  const iso = s.includes('T')
    ? s.endsWith('Z')
      ? s
      : `${s}Z`
    : `${s.replace(' ', 'T')}Z`;
  const ms = new Date(iso).getTime();
  return Number.isFinite(ms) ? ms : 0;
}

export function mapDatabaseRowToFormReport(
  r: RowDataPacket
): FormReportLeadRow & { _epochMs: number } {
  const raw = parseJsonSafe<Record<string, unknown>>(r.raw_data, {});
  const sourceStr = String(r.source || 'Website');
  const formCat = classifyFormCategory(raw, sourceStr);
  const allFields = buildCompleteFieldList(r, raw);
  const leadStatus = resolveRowStatus(r, raw);

  const submittedRaw = r.event_created_at || r.received_at;
  const epochMs = parseMysqlUtcToMs(submittedRaw);
  const rawPrefDate = raw.preferred_date
    ? String(raw.preferred_date).trim()
    : null;
  const cleanPrefDate =
    rawPrefDate &&
    !rawPrefDate.startsWith('1969-') &&
    !rawPrefDate.startsWith('1970-01-01')
      ? rawPrefDate
      : null;

  return {
    id: Number(r.id),
    portalLeadId: r.portal_lead_id ? Number(r.portal_lead_id) : null,
    websiteId: String(r.website_id),
    websiteName: String(r.website_name || r.website_id),
    dealerId: r.dealer_id ? Number(r.dealer_id) : null,
    dealerName: r.dealer_name ? String(r.dealer_name) : null,
    localLeadId: String(r.local_lead_id),
    formCategory: formCat,
    formCategoryLabel: CATEGORY_LABELS[formCat],
    formName: String(raw.form_name || CATEGORY_LABELS[formCat]),
    formType:
      raw.form_type || raw.type ? String(raw.form_type || raw.type) : null,
    formId: raw.form_id ? String(raw.form_id) : null,
    formAction: raw.form_action ? String(raw.form_action) : null,
    customerName: String(r.customer_name || ''),
    phone: String(r.phone || ''),
    rawPhone: String(raw.raw_phone || r.phone || ''),
    email: r.email ? String(r.email) : null,
    subject: raw.subject ? String(raw.subject) : null,
    service: raw.service
      ? String(raw.service)
      : r.model &&
          String(r.model) !== String(raw.message || '') &&
          String(r.model) !== String(raw.subject || '')
        ? String(r.model)
        : null,
    preferredDate: cleanPrefDate,
    preferredTime: raw.preferred_time ? String(raw.preferred_time) : null,
    location: r.location ? String(r.location) : null,
    message: raw.message ? String(raw.message) : null,
    pageUrl: raw.page_url ? String(raw.page_url) : null,
    pagePath: raw.page_path ? String(raw.page_path) : null,
    pageTitle: raw.page_title ? String(raw.page_title) : null,
    source: sourceStr,
    leadStatus,
    lastRemark: r.portal_last_remark ? String(r.portal_last_remark) : null,
    allFields,
    rawData: raw,
    submittedAt: String(submittedRaw),
    submittedAtIst:
      formatIstTimestamp(submittedRaw ? String(submittedRaw) : null) ||
      String(submittedRaw),
    receivedAt: String(r.received_at),
    receivedAtIst:
      formatIstTimestamp(r.received_at ? String(r.received_at) : null) ||
      String(r.received_at),
    _epochMs: epochMs,
  };
}
