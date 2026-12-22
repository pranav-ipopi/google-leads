import type { NextRequest } from 'next/server';
import {
  generateRandomToken,
  sha256Hex,
  timingSafeCompare,
} from '@/lib/security/encryption';
import { ApiError } from '@/lib/security/validation';

export const MAX_WEBHOOK_PAYLOAD_BYTES = 64 * 1024; // 64 KB limit
export const DEFAULT_PRODUCTION_APP_URL = 'https://google-leads-ak4z.vercel.app';

/**
 * Resolves the public central webhook receiver URL (`https://google-leads-ak4z.vercel.app/api/webhooks/receive`)
 * so generated `.env.local` blocks always use the live HTTPS Vercel URL rather than `localhost`.
 */
export function resolvePublicWebhookEndpointUrl(requestOrigin?: string): string {
  const configured = (
    process.env.NEXT_PUBLIC_WEBHOOK_BASE_URL ||
    process.env.NEXT_PUBLIC_PRODUCTION_URL ||
    process.env.NEXT_PUBLIC_APP_URL ||
    ''
  )
    .trim()
    .replace(/\/+$/, '');

  if (
    configured &&
    !configured.includes('localhost') &&
    !configured.includes('127.0.0.1')
  ) {
    return `${configured}/api/webhooks/receive`;
  }

  if (
    requestOrigin &&
    !requestOrigin.includes('localhost') &&
    !requestOrigin.includes('127.0.0.1')
  ) {
    return `${requestOrigin.replace(/\/+$/, '')}/api/webhooks/receive`;
  }

  return `${DEFAULT_PRODUCTION_APP_URL}/api/webhooks/receive`;
}

interface RateBucket {
  timestamps: number[];
}

declare global {
  // eslint-disable-next-line no-var
  var __dentalWebhookRateBuckets: Map<string, RateBucket> | undefined;
}

function getRateBuckets(): Map<string, RateBucket> {
  if (!globalThis.__dentalWebhookRateBuckets) {
    globalThis.__dentalWebhookRateBuckets = new Map<string, RateBucket>();
  }
  return globalThis.__dentalWebhookRateBuckets;
}

/**
 * Generates a standardized uppercase Website ID slug (e.g. "CARE_DENTAL_TX").
 */
export function normalizeOrGenerateWebsiteId(
  requestedId: string | null | undefined,
  websiteName: string
): string {
  const source = (requestedId && requestedId.trim()) || websiteName || 'DENTAL_SITE';
  const normalized = source
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 56);

  if (normalized.length < 3) {
    throw new ApiError(
      400,
      'INVALID_WEBSITE_ID',
      'website_id must contain at least 3 alphanumeric characters.'
    );
  }
  return normalized;
}

/**
 * Issues a cryptographically random API key for a dental website.
 * Only `apiKeyHash` (SHA-256) and a short masked `apiKeyPrefix` are stored in MySQL.
 */
export function generateWebsiteApiCredentials(): {
  rawApiKey: string;
  apiKeyHash: string;
  apiKeyPrefix: string;
} {
  const secretPart = generateRandomToken(28);
  const rawApiKey = `whk_dental_${secretPart}`;
  const apiKeyHash = sha256Hex(rawApiKey);
  const apiKeyPrefix = `${rawApiKey.slice(0, 15)}••••${rawApiKey.slice(-4)}`;
  return { rawApiKey, apiKeyHash, apiKeyPrefix };
}

/**
 * Constant-time verification of an incoming website API key against its SHA-256 hash.
 */
export function verifyWebsiteApiKeyHash(
  providedKey: string | null | undefined,
  storedHash: string | null | undefined
): boolean {
  if (!providedKey || !storedHash) return false;
  const trimmed = providedKey.trim();
  if (trimmed.length < 12) return false;
  const incomingHash = sha256Hex(trimmed);
  return timingSafeCompare(incomingHash, storedHash);
}

/**
 * Extracts the website API key from supported HTTP headers without ever logging it.
 * Supported headers: `X-Webhook-Api-Key`, `X-Api-Key`, or `Authorization: Bearer <key>`.
 */
