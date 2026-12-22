import type { Metadata } from 'next';
import Link from 'next/link';
import {
  IconBuilding,
  IconCheckCircle,
  IconChevronLeft,
  IconGoogle,
  IconKey,
  IconLeads,
  IconLock,
  IconMail,
  IconShieldUsers,
} from '@/components/ui/Icons';
import { IpopiLogo } from '@/components/ui/IpopiLogo';

export const metadata: Metadata = {
  title: 'Privacy Policy — ipopi Google Ads & Leads Portal',
  description:
    'Privacy Policy, data security standards, and Google API Services User Data Policy compliance for the ipopi Google Ads & Leads Portal.',
};

const POLICY_SECTIONS = [
  { id: 'overview', label: '1. Overview & Scope' },
  { id: 'information-collected', label: '2. Information We Collect' },
  { id: 'how-we-use-data', label: '3. How We Use Information' },
  { id: 'google-api-compliance', label: '4. Google API Limited Use Policy' },
  { id: 'security-encryption', label: '5. Data Security & Encryption' },
  { id: 'cookies-sessions', label: '6. Cookies & Session Storage' },
  { id: 'data-sharing', label: '7. Data Sharing & Multi-Tenant Isolation' },
  { id: 'retention-revocation', label: '8. Data Retention & Access Revocation' },
  { id: 'your-rights', label: '9. Your Privacy Rights' },
  { id: 'contact', label: '10. Contact Us' },
] as const;

