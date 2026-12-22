import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';
import timezone from 'dayjs/plugin/timezone';

dayjs.extend(utc);
dayjs.extend(timezone);

export const WEBHOOK_TIMEZONE = 'Asia/Kolkata';

/**
 * Formats a UTC MySQL DATETIME ("YYYY-MM-DD HH:mm:ss") or ISO-8601 timestamp
 * into human-readable Asia/Kolkata (IST) format.
 */
export function formatIstTimestamp(
  value: string | null | undefined
): string | null {
  if (!value) return null;
  const trimmed = String(value).trim();
  if (!trimmed) return null;

  const hasExplicitOffset =
    trimmed.endsWith('Z') || /[+-]\d{2}:?\d{2}$/.test(trimmed);
  const parsed = hasExplicitOffset
    ? dayjs(trimmed).tz(WEBHOOK_TIMEZONE)
    : dayjs.utc(trimmed.replace(' ', 'T') + 'Z').tz(WEBHOOK_TIMEZONE);

  if (!parsed.isValid()) return trimmed;
  return `${parsed.format('DD MMM YYYY, hh:mm:ss A')} IST`;
}

/**
 * Parses an incoming webhook `created_at` timestamp (ISO-8601 with offset like
 * "2026-12-18T09:30:00+05:30", or bare "YYYY-MM-DD HH:mm:ss" interpreted in Asia/Kolkata)
 * into a UTC MySQL DATETIME string ("YYYY-MM-DD HH:mm:ss").
 */
export function parseWebhookTimestampToUtcMysql(
  rawValue: unknown
): { utcMysql: string; isoIst: string } {
  const nowUtc = dayjs.utc();
  if (rawValue === null || rawValue === undefined || rawValue === '') {
    return {
      utcMysql: nowUtc.format('YYYY-MM-DD HH:mm:ss'),
      isoIst: nowUtc.tz(WEBHOOK_TIMEZONE).format('YYYY-MM-DDTHH:mm:ssZ'),
    };
  }

  const raw = String(rawValue).trim();
  const hasOffset = raw.endsWith('Z') || /[+-]\d{2}:?\d{2}$/.test(raw);
  const parsed = hasOffset
    ? dayjs(raw)
    : dayjs.tz(raw, WEBHOOK_TIMEZONE);

  if (!parsed.isValid()) {
    return {
      utcMysql: nowUtc.format('YYYY-MM-DD HH:mm:ss'),
      isoIst: nowUtc.tz(WEBHOOK_TIMEZONE).format('YYYY-MM-DDTHH:mm:ssZ'),
    };
  }

  return {
    utcMysql: parsed.utc().format('YYYY-MM-DD HH:mm:ss'),
    isoIst: parsed.tz(WEBHOOK_TIMEZONE).format('YYYY-MM-DDTHH:mm:ssZ'),
  };
}

/**
 * Converts YYYY-MM-DD start/end filter dates in Asia/Kolkata (+05:30)
 * into UTC MySQL DATETIME boundaries for indexed WHERE queries.
 */
export function istDateRangeToUtcMysqlBounds(
  startDate?: string | null,
  endDate?: string | null
): { startUtc?: string; endUtc?: string } {
  const result: { startUtc?: string; endUtc?: string } = {};
  if (startDate && /^\d{4}-\d{2}-\d{2}$/.test(startDate.trim())) {
    const s = dayjs.tz(`${startDate.trim()} 00:00:00`, WEBHOOK_TIMEZONE);
    if (s.isValid()) {
      result.startUtc = s.utc().format('YYYY-MM-DD HH:mm:ss');
    }
  }
  if (endDate && /^\d{4}-\d{2}-\d{2}$/.test(endDate.trim())) {
    const e = dayjs.tz(`${endDate.trim()} 23:59:59`, WEBHOOK_TIMEZONE);
    if (e.isValid()) {
      result.endUtc = e.utc().format('YYYY-MM-DD HH:mm:ss');
    }
  }
  return result;
}
