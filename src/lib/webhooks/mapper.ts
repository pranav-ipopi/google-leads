import {
  ApiError,
  normalizePhoneNumber,
  sanitizeText,
  validateEmailAddress,
} from '@/lib/security/validation';
import { parseWebhookTimestampToUtcMysql } from '@/lib/webhooks/time';
import type {
  FieldMappingConfig,
  StandardWebhookPayload,
} from '@/types/webhooks';

export interface NormalizedWebhookEvent {
  standardPayload: StandardWebhookPayload;
  localLeadIdStr: string;
  eventCreatedAtUtcMysql: string;
  extraRawFields: Record<string, unknown>;
}

const DEFAULT_ALIASES: Record<keyof Required<FieldMappingConfig>, string[]> = {
  local_lead_id: [
    'local_lead_id',
    'lead_id',
    'id',
    'enquiry_id',
    'inquiry_id',
    'appointment_id',
    'booking_id',
    'patient_lead_id',
  ],
  name: [
    'name',
    'customer_name',
    'patient_name',
    'full_name',
    'fullname',
    'visitor_name',
    'client_name',
  ],
  phone: [
    'phone',
    'mobile',
    'phone_number',
    'mobile_number',
    'mobile_no',
    'contact_no',
    'contact_number',
    'patient_phone',
    'whatsapp',
    'tel',
  ],
  email: [
    'email',
    'email_address',
    'patient_email',
    'customer_email',
    'mail',
  ],
  model: [
    'model',
    'treatment',
    'dental_service',
    'service',
    'service_name',
    'treatment_name',
    'treatment_type',
    'procedure',
    'department',
    'concern',
    'appointment_for',
    'speciality',
  ],
  location: [
    'location',
    'clinic_location',
    'branch',
    'clinic_branch',
    'city',
    'center',
    'clinic_name',
    'address_city',
  ],
  source: [
    'source',
    'lead_source',
    'enquiry_source',
    'utm_source',
    'form_source',
    'channel',
  ],
};

function pickMappedValue(
  record: Record<string, unknown>,
  customField: string | undefined,
  aliases: string[]
): unknown {
  // Build case-insensitive lookup table for external dental website column names
  const lowerMap = new Map<string, unknown>();
  for (const [k, v] of Object.entries(record)) {
    lowerMap.set(k.trim().toLowerCase(), v);
  }

  const candidates = customField
    ? [customField.trim().toLowerCase(), ...aliases]
    : aliases;

  for (const key of candidates) {
    if (!key) continue;
    const val = lowerMap.get(key.toLowerCase());
    if (val !== undefined && val !== null && String(val).trim() !== '') {
      return val;
    }
  }
  return undefined;
}

/**
 * Validates and converts an incoming external Next.js dental website lead payload
 * (supporting both the standard schema and custom/aliased database column names)
 * into the canonical `StandardWebhookPayload` format.
 */