export default function PrivacyPolicyPage() {
  const lastUpdated = 'December 15, 2026';

  return (
    <div className="min-h-screen bg-[#f8fafc] text-slate-800">
      {/* Top Navigation Bar */}
      <header className="sticky top-0 z-30 border-b border-slate-200/80 bg-white/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-3.5 sm:px-6 lg:px-8">
          <Link
            href="/"
            className="flex items-center gap-3"
            aria-label="ipopi Google Ads & Leads Portal"
          >
            <IpopiLogo
              variant="light"
              className="h-10 w-auto object-contain"
            />
          </Link>

          <div className="flex items-center gap-2.5">
            <Link
              href="/dashboard"
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-bold text-slate-700 shadow-sm transition hover:border-slate-300 hover:bg-slate-50"
            >
              <IconChevronLeft className="h-3.5 w-3.5" />
              <span>Back to Portal</span>
            </Link>
            <Link
              href="/login"
              className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2 text-xs font-bold text-white shadow-sm transition hover:bg-blue-700"
            >
              <span>Sign In</span>
            </Link>
          </div>
        </div>
      </header>

      {/* Hero Banner */}
      <section className="border-b border-slate-200/80 bg-gradient-to-b from-white via-white to-slate-50/90">
        <div className="mx-auto max-w-6xl px-4 py-10 sm:px-6 sm:py-12 lg:px-8">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-blue-200 bg-blue-50 px-3 py-1 text-[11px] font-bold uppercase tracking-wider text-blue-700">
              <IconShieldUsers className="h-3.5 w-3.5" />
              Privacy &amp; Data Governance
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-[11px] font-bold text-emerald-700">
              <IconCheckCircle className="h-3.5 w-3.5" />
              Google API Limited Use Compliant
            </span>
            <span className="rounded-full border border-slate-200 bg-white px-3 py-1 text-[11px] font-semibold text-slate-500">
              Last Updated: {lastUpdated}
            </span>
          </div>

          <h1 className="mt-4 text-3xl font-extrabold tracking-tight text-slate-900 sm:text-4xl">
            Privacy Policy
          </h1>
          <p className="mt-3 max-w-3xl text-sm leading-relaxed text-slate-600 sm:text-base">
            This Privacy Policy explains how <strong>ipopi — Google Ads &amp; Leads Portal</strong>{' '}
            collects, uses, encrypts, and safeguards advertising analytics, billing telemetry, and
            customer lead records across connected Google Ads accounts, dealership/clinic workspaces,
            and authorized user sessions.
          </p>

          {/* Trust & Security Highlights */}
          <div className="mt-7 grid grid-cols-1 gap-3.5 sm:grid-cols-3">
            <div className="flex items-start gap-3 rounded-2xl border border-slate-200/80 bg-white p-4 shadow-card">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-blue-600">
                <IconGoogle className="h-4 w-4" />
              </div>
              <div>
                <div className="text-xs font-extrabold text-slate-900">
                  Read-Only Google Ads Reporting
                </div>
                <p className="mt-0.5 text-xs leading-relaxed text-slate-500">
                  Synchronizes campaign metrics, expenditure, billing orders, and lead submissions without modifying live ads.
                </p>
              </div>
            </div>

            <div className="flex items-start gap-3 rounded-2xl border border-slate-200/80 bg-white p-4 shadow-card">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600">
                <IconLock className="h-4 w-4" />
              </div>
              <div>
                <div className="text-xs font-extrabold text-slate-900">
                  AES-256-GCM Encryption at Rest
                </div>
                <p className="mt-0.5 text-xs leading-relaxed text-slate-500">
                  OAuth refresh tokens and Lead Form webhook keys are encrypted at rest; passwords use scrypt hashing.
                </p>
              </div>
            </div>

            <div className="flex items-start gap-3 rounded-2xl border border-slate-200/80 bg-white p-4 shadow-card">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
                <IconBuilding className="h-4 w-4" />
              </div>
              <div>
                <div className="text-xs font-extrabold text-slate-900">
                  Strict Client Workspace Isolation
                </div>
                <p className="mt-0.5 text-xs leading-relaxed text-slate-500">
                  Role-based access controls isolate each client&apos;s Google Ads accounts, spend, and CRM leads.
                </p>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Main Content + Sticky Table of Contents */}
      <main className="mx-auto max-w-6xl px-4 py-10 sm:px-6 lg:px-8">
        <div className="grid grid-cols-1 gap-8 lg:grid-cols-12">
          {/* Left Sticky Sidebar Navigation */}
          <aside className="lg:col-span-4">
            <div className="sticky top-24 rounded-2xl border border-slate-200/80 bg-white p-5 shadow-card">
              <div className="text-[11px] font-extrabold uppercase tracking-wider text-slate-400">
                Contents
              </div>
              <nav className="mt-3 space-y-1">
                {POLICY_SECTIONS.map((sec) => (
                  <a
                    key={sec.id}
                    href={`#${sec.id}`}
                    className="block rounded-xl px-3 py-2 text-xs font-semibold text-slate-600 transition hover:bg-blue-50/70 hover:text-blue-700"
                  >
                    {sec.label}
                  </a>
                ))}
              </nav>
            </div>
          </aside>

          {/* Policy Document Body */}
          <div className="space-y-6 lg:col-span-8">
            {/* 1. Overview & Scope */}
            <section
              id="overview"
              className="scroll-mt-24 rounded-2xl border border-slate-200/80 bg-white p-6 shadow-card sm:p-7"
            >
              <h2 className="text-lg font-extrabold tracking-tight text-slate-900">
                1. Overview &amp; Scope
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-slate-600">
                <strong>ipopi — Google Ads &amp; Leads Portal</strong> (&quot;ipopi&quot;, &quot;the Portal&quot;,
                &quot;we&quot;, &quot;us&quot;, or &quot;our&quot;) provides an enterprise advertising analytics,
                monthly expenditure &amp; billing dashboard, and lead follow-up CRM platform for authorized
                dealerships, clinics, and business clients.
              </p>
              <p className="mt-3 text-sm leading-relaxed text-slate-600">
                This Privacy Policy applies to all portal users, administrators, connected Google Ads
                accounts (including Manager / MCC sub-accounts), and customer inquiry or call lead
                data processed through our web application and webhook intake endpoints.
              </p>
            </section>

            {/* 2. Information We Collect */}
            <section
              id="information-collected"
              className="scroll-mt-24 rounded-2xl border border-slate-200/80 bg-white p-6 shadow-card sm:p-7"
            >
              <h2 className="text-lg font-extrabold tracking-tight text-slate-900">
                2. Information We Collect
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-slate-600">
                We collect and process only the minimum data necessary to deliver accurate Google Ads
                reporting and lead management:
              </p>

              <div className="mt-4 space-y-3.5 text-sm text-slate-600">
                <div className="rounded-xl border border-slate-200/70 bg-slate-50/70 p-4">
                  <div className="font-bold text-slate-900">
                    A. Portal User &amp; Authentication Information
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-slate-600">
                    Full name, username or business email address, assigned role (Super Admin, Dealership/Client
                    Admin, Analyst, or Viewer), dealership/workspace assignment, and cryptographically hashed
                    password credentials.
                  </p>
                </div>

                <div className="rounded-xl border border-slate-200/70 bg-slate-50/70 p-4">
                  <div className="font-bold text-slate-900">
                    B. Google Ads Account, Campaign &amp; Billing Data
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-slate-600">
                    When an authorized administrator links a Google Ads account or MCC via OAuth 2.0 or
                    service credentials, we retrieve Google Ads Customer IDs, account names, native currency
                    codes, IANA timezones, campaign metadata, daily impressions, clicks, spend, conversions,
                    and billing setup / monthly budget order summaries.
                  </p>
                </div>

                <div className="rounded-xl border border-slate-200/70 bg-slate-50/70 p-4">
                  <div className="flex items-center gap-2 font-bold text-slate-900">
                    <IconLeads className="h-4 w-4 text-blue-600" />
                    <span>C. Call &amp; Lead Form CRM Data</span>
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-slate-600">
                    Customer lead details received from Google Ads Lead Form assets, call extensions, or
                    authorized first-party website intake endpoints—such as caller/inquirer phone number,
                    name, email address, service/vehicle inquiry, call duration, submission timestamp,
                    click attribution identifiers (<code className="rounded bg-white px-1.5 py-0.5 font-mono text-[11px]">GCLID</code>,{' '}
                    <code className="rounded bg-white px-1.5 py-0.5 font-mono text-[11px]">GBRAID</code>,{' '}
                    <code className="rounded bg-white px-1.5 py-0.5 font-mono text-[11px]">WBRAID</code>) when consent
                    is granted, and internal follow-up qualification remarks (e.g., New Patient / Scheduled status).
                  </p>
                </div>

                <div className="rounded-xl border border-slate-200/70 bg-slate-50/70 p-4">
                  <div className="font-bold text-slate-900">
                    D. Operational &amp; Audit Logs
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-slate-600">
                    Synchronization timestamps, API sync status logs, and session security metadata required
                    to maintain platform reliability and prevent unauthorized access.
                  </p>
                </div>
              </div>
            </section>

            {/* 3. How We Use Information */}
            <section
              id="how-we-use-data"
              className="scroll-mt-24 rounded-2xl border border-slate-200/80 bg-white p-6 shadow-card sm:p-7"
            >
              <h2 className="text-lg font-extrabold tracking-tight text-slate-900">
                3. How We Use Information
              </h2>
              <ul className="mt-3 list-disc space-y-2 pl-5 text-sm leading-relaxed text-slate-600">
                <li>
                  Display real-time and historical Google Ads campaign performance, daily ad expenditure,
                  and monthly billing funds added for each linked client account.
                </li>
                <li>
                  Enable dealership and clinic teams to review incoming Google Ads call leads and form
                  inquiries, record follow-up remarks, and measure lead qualification rates.
                </li>
                <li>
                  Enforce multi-tenant account scoping so each client only views their own assigned
                  Google Ads account(s), campaigns, and leads.
                </li>
                <li>
                  Authenticate sessions, prevent CSRF/unauthorized webhook payloads, and troubleshoot
                  synchronization health.
                </li>
              </ul>
            </section>

            {/* 4. Google API Services User Data Policy */}
            <section
              id="google-api-compliance"
              className="scroll-mt-24 rounded-2xl border border-blue-200/90 bg-gradient-to-br from-blue-50/60 via-white to-white p-6 shadow-card sm:p-7"
            >
              <div className="flex flex-wrap items-center gap-2">
                <IconGoogle className="h-4 w-4" />
                <h2 className="text-lg font-extrabold tracking-tight text-slate-900">
                  4. Google API Services User Data Policy (Limited Use)
                </h2>
              </div>
              <p className="mt-3 text-sm leading-relaxed text-slate-700">
                ipopi&apos;s use and transfer to any other app of information received from Google APIs
                adheres strictly to the{' '}
                <a
                  href="https://developers.google.com/terms/api-services-user-data-policy"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-bold text-blue-700 underline hover:text-blue-800"
                >
                  Google API Services User Data Policy
                </a>
                , including the <strong>Limited Use</strong> requirements.
              </p>

              <ul className="mt-3.5 list-disc space-y-2 pl-5 text-sm leading-relaxed text-slate-600">
                <li>
                  <strong>Authorized Scopes Only:</strong> We request OAuth scopes (such as{' '}
                  <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs">
                    https://www.googleapis.com/auth/adwords
                  </code>{' '}
                  and{' '}
                  <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs">
                    https://www.googleapis.com/auth/userinfo.email
                  </code>
                  ) solely to verify account authorization and synchronize Google Ads reporting and
                  lead data into your private dashboard.
                </li>
                <li>
                  <strong>No Sale of Google User Data:</strong> We never sell, rent, trade, or monetize
                  Google Ads data, OAuth credentials, or customer lead records to third parties or data brokers.
                </li>
                <li>
                  <strong>No Advertising Resale or Profiling:</strong> Google user data is never used
                  for third-party retargeting, cross-client ad profiling, or creditworthiness assessment.
                </li>
                <li>
                  <strong>No AI/ML Foundation Model Training:</strong> Data retrieved from Google APIs is
                  never used to train generalized artificial intelligence or machine learning models.
                </li>
                <li>
                  <strong>Restricted Human Access:</strong> Human administrators do not read raw OAuth
                  credentials, and client data is only viewed by authorized personnel assisting the
                  account owner or when required for security/legal compliance.
                </li>
              </ul>
            </section>

            {/* 5. Data Security & Encryption */}
            <section
              id="security-encryption"
              className="scroll-mt-24 rounded-2xl border border-slate-200/80 bg-white p-6 shadow-card sm:p-7"
            >
              <div className="flex items-center gap-2">
                <IconKey className="h-4 w-4 text-emerald-600" />
                <h2 className="text-lg font-extrabold tracking-tight text-slate-900">
                  5. Data Security &amp; Encryption
                </h2>
              </div>
              <p className="mt-3 text-sm leading-relaxed text-slate-600">
                We implement industry-standard cryptographic and architectural safeguards to protect
                credentials and customer leads:
              </p>
              <ul className="mt-3 list-disc space-y-2 pl-5 text-sm leading-relaxed text-slate-600">
                <li>
                  <strong>AES-256-GCM Token Encryption:</strong> All OAuth 2.0 refresh tokens and Google
                  Lead Form webhook verification keys (<code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs">google_key</code>)
                  are encrypted using authenticated AES-256-GCM before storage in MySQL.
                </li>
                <li>
                  <strong>Password &amp; API Key Hashing:</strong> User passwords are protected with
                  salted <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs">scrypt</code>{' '}
                  derivations, and first-party intake API keys are stored exclusively as SHA-256 digests.
                </li>
                <li>
                  <strong>Transport &amp; OAuth Security:</strong> All external API calls communicate over
                  HTTPS/TLS, and Google OAuth flows enforce state CSRF verification and PKCE (S256).
                </li>
                <li>
                  <strong>Automatic Secret Redaction:</strong> Application error handlers strip access
                  tokens, refresh tokens, and secrets before writing operational sync logs.
                </li>
              </ul>
            </section>

            {/* 6. Cookies & Session Storage */}
            <section
              id="cookies-sessions"
              className="scroll-mt-24 rounded-2xl border border-slate-200/80 bg-white p-6 shadow-card sm:p-7"
            >
              <h2 className="text-lg font-extrabold tracking-tight text-slate-900">
                6. Cookies &amp; Session Storage
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-slate-600">
                The Portal uses <strong>strictly necessary</strong> first-party, HTTP-only, cryptographically
                signed cookies solely to maintain your authenticated login session and validate OAuth CSRF
                states. We do not embed third-party behavioral advertising cookies or cross-site tracking
                pixels inside the Portal.
              </p>
            </section>

            {/* 7. Data Sharing & Multi-Tenant Isolation */}
            <section
              id="data-sharing"
              className="scroll-mt-24 rounded-2xl border border-slate-200/80 bg-white p-6 shadow-card sm:p-7"
            >
              <h2 className="text-lg font-extrabold tracking-tight text-slate-900">
                7. Data Sharing &amp; Multi-Tenant Isolation
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-slate-600">
                Every dealership or clinic tenant operates within an isolated logical workspace. We only
                disclose information in the following limited circumstances:
              </p>
              <ul className="mt-3 list-disc space-y-2 pl-5 text-sm leading-relaxed text-slate-600">
                <li>
                  <strong>Authorized Workspace Users:</strong> To authenticated team members assigned to
                  that specific client or dealership workspace.
                </li>
                <li>
                  <strong>Infrastructure Sub-Processors:</strong> Hosting and managed database providers
                  bound by confidentiality and security obligations solely to operate the Portal.
                </li>
                <li>
                  <strong>Legal Requirements:</strong> Where disclosure is required by applicable law,
                  regulation, or valid legal process.
                </li>
              </ul>
            </section>

            {/* 8. Data Retention & Access Revocation */}
            <section
              id="retention-revocation"
              className="scroll-mt-24 rounded-2xl border border-slate-200/80 bg-white p-6 shadow-card sm:p-7"
            >
              <h2 className="text-lg font-extrabold tracking-tight text-slate-900">
                8. Data Retention &amp; Access Revocation
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-slate-600">
                We retain synchronized campaign performance and lead CRM records for as long as your
                client workspace remains active or as needed to provide historical reporting.
              </p>
              <p className="mt-3 text-sm leading-relaxed text-slate-600">
                <strong>Revoking Google Access:</strong> Administrators may disconnect a linked Google Ads
                account at any time from the Portal or revoke OAuth permissions directly through{' '}
                <a
                  href="https://myaccount.google.com/permissions"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-bold text-blue-700 underline hover:text-blue-800"
                >
                  Google Account Security Permissions
                </a>
                . Upon written deletion request or account termination, stored OAuth tokens are purged
                immediately and associated workspace records are deleted within 30 days unless retention
                is required by law.
              </p>
            </section>

            {/* 9. Your Privacy Rights */}
            <section
              id="your-rights"
              className="scroll-mt-24 rounded-2xl border border-slate-200/80 bg-white p-6 shadow-card sm:p-7"
            >
              <h2 className="text-lg font-extrabold tracking-tight text-slate-900">
                9. Your Privacy Rights
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-slate-600">
                Depending on your jurisdiction, you and your customers may have the right to request
                access to, correction of, CSV export of, or deletion of personal information stored in
                the Portal, as well as the right to withdraw consent for click-ID attribution or contact
                follow-up. Authorized administrators can export campaign and lead records directly via CSV
                inside the dashboard or contact us below for assistance.
              </p>
            </section>

            {/* 10. Contact Us */}
            <section
              id="contact"
              className="scroll-mt-24 rounded-2xl border border-slate-200/80 bg-[#0B1120] p-6 text-white shadow-elevated sm:p-7"
            >
              <div className="flex items-center gap-2.5">
                <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-blue-500/20 text-blue-300 ring-1 ring-blue-400/30">
                  <IconMail className="h-4 w-4" />
                </div>
                <h2 className="text-lg font-extrabold tracking-tight text-white">
                  10. Contact Us
                </h2>
              </div>
              <p className="mt-3 text-sm leading-relaxed text-slate-300">
                If you have questions about this Privacy Policy, Google Ads API data handling, token
                revocation, or data deletion requests, please contact the ipopi Portal Administration
                &amp; Privacy Team:
              </p>
              <div className="mt-4 rounded-xl border border-white/10 bg-white/[0.04] p-4 text-xs leading-relaxed text-slate-200">
                <div className="font-bold text-white">
                  ipopi — Google Ads &amp; Leads Portal
                </div>
                <div className="mt-1 text-slate-300">
                  Privacy &amp; Data Protection Support: Contact your assigned ipopi Account Administrator
                  or email{' '}
                  <a
                    href="mailto:privacy@ipopi.in"
                    className="font-semibold text-blue-300 underline hover:text-blue-200"
                  >
                    privacy@ipopi.in
                  </a>
                </div>
              </div>
            </section>
          </div>
        </div>
      </main>

      {/* Clean Footer */}
      <footer className="border-t border-slate-200/80 bg-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-5 text-xs text-slate-500 sm:px-6 lg:px-8">
          <span>
            &copy; {new Date().getFullYear()} ipopi — Google Ads &amp; Leads Portal. All rights reserved.
          </span>
          <div className="flex items-center gap-4 font-semibold">
            <Link href="/privacy-policy" className="text-blue-600 hover:underline">
              Privacy Policy
            </Link>
            <Link href="/login" className="text-slate-600 hover:text-slate-900">
              Portal Sign In
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
