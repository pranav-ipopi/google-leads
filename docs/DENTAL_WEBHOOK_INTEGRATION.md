# Central Dental Webhook Integration System (100% Next.js + TypeScript)

## 1. Architecture Overview

The **Central Dental Webhook Integration System** is built **100% in Next.js (App Router + TypeScript)** and connects external Next.js dental clinic websites to the central portal through one authenticated webhook receiver:

- **Central Receiver Endpoint**: `POST /api/webhooks/receive`
- **Outgoing Next.js Outbox & Retry Worker Endpoint**: `GET` / `POST /api/webhooks/outbox`
- **Admin Management Dashboard**: `/dashboard/webhooks` (Super Admin)
- **Automatic Clinic Portal Sync**: When a registered dental website is linked to a Dental Clinic workspace (`dealer_id`), every received website lead is stored centrally in `leads` **and** synced idempotently into that clinic's **Leads CRM (`/dashboard/leads`)** as a `Web Form` lead (`No Status` → `Scheduled` / `Not Scheduled`).
- **Dental-Only Scope**: Restricted strictly to **dental-based websites** (`site_category = 'dental'`). Non-dental/automotive registrations are rejected (`HTTP 422 DENTAL_SITE_ONLY`).
- **Timezone**: `Asia/Kolkata` (`IST`, `+05:30`).

---

## 2. Database Tables (`database/migrations/002_dental_webhook_system.sql` & `003_nextjs_webhook_outbox.sql`)

| Table | Purpose | Key Constraints |
| --- | --- | --- |
| `websites` | Registered Next.js dental websites, SHA-256 `api_key_hash`, masked `api_key_prefix`, `supported_events`, `field_mapping`, `status`, and `last_webhook_received`. | `UNIQUE (website_id)` |
| `leads` | Centrally received dental website leads. | `UNIQUE (website_id, local_lead_id)` |
| `webhook_events` | Idempotent incoming event ledger (`pending`, `processed`, `duplicate`, `failed`, `retry_count`). | `UNIQUE (website_id, event_id)` |
| `webhook_logs` | Immutable delivery audit trail (`request_status`, `response_code`, `processing_time_ms`, sanitized `payload_snapshot`, redacted `error_message`). | Indexed by `(website_id, created_at)` |
| `webhook_outbox_queue` | Native Next.js outgoing webhook queue with exponential-backoff retries (`attempt_count`, `next_retry_at`, `status`). | `UNIQUE (event_id)` |

Apply migrations with:

```bash
npm run db:migrate
```

---

## 3. Integrating an External Next.js Dental Website

### Step 1: Register the Dental Website in `/dashboard/webhooks`
1. Sign in as **Super Admin** and open **Administration → Dental Webhooks** (`/dashboard/webhooks`).
2. Click **Register Dental Website**, enter the **Dental Website Name**, **Unique Website ID** (e.g. `CARE_DENTAL`), **Website URL**, and optionally select the linked **Dental Clinic Workspace**.
3. Copy the one-time `.env.local` block immediately.

### Step 2: Configure `.env.local` on the Dental Website (Next.js)
```ini
WEBHOOK_URL="https://google-leads-ak4z.vercel.app/api/webhooks/receive"
WEBHOOK_WEBSITE_ID="CARE_DENTAL"
WEBHOOK_API_KEY="whk_dental_your_unique_secret_key"
```

### Step 3: Add the Next.js Webhook Sender to Your Dental Website
Choose either of the two pure Next.js TypeScript senders included in this repository:

- **Option A — Zero-Dependency Drop-In Client** (`src/lib/webhooks/external-nextjs-website-client.ts`): Copy this single file into your external Next.js website (`src/lib/dental-webhook.ts`). Uses built-in `fetch` + automatic exponential backoff.
- **Option B — MySQL Outbox Queue Sender** (`src/lib/webhooks/nextjs-sender.ts` + `/api/webhooks/outbox`): Persists outgoing events into `webhook_outbox_queue` in MySQL and processes background retries automatically via the Next.js scheduler or Vercel Cron (`POST /api/webhooks/outbox` with `Authorization: Bearer <CRON_SECRET>`).

Example Next.js App Router lead form handler (`src/app/api/enquiry/route.ts`) on the external dental website:

```ts
import { NextRequest, NextResponse } from 'next/server';
import { pushLeadToCentralDentalWebhook } from '@/lib/dental-webhook';

export async function POST(request: NextRequest) {
  const body = await request.json();

  // 1. Existing local database insert on the dental website (unchanged)
  const localLeadId = await saveLeadInWebsiteDb(body);

  // 2. Push to central Next.js webhook receiver (fault-isolated, non-throwing)
  await pushLeadToCentralDentalWebhook({
    local_lead_id: localLeadId,
    name: body.patientName,
    phone: body.phone,
    email: body.email,
    model: body.treatment,
    location: body.branch,
    source: 'Website',
  });

  return NextResponse.json({ success: true, leadId: localLeadId });
}
```

---

## 4. Central Webhook API (`POST /api/webhooks/receive`)

### Headers
- `Content-Type: application/json`
- `X-Webhook-Api-Key: <unique_website_api_key>` (also supports `X-Api-Key` or `Authorization: Bearer <key>`)

### Standard Payload
```json
{
  "event_id": "care_dental_new_lead_1051",
  "website_id": "CARE_DENTAL",
  "event": "new_lead",
  "data": {
    "local_lead_id": 1051,
    "name": "Rahul Sharma",
    "phone": "9876543210",
    "email": "rahul@gmail.com",
    "model": "Dental Implant Consultation",
    "location": "Weatherford",
    "source": "Website"
  },
  "created_at": "2026-12-18T09:30:00+05:30"
}
```

### Automatic Field Mapping
| Standard Field | Recognized External Dental Column Aliases |
| --- | --- |
| `data.local_lead_id` | `local_lead_id`, `lead_id`, `id`, `enquiry_id`, `inquiry_id`, `appointment_id`, `booking_id` |
| `data.name` | `name`, `customer_name`, `patient_name`, `full_name`, or `first_name` + `last_name` |
| `data.phone` | `phone`, `mobile`, `phone_number`, `mobile_no`, `contact_number`, `patient_phone`, `whatsapp` |
| `data.email` | `email`, `email_address`, `patient_email`, `customer_email` |
| `data.model` | `model`, `treatment`, `dental_service`, `service`, `service_name`, `treatment_type`, `procedure`, `concern` |
| `data.location` | `location`, `clinic_location`, `branch`, `clinic_branch`, `city`, `center` |
| `data.source` | `source`, `lead_source`, `enquiry_source`, `utm_source` (defaults to `"Website"`) |
