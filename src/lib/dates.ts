import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';
import timezone from 'dayjs/plugin/timezone';
import customParseFormat from 'dayjs/plugin/customParseFormat';
import type { DateRangePreset } from '@/types/ads';

dayjs.extend(utc);
dayjs.extend(timezone);
dayjs.extend(customParseFormat);

const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export function sanitizeTimezone(tz?: string | null): string {
  if (!tz) return 'UTC';
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
    return tz;
  } catch {
    return 'UTC';
  }
}

export function isValidIsoDate(value?: string | null): value is string {
  if (!value || !ISO_DATE_REGEX.test(value)) return false;
  const parsed = dayjs(value, 'YYYY-MM-DD', true);
  return parsed.isValid();
}

export interface ResolvedDateRange {
  preset: DateRangePreset;
  startDate: string;
  endDate: string;
  timezone: string;
}

/**
 * Resolves a reporting date range in the Google Ads account's configured timezone.
 */
export function resolveDateRange(options: {
  preset?: string | null;
  startDate?: string | null;
  endDate?: string | null;
  timezone?: string | null;
}): ResolvedDateRange {
  const safeTz = sanitizeTimezone(options.timezone);
  const nowInTz = dayjs().tz(safeTz);

  const validPresets: DateRangePreset[] = [
    'today',
    'yesterday',
    'this_week',
    'last_7_days',
    'last_30_days',
    'this_month',
    'last_month',
    'custom',
  ];

  const requestedPreset = validPresets.includes(options.preset as DateRangePreset)
    ? (options.preset as DateRangePreset)
    : options.startDate && options.endDate
      ? 'custom'
      : 'this_month';

  if (requestedPreset === 'custom') {
    if (!isValidIsoDate(options.startDate) || !isValidIsoDate(options.endDate)) {
      throw new Error(
        'Custom date range requires valid startDate and endDate in YYYY-MM-DD format.'
      );
    }
    if (options.startDate > options.endDate) {
      throw new Error('startDate cannot be later than endDate.');
    }
    const diffDays = dayjs(options.endDate).diff(dayjs(options.startDate), 'day');
    if (diffDays > 730) {
      throw new Error('Date range cannot exceed 730 days in a single query.');
    }
    return {
      preset: 'custom',
      startDate: options.startDate,
      endDate: options.endDate,
      timezone: safeTz,
    };
  }

  switch (requestedPreset) {
    case 'today': {
      const d = nowInTz.format('YYYY-MM-DD');
      return { preset: 'today', startDate: d, endDate: d, timezone: safeTz };
    }
    case 'yesterday': {
      const d = nowInTz.subtract(1, 'day').format('YYYY-MM-DD');
      return { preset: 'yesterday', startDate: d, endDate: d, timezone: safeTz };
    }
    case 'this_week': {
      return {
        preset: 'this_week',
        startDate: nowInTz.startOf('week').format('YYYY-MM-DD'),
        endDate: nowInTz.format('YYYY-MM-DD'),
        timezone: safeTz,
      };
    }
    case 'last_7_days': {
      return {
        preset: 'last_7_days',
        startDate: nowInTz.subtract(6, 'day').format('YYYY-MM-DD'),
        endDate: nowInTz.format('YYYY-MM-DD'),
        timezone: safeTz,
      };
    }
    case 'this_month': {
      return {
        preset: 'this_month',
        startDate: nowInTz.startOf('month').format('YYYY-MM-DD'),
        endDate: nowInTz.format('YYYY-MM-DD'),
        timezone: safeTz,
      };
    }
    case 'last_month': {
      const prevMonth = nowInTz.subtract(1, 'month');
      return {
        preset: 'last_month',
        startDate: prevMonth.startOf('month').format('YYYY-MM-DD'),
        endDate: prevMonth.endOf('month').format('YYYY-MM-DD'),
        timezone: safeTz,
      };
    }
    case 'last_30_days':
    default: {
      return {
        preset: 'last_30_days',
        startDate: nowInTz.subtract(29, 'day').format('YYYY-MM-DD'),
        endDate: nowInTz.format('YYYY-MM-DD'),
        timezone: safeTz,
      };
    }
  }
}

/**
 * Computes Today, Yesterday, Current Month, and Previous Month date boundaries
 * in a specific Google Ads account's reporting timezone.
 */
export function getSpendingReferenceWindows(accountTimezone?: string | null) {
  const safeTz = sanitizeTimezone(accountTimezone);
  const now = dayjs().tz(safeTz);
  const prevMonth = now.subtract(1, 'month');

  return {
    timezone: safeTz,
    today: now.format('YYYY-MM-DD'),
    yesterday: now.subtract(1, 'day').format('YYYY-MM-DD'),
    currentMonthStart: now.startOf('month').format('YYYY-MM-DD'),
    currentMonthEnd: now.format('YYYY-MM-DD'),
    currentMonthLabel: now.format('MMMM YYYY'),
    daysElapsedInMonth: Math.max(1, now.date()),
    daysInCurrentMonth: now.daysInMonth(),
    previousMonthStart: prevMonth.startOf('month').format('YYYY-MM-DD'),
    previousMonthEnd: prevMonth.endOf('month').format('YYYY-MM-DD'),
    previousMonthLabel: prevMonth.format('MMMM YYYY'),
  };
}

export function enumerateDatesBetween(startDate: string, endDate: string): string[] {
  const dates: string[] = [];
  let cursor = dayjs(startDate, 'YYYY-MM-DD');
  const end = dayjs(endDate, 'YYYY-MM-DD');
  while (cursor.isBefore(end) || cursor.isSame(end, 'day')) {
    dates.push(cursor.format('YYYY-MM-DD'));
    cursor = cursor.add(1, 'day');
  }
  return dates;
}

export function toMySqlDateTime(dateInput?: string | Date | null): string {
  if (!dateInput) {
    return dayjs().utc().format('YYYY-MM-DD HH:mm:ss');
  }
  if (typeof dateInput === 'string') {
    const trimmed = dateInput.trim();
    // Preserve timezone-less Google Ads wall-clock timestamps (e.g. "2026-12-08 09:15:00" or "2026-12-08T09:15:00")
    // without shifting by the host OS local timezone offset
    const localMatch = trimmed.match(
      /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2})?)$/
    );
    if (localMatch) {
      const timePart =
        localMatch[2].length === 5 ? `${localMatch[2]}:00` : localMatch[2];
      return `${localMatch[1]} ${timePart}`;
    }
  }
  const parsed = dayjs(dateInput);
  if (!parsed.isValid()) {
    return dayjs().utc().format('YYYY-MM-DD HH:mm:ss');
  }
  return parsed.utc().format('YYYY-MM-DD HH:mm:ss');
}
