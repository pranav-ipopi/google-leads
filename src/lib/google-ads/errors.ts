import { ApiError, redactSensitiveText } from '@/lib/security/validation';

export type GoogleAdsErrorCategory =
  | 'INVALID_OAUTH_CREDENTIALS'
  | 'EXPIRED_REFRESH_TOKEN'
  | 'INSUFFICIENT_API_ACCESS_LEVEL'
  | 'UNAUTHORIZED_ADS_ACCOUNT'
  | 'INVALID_CUSTOMER_ID'
  | 'API_QUOTA_EXCEEDED'
  | 'MISSING_PERMISSIONS'
  | 'GOOGLE_ADS_QUERY_ERROR'
  | 'GOOGLE_ADS_TRANSIENT_ERROR'
  | 'GOOGLE_ADS_API_ERROR';

export class GoogleAdsApiError extends ApiError {
  public readonly category: GoogleAdsErrorCategory;
  public readonly isRetryable: boolean;
  public readonly retryAfterMs?: number;

  constructor(options: {
    statusCode: number;
    category: GoogleAdsErrorCategory;
    message: string;
    isRetryable?: boolean;
    retryAfterMs?: number;
    details?: Record<string, unknown>;
  }) {
    super(options.statusCode, options.category, options.message, options.details);
    this.name = 'GoogleAdsApiError';
    this.category = options.category;
    this.isRetryable = Boolean(options.isRetryable);
    this.retryAfterMs = options.retryAfterMs;
  }
}

interface GoogleAdsRestErrorPayload {
  error?: {
    code?: number;
    message?: string;
    status?: string;
    details?: Array<{
      '@type'?: string;
      errors?: Array<{
        errorCode?: Record<string, string>;
        message?: string;
      }>;
      retryDelay?: string;
      requestId?: string;
    }>;
  };
  error_description?: string;
}

function extractSubErrorCodes(payload: GoogleAdsRestErrorPayload): {
  codes: string[];
  messages: string[];
  requestId?: string;
  retryAfterMs?: number;
} {
  const codes: string[] = [];
  const messages: string[] = [];
  let requestId: string | undefined;
  let retryAfterMs: number | undefined;

  const details = payload?.error?.details;
  if (Array.isArray(details)) {
    for (const detail of details) {
      if (detail.requestId) {
        requestId = detail.requestId;
      }
      if (typeof detail.retryDelay === 'string') {
        const match = detail.retryDelay.match(/^(\d+(?:\.\d+)?)s$/);
        if (match) {
          retryAfterMs = Math.ceil(Number(match[1]) * 1000);
        }
      }
      if (Array.isArray(detail.errors)) {
        for (const errItem of detail.errors) {
          if (errItem.message) {
            messages.push(errItem.message);
          }
          if (errItem.errorCode && typeof errItem.errorCode === 'object') {
            for (const [domain, reason] of Object.entries(errItem.errorCode)) {
              codes.push(`${domain}:${reason}`);
            }
          }
        }
      }
    }
  }

  return { codes, messages, requestId, retryAfterMs };
}

/**
 * Translates OAuth 2.0 token errors into actionable, user-safe GoogleAdsApiError instances.
 */
export function classifyOAuthError(error: unknown): GoogleAdsApiError {
  if (error instanceof GoogleAdsApiError) return error;

  const rawMsg =
    error instanceof Error ? redactSensitiveText(error.message) : String(error);
  const lower = rawMsg.toLowerCase();

  if (
    lower.includes('invalid_client') ||
    lower.includes('unauthorized_client') ||
    lower.includes('client_id') ||
    lower.includes('client_secret')
  ) {
    return new GoogleAdsApiError({
      statusCode: 401,
      category: 'INVALID_OAUTH_CREDENTIALS',
      message:
        'Invalid Google OAuth credentials. Verify GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, and GOOGLE_REDIRECT_URI in your server configuration.',
    });
  }

  if (
    lower.includes('invalid_grant') ||
    lower.includes('token has been expired or revoked') ||
    lower.includes('refresh token')
  ) {
    return new GoogleAdsApiError({
      statusCode: 401,
      category: 'EXPIRED_REFRESH_TOKEN',
      message:
        'The Google OAuth refresh token has expired or been revoked. Please reconnect this Google Ads account via OAuth 2.0.',
    });
  }

  if (lower.includes('insufficient') || lower.includes('scope')) {
    return new GoogleAdsApiError({
      statusCode: 403,
      category: 'MISSING_PERMISSIONS',
      message:
        'Missing required OAuth permissions. Ensure the Google account granted the Google Ads scope (https://www.googleapis.com/auth/adwords).',
    });
  }

  return new GoogleAdsApiError({
    statusCode: 502,
    category: 'GOOGLE_ADS_API_ERROR',
    message: `Google OAuth authentication failed: ${rawMsg}`,
  });
}

