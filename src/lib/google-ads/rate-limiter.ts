import { GoogleAdsApiError } from '@/lib/google-ads/errors';

interface RateWindowState {
  timestamps: number[];
}

declare global {
  // eslint-disable-next-line no-var
  var __googleAdsGlobalWindow: RateWindowState | undefined;
  // eslint-disable-next-line no-var
  var __googleAdsCustomerWindows: Map<string, RateWindowState> | undefined;
}

function getGlobalWindow(): RateWindowState {
  if (!globalThis.__googleAdsGlobalWindow) {
    globalThis.__googleAdsGlobalWindow = { timestamps: [] };
  }
  return globalThis.__googleAdsGlobalWindow;
}

function getCustomerWindows(): Map<string, RateWindowState> {
  if (!globalThis.__googleAdsCustomerWindows) {
    globalThis.__googleAdsCustomerWindows = new Map();
  }
  return globalThis.__googleAdsCustomerWindows;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Enforces sliding-window API rate limits globally (per Google Cloud Project)
 * and per Google Ads Customer ID to protect API quotas.
 */
export async function acquireGoogleAdsQuotaSlot(
  customerId: string = 'global'
): Promise<void> {
  const maxGlobalPerMinute = Math.max(
    10,
    Number(process.env.GOOGLE_ADS_MAX_REQUESTS_PER_MINUTE || 60)
  );
  const maxPerCustomerPerMinute = Math.max(
    5,
    Math.floor(maxGlobalPerMinute / 2)
  );
  const windowMs = 60_000;

  for (let attempt = 0; attempt < 10; attempt++) {
    const now = Date.now();
    const globalState = getGlobalWindow();
    globalState.timestamps = globalState.timestamps.filter(
      (t) => now - t < windowMs
    );

    const customerMap = getCustomerWindows();
    let customerState = customerMap.get(customerId);
    if (!customerState) {
      customerState = { timestamps: [] };
      customerMap.set(customerId, customerState);
    }
    customerState.timestamps = customerState.timestamps.filter(
      (t) => now - t < windowMs
    );

    if (
      globalState.timestamps.length < maxGlobalPerMinute &&
      customerState.timestamps.length < maxPerCustomerPerMinute
    ) {
      globalState.timestamps.push(now);
      customerState.timestamps.push(now);
      return;
    }

    const oldestGlobal = globalState.timestamps[0] ?? now;
    const oldestCustomer = customerState.timestamps[0] ?? now;
    const waitMs = Math.min(
      5000,
      Math.max(250, windowMs - (now - Math.max(oldestGlobal, oldestCustomer)) + 50)
    );
    await sleep(waitMs);
  }

  throw new GoogleAdsApiError({
    statusCode: 429,
    category: 'API_QUOTA_EXCEEDED',
    message:
      'Local Google Ads API rate limiter throttled excess concurrent requests to protect Cloud Project quota. Retry shortly.',
    isRetryable: true,
    retryAfterMs: 5000,
  });
}

export function getRateLimiterSnapshot() {
  const now = Date.now();
  const windowMs = 60_000;
  const globalState = getGlobalWindow();
  const activeLastMinute = globalState.timestamps.filter(
    (t) => now - t < windowMs
  ).length;
  const maxPerMinute = Math.max(
    10,
    Number(process.env.GOOGLE_ADS_MAX_REQUESTS_PER_MINUTE || 60)
  );

  return {
    requestsInLastMinute: activeLastMinute,
    maxRequestsPerMinute: maxPerMinute,
    utilizationPercent: Math.min(
      100,
      Math.round((activeLastMinute / maxPerMinute) * 100)
    ),
  };
}

/**
 * Executes a Google Ads operation with exponential backoff + jitter for
 * retryable transient or short quota errors.
 */
export async function withGoogleAdsRetry<T>(
  operation: () => Promise<T>,
  maxAttempts: number = 3
): Promise<T> {
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await operation();
    } catch (error) {
      lastError = error;
      const isRetryable =
        error instanceof GoogleAdsApiError &&
        error.isRetryable &&
        error.category !== 'API_QUOTA_EXCEEDED' &&
        attempt < maxAttempts;

      if (!isRetryable) {
        throw error;
      }

      const baseDelay =
        (error instanceof GoogleAdsApiError && error.retryAfterMs) ||
        1000 * Math.pow(2, attempt - 1);
      const jitter = Math.floor(Math.random() * 400);
      const boundedDelay = Math.min(20_000, baseDelay + jitter);
      await sleep(boundedDelay);
    }
  }

  throw lastError;
}