export function normalizeAndValidateWebhookPayload(
  rawBody: unknown,
  fallbackWebsiteId?: string | null,
  customMapping?: FieldMappingConfig | null
): NormalizedWebhookEvent {
  if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    throw new ApiError(
      400,
      'INVALID_PAYLOAD',
      'Webhook request body must be a JSON object.'
    );
  }

  const envelope = rawBody as Record<string, unknown>;

  const rawWebsiteId = sanitizeText(
    envelope.website_id ?? fallbackWebsiteId,
    64
  );
  if (!rawWebsiteId) {
    throw new ApiError(
      400,
      'MISSING_WEBSITE_ID',
      'Missing required field "website_id" in webhook payload.'
    );
  }
  const websiteId = rawWebsiteId.toUpperCase();

  const eventId = sanitizeText(
    envelope.event_id ?? envelope.eventId ?? envelope.delivery_id,
    191
  );
  if (!eventId) {
    throw new ApiError(
      400,
      'MISSING_EVENT_ID',
      'Missing required field "event_id" for idempotent duplicate protection.'
    );
  }

  const eventType =
    sanitizeText(envelope.event ?? envelope.event_type, 64)?.toLowerCase() ||
    'new_lead';

  // Extract `data` object (or support flat payloads if an external site posts flat columns)
  const dataObj: Record<string, unknown> =
    envelope.data &&
    typeof envelope.data === 'object' &&
    !Array.isArray(envelope.data)
      ? (envelope.data as Record<string, unknown>)
      : envelope;

  // 1. local_lead_id
  const rawLocalId = pickMappedValue(
    dataObj,
    customMapping?.local_lead_id,
    DEFAULT_ALIASES.local_lead_id
  );
  if (
    rawLocalId === undefined ||
    rawLocalId === null ||
    String(rawLocalId).trim() === ''
  ) {
    throw new ApiError(
      400,
      'MISSING_LOCAL_LEAD_ID',
      'Missing required field "data.local_lead_id" (or mapped local database ID).'
    );
  }
  const localLeadIdStr = String(rawLocalId).trim().slice(0, 128);
  const numericLocalId = Number(localLeadIdStr);
  const canonicalLocalId: string | number =
    Number.isInteger(numericLocalId) &&
    numericLocalId > 0 &&
    String(numericLocalId) === localLeadIdStr
      ? numericLocalId
      : localLeadIdStr;

  // 2. Customer / Patient Name (supports first_name + last_name composition too)
  let rawName = pickMappedValue(
    dataObj,
    customMapping?.name,
    DEFAULT_ALIASES.name
  );
  if (!rawName) {
    const first = sanitizeText(
      dataObj.first_name ?? dataObj.fname ?? dataObj.firstname,
      90
    );
    const last = sanitizeText(
      dataObj.last_name ?? dataObj.lname ?? dataObj.lastname,
      90
    );
    if (first || last) {
      rawName = [first, last].filter(Boolean).join(' ');
    }
  }
  const customerName = sanitizeText(rawName, 191);
  if (!customerName) {
    throw new ApiError(
      400,
      'MISSING_CUSTOMER_NAME',
      'Missing required field "data.name" (patient / customer name).'
    );
  }

  // 3. Phone Number
  const rawPhone = pickMappedValue(
    dataObj,
    customMapping?.phone,
    DEFAULT_ALIASES.phone
  );
  const phone = normalizePhoneNumber(
    rawPhone !== undefined && rawPhone !== null ? String(rawPhone) : null
  );
  if (!phone) {
    throw new ApiError(
      400,
      'INVALID_PHONE',
      'Missing or invalid "data.phone" (must contain 6 to 24 digits).'
    );
  }

  // 4. Optional Email
  const rawEmail = pickMappedValue(
    dataObj,
    customMapping?.email,
    DEFAULT_ALIASES.email
  );
  let email: string | null = null;
  if (rawEmail !== undefined && rawEmail !== null && String(rawEmail).trim()) {
    email = validateEmailAddress(String(rawEmail));
  }

  // 5. Dental Treatment / Service / Model
  const rawModel = pickMappedValue(
    dataObj,
    customMapping?.model,
    DEFAULT_ALIASES.model
  );
  const model = sanitizeText(rawModel, 191);

  // 6. Clinic Location / Branch / City
  const rawLocation = pickMappedValue(
    dataObj,
    customMapping?.location,
    DEFAULT_ALIASES.location
  );
  const location = sanitizeText(rawLocation, 191);

  // 7. Lead Source
  const rawSource = pickMappedValue(
    dataObj,
    customMapping?.source,
    DEFAULT_ALIASES.source
  );
  const source = sanitizeText(rawSource, 128) || 'Website';

  // 8. Event Timestamp (parsed in Asia/Kolkata when offset omitted)
  const { utcMysql, isoIst } = parseWebhookTimestampToUtcMysql(
    envelope.created_at ?? dataObj.created_at ?? dataObj.submitted_at
  );

  // Preserve extra non-sensitive dental metadata (e.g., preferred_date, preferred_time, doctor, message)
  const knownKeys = new Set<string>(
    Object.values(DEFAULT_ALIASES)
      .flat()
      .map((k) => k.toLowerCase())
      .concat([
        'first_name',
        'last_name',
        'fname',
        'lname',
        'firstname',
        'lastname',
        'event_id',
        'website_id',
        'event',
        'created_at',
      ])
  );
  const extraRawFields: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(dataObj)) {
    if (!knownKeys.has(k.trim().toLowerCase()) && v !== undefined && v !== null) {
      extraRawFields[k] = typeof v === 'string' ? v.slice(0, 1000) : v;
    }
  }

  const standardPayload: StandardWebhookPayload = {
    event_id: eventId,
    website_id: websiteId,
    event: eventType,
    data: {
      local_lead_id: canonicalLocalId,
      name: customerName,
      phone,
      email,
      model,
      location,
      source,
    },
    created_at: isoIst,
  };

  return {
    standardPayload,
    localLeadIdStr,
    eventCreatedAtUtcMysql: utcMysql,
    extraRawFields,
  };
}
