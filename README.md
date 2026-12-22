# Dealership Advertising & Lead Analytics — Google Ads + Meta Ads (Next.js + MySQL)

A centralized, multi-dealership advertising analytics and lead management platform built with **Next.js (App Router)**, **TypeScript**, **Tailwind CSS**, **MySQL (`mysql2`)**, **Google Auth Library (OAuth 2.0 + PKCE)**, **Google Ads REST API (`googleAds:searchStream`)**, **Recharts**, and **Day.js**.

---

## Key Capabilities

- **Multi-Dealership & MCC Support**: Connect standalone Google Ads accounts or Manager Accounts (MCC) via OAuth 2.0 (CSRF + PKCE S256) or pre-issued refresh tokens verified live against Google Ads REST API before saving.
- **September 9, 2026 Developer Token Sunset Compliant**: Does **not** require a legacy Google Ads developer token. Access is governed directly by your Google Cloud Project's approved Google Ads API access level.
- **Account-Native Currency & Timezone Reporting**: Automatically syncs each Google Ads account's `currency_code` and IANA `time_zone` (never assumes `INR` or `USD`) and evaluates *Today*, *Yesterday*, *Current Month*, and *Previous Month* spending in each account's reporting timezone.
- **Reporting-Only Campaign Analytics**: Full GAQL retrieval of campaign budgets, bidding strategies, schedules, impressions, clicks, CTR, average CPC, spend, conversions, conversion rate, cost/conversion, conversion value, filtering, sorting, pagination, and CSV export.
- **Dual-Source Google Ads Lead Management**:
  1. **Google Ads Lead Form Submissions**: Retrieved via GAQL (`lead_form_submission_data`) on a server-side schedule **and** near-real-time via official Google Ads Lead Form Webhooks (`POST /api/google-ads/leads/webhook?accountId=<ID>`) with `google_key` verification.
  2. **Website-Generated Leads**: Stored directly in MySQL (`POST /api/google-ads/leads`) with `GCLID`, `GBRAID`, and `WBRAID` capture, explicit PII & ad-identifier consent enforcement, SHA-256 deduplication, and CRM status workflow (`New`, `Contacted`, `Qualified`, `Converted`, `Lost`).
- **Combined Google Ads & Meta Ads Analytics**: Unified cross-platform Spend, Impressions, Clicks, Verified Leads, Cost Per Lead, and Dealership-wise breakdowns, while keeping platform-specific conversion metrics strictly separated.
- **Enterprise Security**: AES-256-GCM encryption at rest for refresh tokens and webhook secrets, `scrypt` password hashing, HTTP-only RBAC sessions (`super_admin`, `dealer_admin`, `analyst`, `viewer`), dealership row-level isolation, and token-redacting error handlers.

---

## 1. Local Installation & Configuration

### Step 1: Install Dependencies

From the project directory (`c:\Users\IPOPI\Desktop\google leads`):

```bash
npm install
```

### Step 2: Create `.env.local`

Copy `.env.example` to `.env.local`:

```bash
cp .env.example .env.local
```

Generate three strong 32-byte hex secrets (using Node.js):

```bash
node -e "console.log('TOKEN_ENCRYPTION_KEY=' + require('crypto').randomBytes(32).toString('hex'))"
node -e "console.log('AUTH_SESSION_SECRET=' + require('crypto').randomBytes(32).toString('hex'))"
node -e "console.log('CRON_SECRET=' + require('crypto').randomBytes(32).toString('hex'))"
```

Fill in `.env.local`:

- `MYSQL_HOST`, `MYSQL_PORT`, `MYSQL_USER`, `MYSQL_PASSWORD`, `MYSQL_DATABASE`
- `TOKEN_ENCRYPTION_KEY` (64 hex chars — encrypts OAuth refresh tokens with AES-256-GCM)
- `AUTH_SESSION_SECRET` & `CRON_SECRET`
- `INITIAL_ADMIN_EMAIL` & `INITIAL_ADMIN_PASSWORD` (minimum 8 characters; creates your initial `super_admin` user during migration)
- `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`

---

## 2. Google Cloud Project & Google Ads API Setup

