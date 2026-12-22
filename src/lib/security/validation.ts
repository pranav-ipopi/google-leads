import { NextResponse } from 'next/server';

export class ApiError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly details?: Record<string, unknown>;

  constructor(
    statusCode: number,
    code: string,
    message: string,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'ApiError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

/**
 * Redacts any accidental bearer tokens, refresh tokens, or client secrets from error text
 * before logging or returning messages.
 */
export function redactSensitiveText(message: string): string {
  if (!message) return 'Unknown error';
  return message
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]')
    .replace(/1\/\/[A-Za-z0-9\-_]+/g, '[REDACTED_REFRESH_TOKEN]')
    .replace(/ya29\.[A-Za-z0-9\-_]+/g, '[REDACTED_ACCESS_TOKEN]')
    .replace(/GOCSPX-[A-Za-z0-9\-_]+/g, '[REDACTED_CLIENT_SECRET]');
}

export function handleApiError(error: unknown): NextResponse {
  if (error instanceof ApiError) {
    return NextResponse.json(
      {
        success: false,
        error: {
          code: error.code,
          message: redactSensitiveText(error.message),
          ...(error.details ? { details: error.details } : {}),
        },
      },
      { status: error.statusCode }
    );
  }

  const safeMsg =
    error instanceof Error
      ? redactSensitiveText(error.message)
      : 'An unexpected server error occurred.';

  // Log redacted message server-side without dumping credential payloads
  console.error('[API Error]', safeMsg);

  // Surface known validation errors cleanly as 400
  if (
    safeMsg.includes('YYYY-MM-DD') ||
    safeMsg.includes('startDate') ||
    safeMsg.includes('Date range cannot exceed')
  ) {
    return NextResponse.json(
      {
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: safeMsg,
        },
      },
      { status: 400 }
    );
  }

  if (error instanceof SyntaxError) {
    return NextResponse.json(
      {
        success: false,
        error: {
          code: 'INVALID_JSON',
          message: 'Invalid JSON request body. Check your JSON syntax.',
        },
      },
      { status: 400 }
    );
  }

  // Surface MySQL / database connectivity & quota issues clearly so configuration problems are obvious
  const errCode = (error as { code?: string })?.code || '';
  if (
    errCode === 'ER_USER_LIMIT_REACHED' ||
    errCode === 'ER_CON_COUNT_ERROR' ||
    safeMsg.includes('max_connections_per_hour') ||
    safeMsg.includes('max_user_connections')
  ) {
    return NextResponse.json(
      {
        success: false,
        error: {
          code: 'DATABASE_CONNECTION_LIMIT',
          message:
            'Hostinger MySQL reached its hourly connection limit (500 connections/hour on u348285241_proj9). Wait a few minutes for the rolling hour to reset, pause duplicate Vercel deployments/local dev polling, or assign a dedicated MySQL user.',
        },
      },
      { status: 503 }
    );
  }

  if (
    errCode === 'ECONNREFUSED' ||
    safeMsg.includes('ECONNREFUSED')
  ) {
    const isLocalhost =
      safeMsg.includes('127.0.0.1') || safeMsg.includes('localhost');
    return NextResponse.json(
      {
        success: false,
        error: {
          code: 'DATABASE_CONNECTION_REFUSED',
          message: isLocalhost
            ? 'Database connection failed (127.0.0.1:3306 refused). On Vercel, MYSQL_HOST cannot be 127.0.0.1 — set MYSQL_HOST to your Hostinger Remote MySQL IP/hostname and allow Any Host (%) in Hostinger -> Databases -> Remote MySQL.'
            : `Database connection refused (${safeMsg}). Verify MYSQL_HOST, MYSQL_PORT, and Remote MySQL firewall access.`,
        },
      },
      { status: 503 }
    );
  }

  if (
    errCode === 'ER_ACCESS_DENIED_ERROR' ||
    errCode === 'ER_DBACCESS_DENIED_ERROR' ||
    errCode === 'ENOTFOUND' ||
    errCode === 'ETIMEDOUT' ||
    errCode === 'EHOSTUNREACH' ||
    safeMsg.includes('Access denied for user')
  ) {
    return NextResponse.json(
      {
        success: false,
        error: {
          code: 'DATABASE_AUTH_OR_NETWORK_ERROR',
          message: `MySQL connection error (${errCode || 'DB_ERROR'}): ${safeMsg}. Ensure Remote MySQL -> "Any Host (%)" is enabled for this database in Hostinger hPanel.`,
        },
      },
      { status: 503 }
    );
  }

  return NextResponse.json(
    {
      success: false,
      error: {
        code: 'INTERNAL_SERVER_ERROR',
        message: 'An unexpected error occurred while processing the request.',
      },
    },
    { status: 500 }
  );
}

export function parsePositiveInt(
  value: string | number | null | undefined,
  fieldName: string
): number {
  const num = Number(value);
  if (!Number.isInteger(num) || num <= 0) {
    throw new ApiError(
      400,
      'VALIDATION_ERROR',
      `Invalid ${fieldName}: expected a positive integer.`
    );
  }
  return num;
}

export function parseOptionalPositiveInt(
  value: string | null | undefined,
  fieldName: string
): number | undefined {
  if (value === null || value === undefined || value === '' || value === 'all') {
    return undefined;
  }
  return parsePositiveInt(value, fieldName);
}

export function sanitizeText(
  value: unknown,
  maxLength: number = 255
): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = String(value).trim();
  if (!trimmed) return null;
  return trimmed.slice(0, maxLength);
}

export function validateEmailAddress(email: string | null): string | null {
  if (!email) return null;
  const normalized = email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized) || normalized.length > 191) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid email address format.');
  }
  return normalized;
}

export function validateUsername(username: string | null): string | null {
  if (!username) return null;
  const normalized = username.trim().toLowerCase();
  if (!/^[a-z0-9._@-]{2,100}$/.test(normalized)) {
    throw new ApiError(
      400,
      'VALIDATION_ERROR',
      'Username must be 2–100 characters (letters, numbers, dots, underscores, or hyphens, with no spaces).'
    );
  }
  return normalized;
}

export function normalizePhoneNumber(phone: string | null): string | null {
  if (!phone) return null;
  const cleaned = phone.replace(/[^\d+]/g, '').trim();
  if (!cleaned) return null;
  if (cleaned.length < 6 || cleaned.length > 24) {
    throw new ApiError(
      400,
      'VALIDATION_ERROR',
      'Phone number must contain between 6 and 24 digits.'
    );
  }
  return cleaned;
}