export function extractWebhookApiKey(request: NextRequest): string | null {
  const direct =
    request.headers.get('x-webhook-api-key') ||
    request.headers.get('x-api-key');
  if (direct && direct.trim()) {
    return direct.trim();
  }

  const auth = request.headers.get('authorization') || '';
  if (/^Bearer\s+/i.test(auth)) {
    const token = auth.replace(/^Bearer\s+/i, '').trim();
    if (token) return token;
  }

  return null;
}

export function extractClientIp(request: NextRequest): string {
  const xff = request.headers.get('x-forwarded-for');
  if (xff) {
    return xff.split(',')[0].trim().slice(0, 64);
  }
  const realIp = request.headers.get('x-real-ip');
  if (realIp) {
    return realIp.trim().slice(0, 64);
  }
  return '127.0.0.1';
}

/**
 * Enforces HTTPS-only webhook delivery in production environments
 * (allowing localhost / 127.0.0.1 for local integration tests).
 */
export function enforceProductionHttps(request: NextRequest): void {
  if (process.env.NODE_ENV !== 'production') return;

  const host = (request.headers.get('host') || '').toLowerCase();
  if (
    host.startsWith('localhost') ||
    host.startsWith('127.0.0.1') ||
    host.startsWith('[::1]')
  ) {
    return;
  }

  const forwardedProto = (
    request.headers.get('x-forwarded-proto') || ''
  ).toLowerCase();
  const protocol = forwardedProto || request.nextUrl.protocol.replace(':', '');

  if (protocol !== 'https') {
    throw new ApiError(
      403,
      'HTTPS_REQUIRED',
      'Webhook requests must be sent over HTTPS in production.'
    );
  }
}

/**
 * Sliding-window rate limiter (default: 120 requests / 60 seconds per key).
 */
export function checkSlidingWindowRateLimit(
  bucketKey: string,
  maxRequestsPerMinute: number = 120
): { allowed: boolean; retryAfterSeconds: number } {
  const buckets = getRateBuckets();
  const now = Date.now();
  const windowMs = 60_000;
  const cutoff = now - windowMs;

  // Periodic cleanup so Map stays bounded
  if (buckets.size > 500) {
    for (const [k, b] of buckets.entries()) {
      if (b.timestamps.length === 0 || b.timestamps[b.timestamps.length - 1] < cutoff) {
        buckets.delete(k);
      }
    }
  }

  let bucket = buckets.get(bucketKey);
  if (!bucket) {
    bucket = { timestamps: [] };
    buckets.set(bucketKey, bucket);
  }

  bucket.timestamps = bucket.timestamps.filter((t) => t > cutoff);
  if (bucket.timestamps.length >= maxRequestsPerMinute) {
    const oldest = bucket.timestamps[0];
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((oldest + windowMs - now) / 1000)
    );
    return { allowed: false, retryAfterSeconds };
  }

  bucket.timestamps.push(now);
  return { allowed: true, retryAfterSeconds: 0 };
}

const SENSITIVE_PAYLOAD_KEYS = new Set([
  'api_key',
  'apikey',
  'webhook_api_key',
  'secret',
  'webhook_secret',
  'authorization',
  'token',
  'access_token',
  'password',
]);

/**
 * Recursively redacts any accidentally included secret/key fields inside a JSON payload
 * before saving to `webhook_events.payload` or `webhook_logs.payload_snapshot`.
 */
export function sanitizeWebhookPayloadForLog(
  input: unknown,
  depth: number = 0
): unknown {
  if (depth > 5 || input === null || input === undefined) {
    return input;
  }
  if (Array.isArray(input)) {
    return input.slice(0, 50).map((item) => sanitizeWebhookPayloadForLog(item, depth + 1));
  }
  if (typeof input === 'object') {
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
      if (SENSITIVE_PAYLOAD_KEYS.has(k.trim().toLowerCase())) {
        clean[k] = '[REDACTED]';
      } else {
        clean[k] = sanitizeWebhookPayloadForLog(v, depth + 1);
      }
    }
    return clean;
  }
  if (typeof input === 'string') {
    return input
      .replace(/whk_dental_[A-Za-z0-9\-_]+/g, '[REDACTED_WEBHOOK_KEY]')
      .slice(0, 4000);
  }
  return input;
}
