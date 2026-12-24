# Postman API Run Guide — Google Ads, Leads CRM & Dental Form Reports Portal

This folder includes ready-to-import Postman Collections and Environments covering all **Next.js Frontend, Website Form Reports, Central Dental Webhook, Real-Time Client Notification, and FCM Token APIs** (**49 HTTP operations across 11 folders**):

- **Complete Portal Collection:** `postman/google-leads-portal.postman_collection.json`
- **Standalone Dental Form Reports, Webhooks & Notifications Collection:** `docs/postman/Dental_Central_Webhook_System.postman_collection.json`
- **Live Vercel Environment:** `postman/production-vercel.postman_environment.json` (`https://google-leads-ten.vercel.app`)
- **Local Dev Environment:** `postman/local.postman_environment.json` (`http://localhost:3000`)

---

## 1. Quick Import & Setup in Postman

1. Open **Postman** and click **Import** (top-left).
2. Select **`postman/google-leads-portal.postman_collection.json`** (and optionally **`postman/production-vercel.postman_environment.json`**).
3. Open the collection's **Variables** tab and verify:
   - **`baseUrl`**: `https://google-leads-ten.vercel.app` *(shares the same Hostinger MySQL DB as existing dental embed `<script>` tags on `https://google-leads-ak4z.vercel.app`)*
   - **`username`**:
     - Super Admin: `ipopidental`
     - Or any dental clinic username: `caredental`, `parkrow`, `brightwhite`, `mainstreet`, `bryan`, `bliss`, `deluxekilgore`, `deluxenacogdoches`, `sweetsmiles`, `primedental`, `brownfield02`, `compassiondental`, `brownfielddental`, `lamesadental`, `seminoledental`
   - **`password`**: Enter the password for that username, then click **Save** (`Ctrl+S`).

---

## 2. Authentication in Postman (Auto-Saved Bearer Token + Login FCM Token)

1. Run **`1. Authentication -> 1.2 Sign In (Run This First)`** (`POST {{baseUrl}}/api/auth/login`).
   - Send optional **`fcmToken`** (`platform`: `"android" | "ios" | "web"`, `deviceId`, `deviceName`) right in the login JSON body to register/refresh the device FCM token during login (omitting `fcmToken` still logs in normally).
2. Postman's built-in Test script automatically saves `token` into `{{authToken}}`, auto-saves `fcmToken.id` into `{{fcmTokenId}}` (when returned), and attaches `Authorization: Bearer {{authToken}}` to all authenticated requests in Folders **1–11**.

---

## 3. Folders & Endpoints Overview

### Folders 1–7 — Core Google Ads & Leads CRM APIs
- **Folder 1 — Authentication**: `GET /api/auth/session`, `POST /api/auth/login`, `POST /api/auth/logout`
- **Folder 2 — Shared Layout & Account Scope**: `GET/POST /api/dealers`, `GET/POST /api/google-ads/accounts`
- **Folder 3 — Overview & Lead Qualification Reports**: `GET /api/google-ads/reports/summary`, `/spending`, `/daily`
- **Folder 4 — Campaigns**: `GET /api/google-ads/campaigns`, `GET /api/google-ads/campaigns/{{campaignDbId}}`
- **Folder 5 — Leads CRM & Remarks**: `GET/POST /api/google-ads/leads`, `GET/PATCH /api/google-ads/leads/{{leadId}}` (`leadStatus`: `"Scheduled" | "Not Scheduled" | "No Status"`)
- **Folder 6 — Accounts & Google Ads Sync**: `POST /api/google-ads/sync`, `GET /api/google-ads/sync/status`, `GET /api/google-ads/auth`, `POST /api/google-ads/disconnect`
- **Folder 7 — Dealership Access & Users**: `GET/POST /api/users`, `PATCH/DELETE /api/users/{{userId}}`

---

### Folder 8 — Dental Website Form Reports (Complete Form Details)
Covers all 4 dental website form report modules (`appointment`, `banner_appointment`, `request_appointment`, `contact`, plus `daily_leads` 10:00 AM – 10:00 AM IST queue) across all 16 connected dental websites (`CARE_DENTAL`, `PARK_ROW_DENTAL`, `SWEET_SMILES_DENTAL`, `BRYAN_NAVASOTA_DENTAL`, `BRIGHT_WHITE_DENTAL`, `MAIN_STREET_DENTAL`, `BROWNFIELD_DENTAL`, `SEMINOLE_DENTAL`, etc.):

- **`8.1 GET /api/webhooks/form-reports?websiteId=ALL&category=all&status=all&rangeMode=all&page=1&pageSize=25`**
  - Returns `summary` (`selectedTotal`, `thisMonthTotal`, `allTimeTotal`, `dailyPendingCount`, and `modules` counts for `appointment`, `banner_appointment`, `request_appointment`, `contact`) plus paginated `leads` with complete `allFields` (`[{ label, name, value }]`). Auto-saves `{{formReportId}}`.
- **`8.2 GET /api/webhooks/form-reports?websiteId={{websiteId}}&category=banner_appointment&rangeMode=all`**
  - Filters form submissions for a specific dental website and form module (`appointment` | `banner_appointment` | `request_appointment` | `contact` | `daily_leads`).
- **`8.3 GET /api/webhooks/form-reports?websiteId=ALL&category=all&rangeMode=all&format=csv`**
  - Downloads a complete CSV report of all matching website form submissions.