1. Open [Google Cloud Console](https://console.cloud.google.com/) and select your project.
2. Navigate to **APIs & Services → Library** and enable **Google Ads API** (`googleads.googleapis.com`).
3. Verify your **Google Ads API Access Level** (Explorer, Basic, or Standard) under the Google Ads API Overview page in Google Cloud Console.
   - *Note:* Google sunset legacy developer tokens on **September 9, 2026**. `GOOGLE_ADS_DEVELOPER_TOKEN` is completely optional and ignored by Google's servers.
4. Go to **APIs & Services → OAuth consent screen** and add the scope:
   - `https://www.googleapis.com/auth/adwords`
   - `https://www.googleapis.com/auth/userinfo.email`
5. Go to **APIs & Services → Credentials → Create Credentials → OAuth client ID** (`Web application`):
   - **Authorized redirect URIs**:
     - Local: `http://localhost:3000/api/google-ads/callback`
     - Production: `https://your-domain.com/api/google-ads/callback`
6. Paste the issued **Client ID** (`GOOGLE_CLIENT_ID`) and **Client Secret** (`GOOGLE_CLIENT_SECRET`) into `.env.local`.

---

## 3. MySQL Migration & Running Locally

Run the MySQL schema migration and super-admin bootstrap:

```bash
npm run db:migrate
```

Start the Next.js development server:

```bash
npm run dev
```

Open `http://localhost:3000`, sign in with your `INITIAL_ADMIN_EMAIL` and `INITIAL_ADMIN_PASSWORD`, go to **Accounts & Sync**:
1. Click **+ Add Dealership** to register your dealership(s) and copy each dealership's `X-Dealer-Api-Key`.
2. Click **Connect with Google OAuth 2.0** (or **Connect via Refresh Token & Customer ID**) to link Google Ads accounts or MCC child accounts.
3. Click **Sync** (or **Backfill** for historical dates) to verify live Google Ads API requests and populate campaigns, daily expenditure, and lead forms.

---

## 4. API Endpoints Reference

| Group | Method & Route | Purpose |
|---|---|---|
| **Google OAuth** | `GET /api/google-ads/auth` | Start OAuth 2.0 PKCE + CSRF flow (`?dealerId=1`) |
| **Google OAuth** | `GET /api/google-ads/callback` | Validate CSRF/PKCE, encrypt refresh token, discover MCC/accounts |
| **Google OAuth** | `POST /api/google-ads/disconnect` | Revoke & wipe stored refresh token |
| **Accounts** | `GET /api/google-ads/accounts` | List authorized accounts (never exposes tokens) |
| **Accounts** | `POST /api/google-ads/accounts` | Link OAuth discovered accounts or verify & connect credentials |
| **Accounts** | `GET /api/google-ads/accounts/[id]` | Account health, counts & sync history |
| **Campaigns** | `GET /api/google-ads/campaigns` | Search, filter, sort, paginate & CSV export (`?format=csv`) |
| **Campaigns** | `GET /api/google-ads/campaigns/[id]` | Detailed campaign metadata & daily series |
| **Reports** | `GET /api/google-ads/reports/summary` | 7 KPI summary metrics & multi-currency breakdown |
| **Reports** | `GET /api/google-ads/reports/daily` | Daily performance & lead series |
| **Reports** | `GET /api/google-ads/reports/spending` | Today, Yesterday, Current/Previous Month, Campaign & Daily spend |
| **Reports** | `GET /api/google-ads/reports/conversions` | Conversion efficiency & lead funnel comparison |
| **Leads** | `GET /api/google-ads/leads` | Filter, search & export leads (`?format=csv`) |
| **Leads** | `POST /api/google-ads/leads` | Store website-generated leads (`X-Dealer-Api-Key` + consent enforcement) |
| **Leads** | `GET /api/google-ads/leads/[id]` | Single lead details, click IDs & custom answers |
| **Leads** | `PATCH /api/google-ads/leads/[id]` | Update lead status (`New`, `Contacted`, `Qualified`, `Converted`, `Lost`) |
| **Leads Webhook** | `POST /api/google-ads/leads/webhook` | Near-real-time Google Ads Lead Form Webhook (`?accountId=123`) |
| **Sync** | `POST /api/google-ads/sync` | Incremental/historical sync (Admin session or `Bearer <CRON_SECRET>`) |
| **Sync** | `GET /api/google-ads/sync/status` | `google_ads_sync_logs`, scheduler state & quota utilization |
| **Combined** | `GET /api/analytics/combined` | Combined `All Platforms` / `Google Ads` / `Meta Ads` analytics |

---

## 5. Production Deployment Instructions

### 1. Build & Run

```bash
npm ci
npm run db:migrate
npm run build
NODE_ENV=production npm run start
```

### 2. HTTPS, Cookies & MySQL Security

- Serve behind an HTTPS reverse proxy (Nginx / Cloudflare / AWS ALB) and set `NEXT_PUBLIC_APP_URL=https://your-production-domain.com` and `GOOGLE_REDIRECT_URI=https://your-production-domain.com/api/google-ads/callback`.
- With `NODE_ENV=production`, session and OAuth CSRF cookies automatically enable the `Secure` flag alongside `HttpOnly` and `SameSite=Lax`.
- Enable `MYSQL_SSL=true` when connecting to managed cloud MySQL databases (Cloud SQL, RDS, PlanetScale, Azure MySQL).
- Back up `TOKEN_ENCRYPTION_KEY` in your secret manager (AWS Secrets Manager / GCP Secret Manager / HashiCorp Vault). Rotating `TOKEN_ENCRYPTION_KEY` requires reconnecting OAuth accounts.

### 3. Server-Side Automatic Synchronization

- **Long-Running Node.js Server (PM2 / Docker / VPS)**:
  - Keep `ENABLE_INTERNAL_SCHEDULER=true`. Next.js `src/instrumentation.ts` automatically starts the Node.js background scheduler on server boot (Campaigns & Daily Spending every **30 minutes**, Lead Form polling every **15 minutes**).
- **External OS Cron / Serverless Deployment**:
  - Set `ENABLE_INTERNAL_SCHEDULER=false` if using external cron exclusively, and schedule `npm run sync:worker` every 30 minutes (plus `--type=lead_forms` every 15 minutes):
  ```cron
  */30 * * * * cd /srv/dealership-ads-analytics && /usr/bin/node scripts/sync-cron.mjs --type=incremental >> /var/log/google-ads-sync.log 2>&1
  */15 * * * * cd /srv/dealership-ads-analytics && /usr/bin/node scripts/sync-cron.mjs --type=lead_forms >> /var/log/google-ads-leads-sync.log 2>&1
  ```
  - On **Windows Server Task Scheduler**, run `node.exe scripts\sync-cron.mjs --type=incremental` every 30 minutes.
