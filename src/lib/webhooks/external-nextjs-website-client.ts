/**
 * Reusable Drop-In Next.js Dental Website Webhook Client (`src/lib/dental-webhook.ts`).
 *
 * Copy this single TypeScript file into ANY external Next.js dental clinic website.
 * Zero external packages required — uses native Next.js / Node.js `fetch` + exponential backoff.
 *
 * Required `.env.local` variables on the dental website:
 *   WEBHOOK_URL="https://google-leads-ak4z.vercel.app/api/webhooks/receive"
 *   WEBHOOK_WEBSITE_ID="CARE_DENTAL"
 *   WEBHOOK_API_KEY="whk_dental_your_unique_secret_key"
 */

export interface ExternalDentalLeadInput {
  local_lead_id: string | number;
  name: string;
  phone: string;
  email?: string | null;
  model?: string | null; // Dental treatment / service requested
  location?: string | null; // Clinic location / city
  source?: string | null; // Defaults to "Website"
  created_at?: string | null; // ISO-8601 (Asia/Kolkata +05:30)
}

export interface ExternalDentalWebhookResult {
  delivered: boolean;
  duplicate: boolean;
  attempts: number;
  statusCode: number;
  eventId: string;
  error: string | null;
}

function formatAsiaKolkataIso(date: Date = new Date()): string {
  const istOffsetMs = 5.5 * 60 * 60 * 1000;
  const istDate = new Date(date.getTime() + istOffsetMs);
  return istDate.toISOString().slice(0, 19) + '+05:30';
}

/**
 * Sends a newly submitted dental website lead from any external Next.js App Router
 * API route (`app/api/leads/route.ts`) or Server Action to the central webhook hub.
 *
 * Features:
 * - Deterministic `event_id` prevents duplicate lead creation across retries
 * - Built-in automatic exponential backoff retry for transient network / 5xx errors
 * - Fault-isolated: never throws an uncaught error into your website's lead form handler
 */
export async function pushLeadToCentralDentalWebhook(
  lead: ExternalDentalLeadInput,
  options?: {
    event?: string;
    maxRetries?: number;
    baseDelayMs?: number;
    timeoutMs?: number;
  }
): Promise<ExternalDentalWebhookResult> {
  const webhookUrl = (
    process.env.WEBHOOK_URL ||
    'https://google-leads-ak4z.vercel.app/api/webhooks/receive'
  ).trim();
  const websiteId = (process.env.WEBHOOK_WEBSITE_ID || '')
    .trim()
    .toUpperCase();
  const apiKey = (process.env.WEBHOOK_API_KEY || '').trim();
  const event = (options?.event || 'new_lead').trim().toLowerCase();
  const safeId = String(lead.local_lead_id).replace(/[^A-Za-z0-9_-]/g, '_');
  const eventId = `${(websiteId || 'dental_site').toLowerCase()}_${event}_${safeId}`;

  if (!webhookUrl || !websiteId || !apiKey) {
    return {
      delivered: false,
      duplicate: false,
      attempts: 0,
      statusCode: 0,
      eventId,
      error:
        'Webhook environment variables (WEBHOOK_URL, WEBHOOK_WEBSITE_ID, WEBHOOK_API_KEY) are not set.',
    };
  }

  const payload = {
    event_id: eventId,
    website_id: websiteId,
    event,
    data: {
      local_lead_id: lead.local_lead_id,
      name: lead.name.trim(),
      phone: lead.phone.trim(),
      email: lead.email?.trim() || null,
      model: lead.model?.trim() || null,
      location: lead.location?.trim() || null,
      source: lead.source?.trim() || 'Website',
    },
    created_at: lead.created_at?.trim() || formatAsiaKolkataIso(),
  };

  const maxAttempts = Math.max(1, (options?.maxRetries ?? 3) + 1);
  const baseDelayMs = Math.max(250, options?.baseDelayMs ?? 1000);
  const timeoutMs = Math.max(2000, options?.timeoutMs ?? 8000);

  let lastStatusCode = 0;
  let lastError: string | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const res = await fetch(webhookUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-Webhook-Api-Key': apiKey,
          'X-Website-Id': websiteId,
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
        cache: 'no-store',
      });

      clearTimeout(timer);
      lastStatusCode = res.status;
      const body = (await res.json().catch(() => null)) as {
        duplicate?: boolean;
        error?: { message?: string };
      } | null;

      if (res.status === 200 || res.status === 201) {
        return {
          delivered: true,
          duplicate: Boolean(body?.duplicate),
          attempts: attempt,
          statusCode: res.status,
          eventId,
          error: null,
        };
      }

      lastError =
        body?.error?.message || `Central webhook returned HTTP ${res.status}.`;

      // Do not retry permanent 4xx validation/auth errors
      if ([400, 401, 403, 404, 413, 422].includes(res.status)) {
        break;
      }
    } catch (err) {
      clearTimeout(timer);
      lastError =
        err instanceof Error ? err.message : 'Network error calling webhook';
    }

    if (attempt < maxAttempts) {
      const backoffMs = baseDelayMs * Math.pow(2, attempt - 1);
      await new Promise((resolve) => setTimeout(resolve, backoffMs));
    }
  }

  return {
    delivered: false,
    duplicate: false,
    attempts: maxAttempts,
    statusCode: lastStatusCode,
    eventId,
    error: lastError,
  };
}
