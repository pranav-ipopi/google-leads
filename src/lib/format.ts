/**
 * Formats monetary values dynamically using the Google Ads account's currency code.
 * Never hardcodes INR or USD.
 */
export function formatCurrency(
  amount: number | null | undefined,
  currencyCode: string = 'USD',
  maximumFractionDigits: number = 2
): string {
  const safeAmount = Number.isFinite(Number(amount)) ? Number(amount) : 0;
  const normalizedCurrency = (currencyCode || 'USD').trim().toUpperCase();

  try {
    return new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency: normalizedCurrency,
      minimumFractionDigits: 2,
      maximumFractionDigits,
    }).format(safeAmount);
  } catch {
    return `${normalizedCurrency} ${safeAmount.toFixed(2)}`;
  }
}

export function formatNumber(
  value: number | null | undefined,
  maximumFractionDigits: number = 0
): string {
  const safeVal = Number.isFinite(Number(value)) ? Number(value) : 0;
  return new Intl.NumberFormat(undefined, {
    maximumFractionDigits,
  }).format(safeVal);
}

export function formatCompactNumber(
  value: number | null | undefined,
  maximumFractionDigits: number = 1
): string {
  const safeVal = Number.isFinite(Number(value)) ? Number(value) : 0;
  try {
    return new Intl.NumberFormat(undefined, {
      notation: 'compact',
      maximumFractionDigits,
    }).format(safeVal);
  } catch {
    return formatNumber(safeVal, 0);
  }
}

export function formatPercent(
  value: number | null | undefined,
  fractionDigits: number = 2
): string {
  const safeVal = Number.isFinite(Number(value)) ? Number(value) : 0;
  return `${safeVal.toFixed(fractionDigits)}%`;
}

export function normalizeCustomerId(rawId: string | null | undefined): string {
  if (!rawId) return '';
  return rawId.replace(/[\s-]/g, '').trim();
}

export function isValidCustomerId(rawId: string | null | undefined): boolean {
  const clean = normalizeCustomerId(rawId);
  return /^\d{10}$/.test(clean);
}

export function formatCustomerId(rawId: string | null | undefined): string {
  const clean = normalizeCustomerId(rawId);
  if (/^\d{10}$/.test(clean)) {
    return `${clean.slice(0, 3)}-${clean.slice(3, 6)}-${clean.slice(6)}`;
  }
  return rawId || '';
}

/**
 * Escapes CSV cell values safely, including CSV formula injection prevention
 * for untrusted strings beginning with =, +, -, @, tab, or carriage return.
 */
export function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let str = String(value);
  if (/^[=+\-@\t\r]/.test(str) && !/^-[0-9]+(\.[0-9]+)?$/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function buildCsvDocument(headers: string[], rows: unknown[][]): string {
  const headerLine = headers.map(escapeCsvCell).join(',');
  const bodyLines = rows.map((row) => row.map(escapeCsvCell).join(','));
  return [headerLine, ...bodyLines].join('\r\n');
}
