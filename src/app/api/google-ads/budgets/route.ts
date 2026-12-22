import dayjs from 'dayjs';
import customParseFormat from 'dayjs/plugin/customParseFormat';
import { NextRequest, NextResponse } from 'next/server';
import type { RowDataPacket } from 'mysql2/promise';
import { executeStatement, queryOne } from '@/lib/db';
import { getSpendingReferenceWindows, isValidIsoDate } from '@/lib/dates';
import { ensureMonthlyBudgetSchema } from '@/lib/google-ads/budget-schema';
import { canAccessDealer, requireAuth } from '@/lib/security/auth';
import { sha256Hex } from '@/lib/security/encryption';
import {
  ApiError,
  handleApiError,
  parseOptionalPositiveInt,
  parsePositiveInt,
  sanitizeText,
} from '@/lib/security/validation';

dayjs.extend(customParseFormat);

function parseCsvLine(line: string): string[] {
  const cells: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      cells.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

function parseFlexibleBillingDate(raw: string): string | null {
  const cleaned = (raw || '').replace(/^["']|["']$/g, '').trim();
  if (!cleaned) return null;
  if (isValidIsoDate(cleaned)) return cleaned;

  const formats = [
    'MMM D, YYYY',
    'MMM DD, YYYY',
    'MMMM D, YYYY',
    'MMMM DD, YYYY',
    'D MMM YYYY',
    'DD MMM YYYY',
    'MM/DD/YYYY',
    'M/D/YYYY',
    'DD/MM/YYYY',
    'D/M/YYYY',
    'YYYY/MM/DD',
  ];
  for (const fmt of formats) {
    const d = dayjs(cleaned, fmt, true);
    if (d.isValid()) return d.format('YYYY-MM-DD');
  }

  const loose = dayjs(cleaned);
  if (loose.isValid() && loose.year() >= 2020 && loose.year() <= 2035) {
    return loose.format('YYYY-MM-DD');
  }
  return null;
}

function parseCurrencyAmount(raw: string): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '--' || trimmed === '—') return null;

  const isParenNegative = /^\(.*\)$/.test(trimmed);
  const numericOnly = trimmed.replace(/[^0-9.-]/g, '');
  if (!numericOnly || numericOnly === '-' || numericOnly === '.') return null;

  const val = Number(numericOnly);
  if (!Number.isFinite(val) || val === 0) return null;
  return Math.abs(isParenNegative ? -Math.abs(val) : val);
}

/**
 * Extracts "Funds Added" / "Payment" rows from an exported Google Ads
 * `Billing -> Transactions -> Download CSV` file.
 */
function extractPaymentsFromGoogleAdsBillingCsv(csvContent: string): Array<{
  date: string;
  description: string;
  amount: number;
}> {
  const lines = csvContent
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  let dateIdx = -1;
  let descIdx = -1;
  let amountIdx = -1;
  let creditsIdx = -1;
  let headerRowIndex = -1;

  for (let i = 0; i < Math.min(lines.length, 20); i++) {
    const cols = parseCsvLine(lines[i]).map((c) => c.toLowerCase());
    const dCol = cols.findIndex((c) => c === 'date' || c.includes('date'));
    const descCol = cols.findIndex(
      (c) =>
        c.includes('description') ||
        c.includes('activity') ||
        c.includes('details') ||
        c.includes('transaction')
    );
    const amtCol = cols.findIndex(
      (c) => c.includes('amount') || c.includes('payment')
    );
    const credCol = cols.findIndex((c) => c.includes('credit'));

    if (dCol !== -1 && descCol !== -1 && (amtCol !== -1 || credCol !== -1)) {
      headerRowIndex = i;
      dateIdx = dCol;
      descIdx = descCol;
      amountIdx = amtCol;
      creditsIdx = credCol;
      break;
    }
  }

  const results: Array<{ date: string; description: string; amount: number }> =
    [];

  const startLine = headerRowIndex !== -1 ? headerRowIndex + 1 : 0;
  for (let i = startLine; i < lines.length; i++) {
    const cols = parseCsvLine(lines[i]);
    if (cols.length < 2) continue;

    const rawDate = dateIdx !== -1 ? cols[dateIdx] || '' : cols[0] || '';
    const parsedDate = parseFlexibleBillingDate(rawDate);
    if (!parsedDate) continue;

    const rawDesc = (
      descIdx !== -1 ? cols[descIdx] || '' : cols[1] || ''
    ).trim();
    const lowerDesc = rawDesc.toLowerCase();

    // Ignore campaign charges, starting/ending balance lines, taxes, and failed/declined payments
    if (
      !rawDesc ||
      lowerDesc.includes('starting balance') ||
      lowerDesc.includes('ending balance') ||
      lowerDesc.includes('declined') ||
      lowerDesc.includes('failed') ||
      lowerDesc.startsWith('campaigns') ||
      lowerDesc.includes('tax') ||
      lowerDesc.includes('gst') ||
      lowerDesc.includes('vat') ||
      lowerDesc.includes('regulatory')
    ) {
      continue;
    }

    const isPaymentRow =
      lowerDesc.includes('payment') ||
      lowerDesc.includes('funds added') ||
      lowerDesc.includes('prepayment') ||
      lowerDesc.includes('top-up') ||
      lowerDesc.includes('top up') ||
      lowerDesc.includes('transfer') ||
      lowerDesc.includes('upi') ||
      lowerDesc.includes('netbanking') ||
      lowerDesc.includes('visa') ||
      lowerDesc.includes('mastercard') ||
      lowerDesc.includes('amex');

    if (!isPaymentRow) continue;

    let amount: number | null = null;
    if (creditsIdx !== -1 && cols[creditsIdx]) {
      amount = parseCurrencyAmount(cols[creditsIdx]);
    }
    if (!amount && amountIdx !== -1 && cols[amountIdx]) {
      amount = parseCurrencyAmount(cols[amountIdx]);
    }
    if (!amount) {
      for (let c = cols.length - 1; c >= 2; c--) {
        amount = parseCurrencyAmount(cols[c]);
        if (amount) break;
      }
    }

    if (amount && amount > 0) {
      results.push({
        date: parsedDate,
        description: rawDesc.slice(0, 255),
        amount: Number(amount.toFixed(4)),
      });
    }
  }

  return results;
}

/**
 * POST /api/google-ads/budgets
 * Manages Google Ads Billing Funds Added for a clinic/dealership account:
 * 1) `csvContent`: Parses an exported Google Ads `Billing -> Transactions` CSV and imports all payments
 * 2) `action === 'add_payment'`: Records a Google Ads Billing payment (date, amount, payment method/note)
 * 3) `action === 'delete_transaction'`: Removes a manual/CSV billing payment entry
 * 4) `mode === 'set' | 'add'` or `resetToAuto`: Sets or resets a monthly budget override
 */
export async function POST(request: NextRequest) {
  try {
    const user = await requireAuth({ roles: ['super_admin', 'dealer_admin'] });
    await ensureMonthlyBudgetSchema();

    const body = (await request.json()) as {
      action?: 'add_payment' | 'import_csv' | 'delete_transaction' | 'override';
      accountId?: number;
      dealerId?: number;
      transactionId?: number;
      transactionDate?: string;
      csvContent?: string;
      budgetMonth?: string;
      budgetAmount?: number | string;
      mode?: 'set' | 'add';
      resetToAuto?: boolean;
      notes?: string | null;
    };

    // Delete an individual manual / CSV billing payment transaction
    if (body.action === 'delete_transaction' && body.transactionId) {
      const txId = parsePositiveInt(body.transactionId, 'transactionId');
      const txRow = await queryOne<RowDataPacket>(
        `SELECT id, dealer_id, source FROM google_ads_billing_transactions WHERE id = ? LIMIT 1`,
        [txId]
      );
      if (!txRow) {
        throw new ApiError(404, 'NOT_FOUND', 'Billing entry not found.');
      }
      if (!canAccessDealer(user, Number(txRow.dealer_id))) {
        throw new ApiError(403, 'FORBIDDEN_DEALER', 'Unauthorized dealership.');
      }
      await executeStatement(
        `DELETE FROM google_ads_billing_transactions WHERE id = ?`,
        [txId]
      );
      return NextResponse.json({
        success: true,
        message: 'Removed billing payment entry.',
      });
    }

    const reqAccountId = parseOptionalPositiveInt(
      body.accountId !== undefined ? String(body.accountId) : null,
      'accountId'
    );
    const reqDealerId = parseOptionalPositiveInt(
      body.dealerId !== undefined ? String(body.dealerId) : null,
      'dealerId'
    );

    let targetAcct: RowDataPacket | null = null;
    if (reqAccountId) {
      targetAcct = await queryOne<RowDataPacket>(
        `SELECT id, dealer_id, account_name, currency_code, timezone
         FROM google_ads_accounts
         WHERE id = ? AND is_manager_account = 0
         LIMIT 1`,
        [reqAccountId]
      );
    } else if (reqDealerId) {
      targetAcct = await queryOne<RowDataPacket>(
        `SELECT id, dealer_id, account_name, currency_code, timezone
         FROM google_ads_accounts
         WHERE dealer_id = ? AND is_manager_account = 0
         ORDER BY id ASC
         LIMIT 1`,
        [reqDealerId]
      );
    } else if (user.role !== 'super_admin' && user.dealerIds.length === 1) {
      targetAcct = await queryOne<RowDataPacket>(
        `SELECT id, dealer_id, account_name, currency_code, timezone
         FROM google_ads_accounts
         WHERE dealer_id = ? AND is_manager_account = 0
         ORDER BY id ASC
         LIMIT 1`,
        [user.dealerIds[0]]
      );
    }

    if (!targetAcct) {
      throw new ApiError(
        404,
        'ACCOUNT_NOT_FOUND',
        'Select a specific clinic/dealership Google Ads account first.'
      );
    }

    const dealerId = Number(targetAcct.dealer_id);
    const accountId = Number(targetAcct.id);
    if (!canAccessDealer(user, dealerId)) {
      throw new ApiError(
        403,
        'FORBIDDEN_DEALER',
        'You do not have permission to update this dealership billing record.'
      );
    }

    const currencyCode = String(targetAcct.currency_code || 'USD')
      .toUpperCase()
      .slice(0, 3);
    const win = getSpendingReferenceWindows(
      String(targetAcct.timezone || 'UTC')
    );

    // Mode A: Import Google Ads `Billing -> Transactions` CSV file
    if (body.action === 'import_csv' || typeof body.csvContent === 'string') {
      const csvRaw = (body.csvContent || '').trim();
      if (!csvRaw) {
        throw new ApiError(
          400,
          'VALIDATION_ERROR',
          'Uploaded Google Ads Billing CSV is empty.'
        );
      }

      const extracted = extractPaymentsFromGoogleAdsBillingCsv(csvRaw);
      if (extracted.length === 0) {
        throw new ApiError(
          400,
          'NO_PAYMENTS_FOUND',
          'No payment / funds-added rows were detected in this CSV. Download the CSV from Google Ads -> Billing -> Transactions.'
        );
      }

      let importedCount = 0;
      for (const item of extracted) {
        const dedupeHash = sha256Hex(
          `billing_csv:${accountId}:${item.date}:${item.description}:${item.amount.toFixed(2)}`
        );
        await executeStatement(
          `INSERT INTO google_ads_billing_transactions
            (dealer_id, account_id, transaction_date, transaction_type, amount, currency_code, description, source, dedupe_hash)
           VALUES (?, ?, ?, 'payment', ?, ?, ?, 'billing_csv_import', ?)
           ON DUPLICATE KEY UPDATE
             amount = VALUES(amount),
             description = VALUES(description)`,
          [
            dealerId,
            accountId,
            item.date,
            item.amount,
            currencyCode,
            item.description,
            dedupeHash,
          ]
        );
        importedCount++;
      }

      return NextResponse.json({
        success: true,
        importedCount,
        message: `Imported ${importedCount} Google Ads Billing payment transaction(s) for "${targetAcct.account_name}".`,
      });
    }

    // Mode B: Record a single Google Ads Billing Payment entry (Date + Amount + Description)
    if (body.action === 'add_payment') {
      const parsedAmount = Number(body.budgetAmount);
      if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
        throw new ApiError(
          400,
          'VALIDATION_ERROR',
          'Enter a payment amount greater than 0.'
        );
      }
      const txDate =
        body.transactionDate && isValidIsoDate(body.transactionDate)
          ? body.transactionDate
          : win.today;
      const desc =
        sanitizeText(body.notes, 255) || 'Google Ads Billing Payment Added';
      const dedupeHash = sha256Hex(
        `manual_pay:${accountId}:${txDate}:${desc}:${parsedAmount.toFixed(2)}:${Date.now()}`
      );

      await executeStatement(
        `INSERT INTO google_ads_billing_transactions
          (dealer_id, account_id, transaction_date, transaction_type, amount, currency_code, description, source, dedupe_hash)
         VALUES (?, ?, ?, 'payment', ?, ?, ?, 'manual_entry', ?)`,
        [
          dealerId,
          accountId,
          txDate,
          Number(parsedAmount.toFixed(4)),
          currencyCode,
          desc,
          dedupeHash,
        ]
      );

      return NextResponse.json({
        success: true,
        accountId,
        transactionDate: txDate,
        amount: Number(parsedAmount.toFixed(2)),
        currencyCode,
        message: `Recorded Google Ads Billing payment for "${targetAcct.account_name}".`,
      });
    }

    // Mode C: Reset manual overrides / entries or set direct monthly budget override
    const budgetMonth =
      body.budgetMonth && /^\d{4}-\d{2}$/.test(body.budgetMonth.trim())
        ? body.budgetMonth.trim()
        : win.currentMonthStart.slice(0, 7);

    if (body.resetToAuto) {
      await executeStatement(
        `DELETE FROM google_ads_monthly_budgets
         WHERE account_id = ? AND budget_month = ? AND budget_source = 'manual_override'`,
        [accountId, budgetMonth]
      );
      return NextResponse.json({
        success: true,
        accountId,
        budgetMonth,
        message: `Reset "${targetAcct.account_name}" (${budgetMonth}) to Google Ads Billing synced records.`,
      });
    }

    const parsedAmount = Number(body.budgetAmount);
    if (!Number.isFinite(parsedAmount) || parsedAmount < 0) {
      throw new ApiError(
        400,
        'VALIDATION_ERROR',
        'Enter a valid non-negative amount.'
      );
    }

    let finalAmount = Number(parsedAmount.toFixed(4));
    if (body.mode === 'add') {
      const existing = await queryOne<RowDataPacket>(
        `SELECT budget_amount
         FROM google_ads_monthly_budgets
         WHERE account_id = ? AND budget_month = ?
         LIMIT 1`,
        [accountId, budgetMonth]
      );
      finalAmount = Number(
        (Number(existing?.budget_amount || 0) + parsedAmount).toFixed(4)
      );
    }

    const notes = sanitizeText(body.notes, 255);

    await executeStatement(
      `INSERT INTO google_ads_monthly_budgets
        (dealer_id, account_id, budget_month, budget_amount, currency_code, budget_source, notes, updated_by_user_id)
       VALUES (?, ?, ?, ?, ?, 'manual_override', ?, ?)
       ON DUPLICATE KEY UPDATE
         budget_amount = VALUES(budget_amount),
         currency_code = VALUES(currency_code),
         budget_source = 'manual_override',
         notes = COALESCE(VALUES(notes), notes),
         updated_by_user_id = VALUES(updated_by_user_id)`,
      [
        dealerId,
        accountId,
        budgetMonth,
        finalAmount,
        currencyCode,
        notes,
        user.id,
      ]
    );

    return NextResponse.json({
      success: true,
      accountId,
      dealerId,
      budgetMonth,
      budgetAmount: Number(finalAmount.toFixed(2)),
      currencyCode,
      message: `Saved monthly billing amount for "${targetAcct.account_name}" (${budgetMonth}).`,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