/**
 * Translates Google Ads REST API HTTP errors & GoogleAdsFailure payloads into
 * meaningful, domain-specific error messages (Section 13 requirements).
 */
export function classifyGoogleAdsHttpError(
  httpStatus: number,
  rawBody: string,
  retryAfterHeader?: string | null
): GoogleAdsApiError {
  let parsed: GoogleAdsRestErrorPayload = {};
  try {
    const rawParsed = JSON.parse(rawBody) as
      | GoogleAdsRestErrorPayload
      | GoogleAdsRestErrorPayload[];
    parsed = Array.isArray(rawParsed) ? (rawParsed[0] || {}) : rawParsed;
  } catch {
    // Non-JSON response body
  }

  const { codes, messages, requestId, retryAfterMs: detailRetryMs } =
    extractSubErrorCodes(parsed);

  let headerRetryMs: number | undefined;
  if (retryAfterHeader && /^\d+$/.test(retryAfterHeader.trim())) {
    headerRetryMs = Number(retryAfterHeader.trim()) * 1000;
  }
  const retryAfterMs = detailRetryMs ?? headerRetryMs;

  const joinedCodes = codes.join(', ');
  const topMessage = redactSensitiveText(
    messages[0] ||
      parsed?.error?.message ||
      parsed?.error_description ||
      `HTTP ${httpStatus}`
  );
  const combinedCheck = `${joinedCodes} ${topMessage} ${parsed?.error?.status || ''}`.toUpperCase();

  const details: Record<string, unknown> = {};
  if (requestId) details.requestId = requestId;
  if (codes.length > 0) details.googleErrorCodes = codes;
  if (retryAfterMs) details.retryAfterSeconds = Math.ceil(retryAfterMs / 1000);

  // 1. Quota / Rate limit exceeded
  if (
    httpStatus === 429 ||
    combinedCheck.includes('QUOTAERROR') ||
    combinedCheck.includes('RESOURCE_EXHAUSTED') ||
    combinedCheck.includes('RESOURCE_TEMPORARILY_EXHAUSTED')
  ) {
    return new GoogleAdsApiError({
      statusCode: 429,
      category: 'API_QUOTA_EXCEEDED',
      message:
        'Google Ads API quota or rate limit exceeded. Synchronization will automatically back off and retry.',
      isRetryable: true,
      retryAfterMs: retryAfterMs ?? 15000,
      details,
    });
  }

  // 2. Expired or invalid OAuth token
  if (
    combinedCheck.includes('OAUTH_TOKEN_EXPIRED') ||
    combinedCheck.includes('OAUTH_TOKEN_REVOKED') ||
    combinedCheck.includes('OAUTH_TOKEN_INVALID') ||
    combinedCheck.includes('INVALID_GRANT')
  ) {
    return new GoogleAdsApiError({
      statusCode: 401,
      category: 'EXPIRED_REFRESH_TOKEN',
      message:
        'Google Ads OAuth token is expired or revoked. Please reconnect the Google Ads account.',
      details,
    });
  }

  // 3. Invalid OAuth client configuration
  if (
    combinedCheck.includes('INVALID_CLIENT') ||
    combinedCheck.includes('OAUTH_TOKEN_HEADER_INVALID')
  ) {
    return new GoogleAdsApiError({
      statusCode: 401,
      category: 'INVALID_OAUTH_CREDENTIALS',
      message:
        'Invalid Google OAuth credentials or authorization header when calling the Google Ads API.',
      details,
    });
  }

  // 4. Insufficient Google Cloud Project Google Ads API access level
  if (
    combinedCheck.includes('ACCESS_LEVEL') ||
    combinedCheck.includes('DEVELOPER_TOKEN_NOT_APPROVED') ||
    combinedCheck.includes('PROJECT_ACCESS') ||
    combinedCheck.includes('SERVICE_DISABLED') ||
    combinedCheck.includes('GOOGLEADS.GOOGLEAPIS.COM') ||
    combinedCheck.includes('API HAS NOT BEEN USED IN PROJECT')
  ) {
    return new GoogleAdsApiError({
      statusCode: 403,
      category: 'INSUFFICIENT_API_ACCESS_LEVEL',
      message:
        'Insufficient Google Ads API access level on your Google Cloud Project (or the Google Ads API is not enabled in Google Cloud Console). Note: Developer tokens were sunset on September 9, 2026 — ensure your Google Cloud Project has approved Explorer, Basic, or Standard access for target accounts.',
      details,
    });
  }

  // 5. Invalid Customer ID
  if (
    combinedCheck.includes('INVALID_CUSTOMER_ID') ||
    combinedCheck.includes('NOT_ADS_USER') ||
    httpStatus === 404
  ) {
    return new GoogleAdsApiError({
      statusCode: 400,
      category: 'INVALID_CUSTOMER_ID',
      message:
        'Invalid Google Ads Customer ID, or the associated Google account is not linked to an active Google Ads profile.',
      details,
    });
  }

  // 6. Unauthorized Google Ads Account / MCC mismatch
  if (
    combinedCheck.includes('USER_PERMISSION_DENIED') ||
    combinedCheck.includes('CUSTOMER_NOT_ENABLED') ||
    combinedCheck.includes('LOGIN_CUSTOMER_ID') ||
    combinedCheck.includes('EFFECTIVE_USER_PERMISSION_DENIED')
  ) {
    return new GoogleAdsApiError({
      statusCode: 403,
      category: 'UNAUTHORIZED_ADS_ACCOUNT',
      message:
        'Unauthorized Google Ads account: the authenticated user does not have access to this Customer ID, the account is deactivated, or the Manager Customer ID (MCC login-customer-id) is missing or does not manage this sub-account.',
      details,
    });
  }

  // 7. Missing permissions / scopes
  if (
    httpStatus === 403 ||
    combinedCheck.includes('PERMISSION_DENIED') ||
    combinedCheck.includes('INSUFFICIENT_PERMISSIONS') ||
    combinedCheck.includes('AUTHORIZATIONERROR')
  ) {
    return new GoogleAdsApiError({
      statusCode: 403,
      category: 'MISSING_PERMISSIONS',
      message: `Missing Google Ads permissions for the requested resource (lead forms or account reporting): ${topMessage}`,
      details,
    });
  }

  // 8. Transient Google Ads internal / 5xx errors
  if (
    httpStatus >= 500 ||
    combinedCheck.includes('INTERNAL_ERROR') ||
    combinedCheck.includes('TRANSIENT_ERROR')
  ) {
    return new GoogleAdsApiError({
      statusCode: 503,
      category: 'GOOGLE_ADS_TRANSIENT_ERROR',
      message: `Temporary Google Ads API service error: ${topMessage}`,
      isRetryable: true,
      retryAfterMs: retryAfterMs ?? 3000,
      details,
    });
  }

  if (httpStatus === 401) {
    return new GoogleAdsApiError({
      statusCode: 401,
      category: 'EXPIRED_REFRESH_TOKEN',
      message: `Google Ads authentication rejected (HTTP 401): ${topMessage}`,
      details,
    });
  }

  return new GoogleAdsApiError({
    statusCode: httpStatus >= 400 && httpStatus < 600 ? httpStatus : 502,
    category: 'GOOGLE_ADS_QUERY_ERROR',
    message: `Google Ads API error: ${topMessage}`,
    details,
  });
}