- **`8.4 POST /api/webhooks/form-reports`**
  - Submits / creates a Dental Website Form Report Lead directly via REST API (authenticates with either `Authorization: Bearer {{authToken}}` or `X-Webhook-Api-Key: {{webhookApiKey}}`):
  ```json
  {
    "websiteId": "CARE_DENTAL",
    "formCategory": "banner_appointment",
    "formType": "home_banner",
    "formName": "Request an Appointment",
    "name": "Sarah Jenkins",
    "phone": "(940) 555-0148",
    "email": "sarah.jenkins@example.com",
    "subject": "Dental Implant Consultation",
    "service": "Dental Implants",
    "preferredDate": "2026-12-24",
    "preferredTime": "10:30 AM",
    "location": "Mineral Wells, TX",
    "message": "Looking to schedule a dental implant consultation next week.",
    "pageUrl": "https://www.caredentaltx.com/"
  }
  ```
- **`8.5 GET /api/webhooks/form-reports/{{formReportId}}`**
  - Fetches complete form submission fields, page metadata, status, and stacked CRM `remarks` for a single form submission.
- **`8.6 PATCH /api/webhooks/form-reports/{{formReportId}}`**
  - Updates `leadStatus` (`"Scheduled" | "Not Scheduled" | "No Status"`), `isNewPatient` (`"Yes" | "No"`), and appends an optional `remark`.
- **`8.7 DELETE /api/webhooks/form-reports/{{formReportId}}`** *(Super Admin)*
  - Deletes a test form submission cleanly from `leads`, `google_ads_leads`, and `webhook_events`.
- **`8.8 POST /api/webhooks/form-capture`**
  - Domain-verified browser form intake endpoint used by the `<script>` embed collector.
- **`8.9 GET /api/webhooks/embed/{{websiteId}}?v=5`**
  - Fetches the live universal JavaScript form auto-capture script for any connected dental website.

---

### Folder 9 — Central Dental Webhooks Administration *(Super Admin)*
- **`9.1 GET /api/webhooks/websites`** — Lists all 16 connected dental clinic websites and auto-saves `{{websiteDbId}}` & `{{websiteId}}`.
- **`9.2 POST /api/webhooks/websites`** — `{ "action": "connect_all_dental" }` auto-connects eligible dental clinic accounts.
- **`9.3 GET /api/webhooks/websites/{{websiteDbId}}`** — Returns single website setup instructions, recent logs, and recent leads.
- **`9.4 PATCH /api/webhooks/websites/{{websiteDbId}}`** — `{ "action": "reveal_key" }` reveals the website's `whk_dental_*` API key and **auto-saves `{{webhookApiKey}}`** so `9.5` works immediately.
- **`9.5 POST /api/webhooks/receive`** — Delivers an authenticated server-to-server webhook payload with `X-Webhook-Api-Key: {{webhookApiKey}}`.
- **`9.6 GET /api/webhooks/logs?page=1&pageSize=25`** — Views webhook delivery logs and statistics in `Asia/Kolkata` (`IST`).
- **`9.7 POST /api/webhooks/retry`** — Manually retries a webhook delivery log entry (`{ "logId": {{webhookLogId}} }`).
- **`9.8 POST /api/webhooks/outbox`** — Processes due outgoing retry queue items (`{ "action": "process_due", "batchSize": 25 }`).

---

### Folder 10 — Real-Time Client Notifications
Client-scoped real-time notifications triggered whenever a new website form submission (`leads`) or Google Ads lead (`google_ads_leads` where `lead_source = 'google_lead_form'`) arrives for a clinic:

- **`10.1 GET /api/notifications?limit=25`** — Returns `{ success, unreadCount, latestId, notifications }` strictly scoped to the signed-in client's clinic(s) (or all clinics for `super_admin`). Also performs an idempotent 24-hour sync from `leads` and `google_ads_leads` so leads captured by any deployment sharing the same MySQL DB trigger notifications automatically. Auto-saves `{{notificationId}}`.
- **`10.2 GET /api/notifications?dealerId={{dealerId}}&limit=25`** — Filters notifications to a single client (`dealerId`, Super Admin only).
- **`10.3 PATCH /api/notifications`** — Marks a single notification as read:
  ```json
  { "id": {{notificationId}} }
  ```
- **`10.4 PATCH /api/notifications`** — Marks all visible unread notifications as read (optional `"dealerId": {{dealerId}}` for Super Admin):
  ```json
  { "markAll": true }
  ```

---

### Folder 11 — FCM Push Device Tokens (Placeholder API)
Backend device-token endpoints ready for Firebase Cloud Messaging (Admin SDK push sending is not wired up yet until `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, and `FIREBASE_PRIVATE_KEY` are added):

- **`11.1 POST /api/notifications/fcm-token`** — Registers or refreshes a device FCM token (`fcmToken`, `platform`: `"android" | "ios" | "web"`, optional `deviceId`, `deviceName`, `dealerId`). Auto-saves `{{fcmTokenId}}`.
- **`11.2 GET /api/notifications/fcm-token`** — Lists active masked FCM device tokens visible to the signed-in user and reports `fcmPushConfigured`.
- **`11.3 DELETE /api/notifications/fcm-token`** — Deactivates a token by `{ "id": {{fcmTokenId}} }`, `{ "fcmToken": "{{fcmToken}}" }`, or query params `?id=...` / `?fcmToken=...`.
