'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import dayjs from 'dayjs';
import { GoogleAdsPerformanceCharts } from '@/components/dashboard/PerformanceCharts';
import { useDashboard } from '@/components/layout/DashboardContext';
import {
  IconAlertTriangle,
  IconBuilding,
  IconCampaigns,
  IconClock,
  IconClose,
  IconGoogle,
  IconLeads,
  IconPlus,
  IconRefresh,
  IconSparkles,
} from '@/components/ui/Icons';
import { PopupModal } from '@/components/ui/PopupModal';
import {
  formatCurrency,
  formatNumber,
} from '@/lib/format';
import type {
  DailyPerformancePoint,
  DashboardSummaryReport,
  DateRangePreset,
  SpendingOverviewReport,
} from '@/types/ads';

function formatPresetHeading(
  preset: DateRangePreset,
  isSingleCustomDay = false
): string {
  switch (preset) {
    case 'yesterday':
      return "Yesterday's";
    case 'this_week':
      return 'This Week';
    case 'this_month':
      return 'Monthly';
    case 'last_month':
      return 'Last Month';
    case 'last_7_days':
      return 'Last 7 Days';
    case 'last_30_days':
      return 'Last 30 Days';
    case 'custom':
      return isSingleCustomDay ? 'Selected Date' : 'Custom Period';
    default:
      return 'Monthly';
  }
}

export default function DashboardOverviewPage() {
  const {
    user,
    dealers,
    clientAccounts,
    selectedDealerId,
    selectedAccountId,
    selectClientAccount,
    formatAccountOptionLabel,
    datePreset,
    customStartDate,
    customEndDate,
    buildFilterQueryString,
    refreshVersion,
    triggerSync,
    syncing,
  } = useDashboard();

  const isSuperAdmin = user.role === 'super_admin';
  const showLeadQualification = !isSuperAdmin;
  const singleDealer = !isSuperAdmin && dealers.length === 1 ? dealers[0] : null;
  const hasMultipleClientAccounts =
    !isSuperAdmin && clientAccounts.length > 1;
  const activeClientAccount =
    !isSuperAdmin && selectedAccountId !== 'all'
      ? clientAccounts.find((a) => String(a.id) === selectedAccountId) || null
      : !isSuperAdmin && clientAccounts.length === 1
        ? clientAccounts[0]
        : null;

  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const hasLoadedOnceRef = useRef<boolean>(false);

  const [summary, setSummary] = useState<DashboardSummaryReport | null>(null);
  const [dailySeries, setDailySeries] = useState<DailyPerformancePoint[]>([]);
  const [spending, setSpending] = useState<SpendingOverviewReport | null>(null);

  // Google Ads Billing Funds Added modal (record payment or import Google Ads Billing -> Transactions CSV)
  const [showBudgetModal, setShowBudgetModal] = useState(false);
  const [billingTab, setBillingTab] = useState<'payment' | 'csv'>('payment');
  const [paymentDate, setPaymentDate] = useState(
    dayjs().format('YYYY-MM-DD')
  );
  const [budgetInput, setBudgetInput] = useState('');
  const [budgetNotes, setBudgetNotes] = useState('');
  const [csvFileName, setCsvFileName] = useState<string | null>(null);
  const [csvTextContent, setCsvTextContent] = useState<string>('');
  const [budgetSaving, setBudgetSaving] = useState(false);
  const [budgetError, setBudgetError] = useState<string | null>(null);

  const fetchDashboardData = useCallback(
    async (isManualRefresh = false) => {
      if (!hasLoadedOnceRef.current) {
        setLoading(true);
      } else if (isManualRefresh) {
        setRefreshing(true);
      }
      setError(null);

      try {
        const qs = buildFilterQueryString();
        const [sumRes, dailyRes, spendRes] = await Promise.all([
          fetch(`/api/google-ads/reports/summary?${qs}`, { cache: 'no-store' }),
          isSuperAdmin
            ? fetch(`/api/google-ads/reports/daily?${qs}`, { cache: 'no-store' })
            : Promise.resolve(null),
          fetch(`/api/google-ads/reports/spending?${qs}`, { cache: 'no-store' }),
        ]);

        const [sumJson, dailyJson, spendJson] = await Promise.all([
          sumRes.json(),
          dailyRes ? dailyRes.json() : Promise.resolve({ series: [] }),
          spendRes.json(),
        ]);

        if (!sumRes.ok || !sumJson.success) {
          throw new Error(
            sumJson?.error?.message || 'Failed to load summary report.'
          );
        }

        setSummary(sumJson.report);
        setDailySeries(dailyJson.series || []);
        setSpending(spendJson.spending || null);
        hasLoadedOnceRef.current = true;
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : 'Unable to fetch Google Ads analytics data.'
        );
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [buildFilterQueryString, isSuperAdmin]
  );

  useEffect(() => {
    void fetchDashboardData(false);
  }, [fetchDashboardData, refreshVersion]);

  // Calm 5-minute silent data refresh so latest team lead remarks stay fresh without burning MySQL connections
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void fetchDashboardData(false);
      }
    }, 5 * 60_000);
    return () => window.clearInterval(timer);
  }, [fetchDashboardData]);

  const handleClientLiveRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      if (user.role === 'dealer_admin' || user.role === 'super_admin') {
        await triggerSync({ syncType: 'incremental', silent: true });
      }
      await fetchDashboardData(true);
    } finally {
      setRefreshing(false);
    }
  }, [user.role, triggerSync, fetchDashboardData]);

  const canManageMonthlyBudget =
    (user.role === 'super_admin' &&
      (selectedDealerId !== 'all' || selectedAccountId !== 'all')) ||
    (user.role === 'dealer_admin' &&
      (dealers.length === 1 ||
        selectedDealerId !== 'all' ||
        selectedAccountId !== 'all'));

  function openMonthlyBudgetModal(initialTab: 'payment' | 'csv' = 'payment') {
    setBillingTab(initialTab);
    setPaymentDate(
      spending?.currentMonthEndDate || dayjs().format('YYYY-MM-DD')
    );
    setBudgetInput('');
    setBudgetNotes('');
    setCsvFileName(null);
    setCsvTextContent('');
    setBudgetError(null);
    setShowBudgetModal(true);
  }

  function handleBillingCsvFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setCsvFileName(file.name);
    setBudgetError(null);
    const reader = new FileReader();
    reader.onload = () => {
      setCsvTextContent(typeof reader.result === 'string' ? reader.result : '');
    };
    reader.onerror = () => {
      setBudgetError('Failed to read CSV file.');
    };
    reader.readAsText(file);
  }

  async function handleSaveBillingFunds(e: React.FormEvent) {
    e.preventDefault();
    setBudgetSaving(true);
    setBudgetError(null);
    try {
      const payload: Record<string, unknown> = {};
      if (selectedAccountId !== 'all') {
        payload.accountId = Number(selectedAccountId);
      } else if (selectedDealerId !== 'all') {
        payload.dealerId = Number(selectedDealerId);
      } else if (singleDealer) {
        payload.dealerId = singleDealer.id;
      }

      if (billingTab === 'csv') {
        if (!csvTextContent.trim()) {
          setBudgetError(
            'Select a downloaded Google Ads Billing Transactions CSV file first.'
          );
          return;
        }
        payload.action = 'import_csv';
        payload.csvContent = csvTextContent;
      } else {
        payload.action = 'add_payment';
        payload.transactionDate = paymentDate;
        payload.budgetAmount = Number(budgetInput);
        payload.notes =
          budgetNotes.trim() || 'Google Ads Billing Payment Added';
      }

      const res = await fetch('/api/google-ads/budgets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        setBudgetError(
          json?.error?.message || 'Unable to save Google Ads Billing payment.'
        );
        return;
      }
      setShowBudgetModal(false);
      await fetchDashboardData(true);
    } catch {
      setBudgetError('Network error while saving Google Ads Billing payment.');
    } finally {
      setBudgetSaving(false);
    }
  }

  async function handleDeleteBillingTx(transactionId: number) {
    try {
      const res = await fetch('/api/google-ads/budgets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'delete_transaction',
          transactionId,
        }),
      });
      if (res.ok) {
        await fetchDashboardData(true);
      }
    } catch {
      // Ignore transient error
    }
  }

  const formattedLastSync =
    summary?.lastSyncedAt && dayjs(summary.lastSyncedAt).isValid()
      ? dayjs(summary.lastSyncedAt).format('DD MMM YYYY, hh:mm A')
      : null;

  const periodLabel = formatPresetHeading(
    datePreset,
    datePreset === 'custom' && customStartDate === customEndDate
  );

  return (
    <div className="space-y-7 animate-fade-in">
      {/* Executive Page Header */}
      {isSuperAdmin ? (
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <div className="mb-1.5 flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-[11px] font-bold text-emerald-700">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                Live Google Leads &amp; Ads
              </span>
              {summary && (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-2.5 py-0.5 text-[11px] font-medium text-slate-600 tabular-nums">
                  <IconClock className="h-3 w-3 text-slate-400" />
                  {summary.dateRange.startDate === summary.dateRange.endDate
                    ? summary.dateRange.startDate
                    : `${summary.dateRange.startDate} → ${summary.dateRange.endDate}`}{' '}
                  · {summary.dateRange.timezone}
                </span>
              )}
              {formattedLastSync && (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-blue-200/80 bg-blue-50/70 px-2.5 py-0.5 text-[11px] font-semibold text-blue-700">
                  Last Sync: {formattedLastSync}
                </span>
              )}
            </div>
            <h1 className="text-2xl font-extrabold tracking-tight text-slate-900">
              Google Ads &amp; Lead Intelligence
            </h1>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex h-9 items-center gap-2 rounded-xl border border-slate-200/90 bg-white px-3.5 text-xs font-bold text-slate-800 shadow-card">
              <IconGoogle className="h-4 w-4" />
              <span>Google Ads &amp; Leads</span>
            </div>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-4 rounded-2xl border border-slate-200/80 bg-white p-5 shadow-card lg:flex-row lg:items-center lg:justify-between">
          <div>
            <div className="mb-1.5 flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-[11px] font-bold text-emerald-700">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                Live Ads &amp; Lead Qualification
              </span>
              {summary && (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-[11px] font-medium text-slate-600 tabular-nums">
                  <IconClock className="h-3 w-3 text-slate-400" />
                  {summary.dateRange.startDate === summary.dateRange.endDate
                    ? summary.dateRange.startDate
                    : `${summary.dateRange.startDate} → ${summary.dateRange.endDate}`}{' '}
                  · {summary.dateRange.timezone}
                </span>
              )}
              <span className="inline-flex items-center gap-1.5 rounded-full border border-blue-200/80 bg-blue-50/70 px-2.5 py-0.5 text-[11px] font-semibold text-blue-700">
                Last Sync:{' '}
                {formattedLastSync ? formattedLastSync : 'Awaiting first sync'}
              </span>
            </div>
            <h1 className="text-xl font-extrabold tracking-tight text-slate-900 sm:text-2xl">
              {activeClientAccount
                ? `${activeClientAccount.accountName} — ${periodLabel} Ads & Lead Qualification`
                : singleDealer
                  ? `${singleDealer.dealerName} — ${periodLabel} Ads & Lead Qualification`
                  : `All Assigned Accounts (${clientAccounts.length}) — ${periodLabel} Ads & Lead Qualification`}
            </h1>
          </div>

          {/* Multi-Account Client Switcher + Instant Live Spend & Google Ads Billing Strip */}
          <div className="flex flex-wrap items-center gap-2">
            {hasMultipleClientAccounts && (
              <div className="relative flex items-center">
                <IconBuilding className="pointer-events-none absolute left-3 h-3.5 w-3.5 text-blue-600" />
                <select
                  value={selectedAccountId}
                  onChange={(e) => selectClientAccount(e.target.value)}
                  aria-label="Switch client account"
                  className="h-9 max-w-[300px] truncate rounded-xl border border-blue-300 bg-white pl-8 pr-8 text-xs font-bold text-slate-900 shadow-sm transition hover:border-blue-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/15"
                >
                  {clientAccounts.map((acct, idx) => (
                    <option key={acct.id} value={String(acct.id)}>
                      {formatAccountOptionLabel(acct, idx)}
                    </option>
                  ))}
                  <option value="all">
                    All My Accounts ({clientAccounts.length})
                  </option>
                </select>
              </div>
            )}
            {spending && (
              <>
                {spending.monthlyBudgetAdded > 0 && (
                  <div className="inline-flex h-9 items-center gap-2 rounded-xl border border-emerald-200/80 bg-emerald-50/80 px-3.5 text-xs font-bold text-slate-900 shadow-sm">
                    <span className="text-[11px] font-semibold uppercase tracking-wide text-emerald-700">
                      Billing Added:
                    </span>
                    <span className="font-extrabold text-emerald-950 tabular-nums">
                      {formatCurrency(
                        spending.monthlyBudgetAdded,
                        spending.primaryCurrency
                      )}
                    </span>
                  </div>
                )}
                <div className="inline-flex h-9 items-center gap-2 rounded-xl border border-blue-200/80 bg-gradient-to-r from-blue-50 to-indigo-50/80 px-3.5 text-xs font-bold text-slate-900 shadow-sm">
                  <span className="text-[11px] font-semibold uppercase tracking-wide text-blue-700">
                    Spent This Month:
                  </span>
                  <span className="font-extrabold text-blue-950 tabular-nums">
                    {formatCurrency(
                      spending.currentMonthSpend,
                      spending.primaryCurrency
                    )}
                  </span>
                </div>
              </>
            )}
            <button
              type="button"
              onClick={() => void handleClientLiveRefresh()}
              disabled={refreshing || syncing || loading}
              title="Fetch latest monthly budget, spend, advertising metrics, and lead remarks from Google Ads"
              className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold text-slate-700 shadow-sm transition hover:border-slate-300 hover:bg-slate-50 disabled:opacity-50"
            >
              <IconRefresh
                className={`h-3.5 w-3.5 text-blue-600 ${refreshing || syncing ? 'animate-spin' : ''
                  }`}
              />
              <span>{refreshing || syncing ? 'Syncing...' : 'Sync Spend'}</span>
            </button>
          </div>
        </div>
      )}

      {error && (
        <div className="flex items-center gap-3 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3.5 text-sm text-rose-700">
          <IconAlertTriangle className="h-4 w-4 shrink-0 text-rose-600" />
          <span>{error}</span>
        </div>
      )}

      {loading ? (
        <div className="space-y-6">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {Array.from({ length: 8 }).map((_, idx) => (
              <div
                key={idx}
                className="h-32 animate-pulse rounded-2xl border border-slate-200/70 bg-white p-5"
              />
            ))}
          </div>
          <div className="h-28 animate-pulse rounded-2xl bg-slate-900/10" />
        </div>
      ) : summary ? (
        <>
          {/* Multi-Currency Alert */}
          {summary.isMultiCurrency && (
            <div className="flex items-center gap-3 rounded-2xl border border-amber-200 bg-amber-50/90 px-4 py-3 text-xs text-amber-900">
              <IconAlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />
              <div>
                <strong>Multi-Currency Accounts Selected:</strong> (
                {summary.currencyBreakdowns
                  .map(
                    (b) =>
                      `${b.currencyCode}: ${formatCurrency(b.spend, b.currencyCode)}`
                  )
                  .join(' · ')}
                ). Primary cards reflect <strong>{summary.primaryCurrency}</strong>; select an individual account above for single-currency totals.
              </div>
            </div>
          )}

          {showLeadQualification ? (
            <>
              {/* ============================================================= */}
              {/* CLIENT THIS MONTH BUDGET ADDED, AD SPEND & CAMPAIGN BREAKDOWN  */}
              {/* ============================================================= */}
              {spending && (
                <section className="relative overflow-hidden rounded-2xl border border-blue-200/80 bg-white shadow-card">
                  <div className="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-emerald-500 via-blue-600 to-indigo-600" />

                  <div className="p-5 sm:p-6">
                    {/* Header Row */}
                    <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                      <div className="flex flex-wrap items-center gap-2.5">
                        <div className="inline-flex items-center gap-1.5 rounded-full border border-blue-200 bg-blue-50 px-3 py-1 text-[11px] font-bold uppercase tracking-wider text-blue-700">
                          <IconGoogle className="h-3.5 w-3.5" />
                          <span>
                            {spending.currentMonthLabel ||
                              dayjs().format('MMMM YYYY')}{' '}
                            Google Ads Billing &amp; Spend
                          </span>
                        </div>
                        {spending.billingProfile?.paymentsProfileId && (
                          <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-slate-600">
                            Billing Profile:{' '}
                            {spending.billingProfile.paymentsProfileName ||
                              spending.billingProfile.paymentsProfileId}
                          </span>
                        )}
                        <span className="text-xs text-slate-500 tabular-nums">
                          {spending.currentMonthStartDate} →{' '}
                          {spending.currentMonthEndDate} (Day{' '}
                          {spending.daysElapsedInMonth} of{' '}
                          {spending.daysInCurrentMonth})
                        </span>
                      </div>

                      {canManageMonthlyBudget && (
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => openMonthlyBudgetModal('csv')}
                            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 shadow-sm transition hover:border-blue-300 hover:bg-blue-50/50 hover:text-blue-700"
                          >
                            <span>Import Billing CSV</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => openMonthlyBudgetModal('payment')}
                            className="inline-flex items-center gap-1.5 rounded-xl border border-blue-200 bg-blue-50/70 px-3 py-1.5 text-xs font-bold text-blue-700 shadow-sm transition hover:bg-blue-100/80"
                          >
                            <IconPlus className="h-3.5 w-3.5" />
                            <span>Add Billing Payment</span>
                          </button>
                        </div>
                      )}
                    </div>

                    {/* Primary Google Ads Billing & Monthly Spend Callout Cards */}
                    <div
                      className={`grid grid-cols-1 gap-4 ${spending.monthlyBudgetAdded > 0
                        ? 'sm:grid-cols-3'
                        : 'sm:grid-cols-2'
                        }`}
                    >
                      {/* 1. Amount Added in Google Ads Billing This Month (Shown only when funds/budget added > 0) */}
                      {spending.monthlyBudgetAdded > 0 && (
                        <div className="rounded-2xl border border-indigo-200/80 bg-gradient-to-br from-indigo-50/70 via-white to-white p-4">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11px] font-bold uppercase tracking-wider text-indigo-700">
                              Amount Added (Billing)
                            </span>
                            <span className="rounded-md border border-indigo-200/80 bg-white px-2 py-0.5 font-mono text-[10px] font-semibold text-indigo-700">
                              {spending.primaryCurrency}
                            </span>
                          </div>
                          <div className="mt-2 text-2xl font-extrabold tracking-tight text-slate-900 tabular-nums sm:text-3xl">
                            {formatCurrency(
                              spending.monthlyBudgetAdded,
                              spending.primaryCurrency
                            )}
                          </div>
                          <div className="mt-1.5 text-[11px] font-medium text-slate-500">
                            {spending.monthlyBudgetSource ===
                              'google_account_budget'
                              ? 'Synced from Google Ads Billing Account Budget'
                              : spending.monthlyBudgetSource ===
                                'billing_payments'
                                ? `${spending.billingTransactionsThisMonth.filter((t) => t.transactionType === 'payment' || t.transactionType === 'account_budget_order').length} Google Ads Billing payment(s) this month`
                                : 'Verified Google Ads Billing Monthly Funds'}
                          </div>
                        </div>
                      )}

                      {/* 2. Spent This Month */}
                      <div className="rounded-2xl border border-blue-200/80 bg-gradient-to-br from-blue-50/70 via-white to-white p-4">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-bold uppercase tracking-wider text-blue-700">
                            Total Spent This Month
                          </span>
                          <span className="rounded-full bg-blue-100/80 px-2 py-0.5 text-[10px] font-bold text-blue-800 tabular-nums">
                            {spending.monthlyBudgetAdded > 0
                              ? `${spending.monthlyBudgetUtilizationPercent.toFixed(1)}% used`
                              : 'MTD'}
                          </span>
                        </div>
                        <div className="mt-2 text-2xl font-extrabold tracking-tight text-slate-900 tabular-nums sm:text-3xl">
                          {formatCurrency(
                            spending.currentMonthSpend,
                            spending.primaryCurrency
                          )}
                        </div>
                        <div className="mt-1.5 text-[11px] font-medium text-slate-500">
                          Last Month ({spending.previousMonthLabel}):{' '}
                          <strong className="font-bold text-slate-700 tabular-nums">
                            {formatCurrency(
                              spending.previousMonthSpend,
                              spending.primaryCurrency
                            )}
                          </strong>
                        </div>
                      </div>

                      {/* 3. Remaining Billing Balance This Month */}
                      <div
                        className={`rounded-2xl border p-4 ${spending.monthlyBudgetRemaining < 0 &&
                          spending.monthlyBudgetAdded > 0
                          ? 'border-amber-200/90 bg-gradient-to-br from-amber-50/70 via-white to-white'
                          : 'border-emerald-200/80 bg-gradient-to-br from-emerald-50/70 via-white to-white'
                          }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span
                            className={`text-[11px] font-bold uppercase tracking-wider ${spending.monthlyBudgetRemaining < 0 &&
                              spending.monthlyBudgetAdded > 0
                              ? 'text-amber-800'
                              : 'text-emerald-700'
                              }`}
                          >
                            {spending.monthlyBudgetAdded <= 0
                              ? 'Billing Credits / Pace'
                              : spending.monthlyBudgetRemaining < 0
                                ? 'Spend Beyond Added Funds'
                                : 'Remaining Billing Balance'}
                          </span>
                          <span className="text-[11px] font-semibold text-slate-400 tabular-nums">
                            {Math.max(
                              0,
                              spending.daysInCurrentMonth -
                              spending.daysElapsedInMonth
                            )}
                            d left
                          </span>
                        </div>
                        <div className="mt-2 text-2xl font-extrabold tracking-tight text-slate-900 tabular-nums sm:text-3xl">
                          {spending.monthlyBudgetAdded > 0
                            ? formatCurrency(
                              Math.abs(spending.monthlyBudgetRemaining),
                              spending.primaryCurrency
                            )
                            : spending.billingProfile &&
                              spending.billingProfile.totalAdjustments !== 0
                              ? formatCurrency(
                                Math.abs(
                                  spending.billingProfile.totalAdjustments
                                ),
                                spending.primaryCurrency
                              )
                              : formatCurrency(
                                spending.projectedMonthEndSpend,
                                spending.primaryCurrency
                              )}
                        </div>
                        <div className="mt-1.5 text-[11px] font-medium text-slate-500 tabular-nums">
                          {spending.monthlyBudgetAdded > 0 ? (
                            <>
                              Est. Month-End Pace:{' '}
                              <strong className="font-bold text-slate-700">
                                {formatCurrency(
                                  spending.projectedMonthEndSpend,
                                  spending.primaryCurrency
                                )}
                              </strong>
                            </>
                          ) : (
                            <span>Projected full-month spend at current pace</span>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Itemized Google Ads Billing Payments / Budget Orders Added This Month */}
                    {Array.isArray(spending.billingTransactionsThisMonth) &&
                      spending.billingTransactionsThisMonth.length > 0 && (
                        <div className="mt-4 rounded-xl border border-slate-200/80 bg-slate-50/50 p-3.5">
                          <div className="mb-2 flex items-center justify-between">
                            <span className="text-[11px] font-extrabold uppercase tracking-wider text-slate-600">
                              Google Ads Billing Payments &amp; Orders Added This Month
                            </span>
                            <span className="text-[11px] font-semibold text-slate-500 tabular-nums">
                              {spending.billingTransactionsThisMonth.length}{' '}
                              record(s)
                            </span>
                          </div>
                          <div className="divide-y divide-slate-200/70">
                            {spending.billingTransactionsThisMonth.map((tx) => (
                              <div
                                key={tx.id}
                                className="flex flex-wrap items-center justify-between gap-2 py-2 text-xs"
                              >
                                <div className="flex flex-wrap items-center gap-2.5">
                                  <span className="rounded-md border border-slate-200 bg-white px-2 py-0.5 font-mono text-[11px] font-semibold text-slate-700 tabular-nums">
                                    {tx.transactionDate}
                                  </span>
                                  <span className="font-semibold text-slate-800">
                                    {tx.description}
                                  </span>
                                  <span className="rounded-full bg-slate-200/70 px-2 py-0.5 text-[10px] font-bold uppercase text-slate-600">
                                    {tx.source === 'google_ads_api'
                                      ? 'Google Ads API'
                                      : tx.source === 'billing_csv_import'
                                        ? 'Billing CSV'
                                        : 'Billing Entry'}
                                  </span>
                                </div>
                                <div className="flex items-center gap-2.5">
                                  <span className="font-extrabold text-emerald-700 tabular-nums">
                                    +{formatCurrency(tx.amount, tx.currencyCode)}
                                  </span>
                                  {canManageMonthlyBudget &&
                                    tx.source !== 'google_ads_api' && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          void handleDeleteBillingTx(tx.id)
                                        }
                                        title="Remove entry"
                                        className="rounded-md p-1 text-slate-400 transition hover:bg-rose-50 hover:text-rose-600"
                                      >
                                        <IconClose className="h-3.5 w-3.5" />
                                      </button>
                                    )}
                                </div>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                    {/* Monthly Budget Utilization Progress Bar */}
                    {spending.monthlyBudgetAdded > 0 && (
                      <div className="mt-4 rounded-xl border border-slate-200/70 bg-slate-50/60 px-4 py-3">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                          <span className="font-bold text-slate-700">
                            Monthly Budget Utilization
                          </span>
                          <span className="font-bold text-slate-900 tabular-nums">
                            {formatCurrency(
                              spending.currentMonthSpend,
                              spending.primaryCurrency
                            )}{' '}
                            <span className="font-normal text-slate-500">
                              of
                            </span>{' '}
                            {formatCurrency(
                              spending.monthlyBudgetAdded,
                              spending.primaryCurrency
                            )}{' '}
                            ({spending.monthlyBudgetUtilizationPercent.toFixed(1)}
                            %)
                          </span>
                        </div>
                        <div className="mt-2 h-2.5 w-full overflow-hidden rounded-full bg-slate-200/80">
                          <div
                            className={`h-full rounded-full transition-all duration-500 ${spending.monthlyBudgetUtilizationPercent > 100
                              ? 'bg-gradient-to-r from-amber-500 to-rose-500'
                              : 'bg-gradient-to-r from-emerald-500 via-blue-600 to-indigo-600'
                              }`}
                            style={{
                              width: `${Math.min(
                                100,
                                Math.max(
                                  0,
                                  spending.monthlyBudgetUtilizationPercent
                                )
                              )}%`,
                            }}
                          />
                        </div>
                      </div>
                    )}

                    {/* 4 Supporting Monthly Spend Metrics */}
                    <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
                      <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-3.5">
                        <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                          Today&apos;s Spend
                        </div>
                        <div className="mt-1.5 text-lg font-extrabold text-slate-900 tabular-nums">
                          {formatCurrency(
                            spending.todaySpend,
                            spending.primaryCurrency
                          )}
                        </div>
                        <div className="mt-1 text-[11px] text-slate-500 tabular-nums">
                          Yesterday:{' '}
                          {formatCurrency(
                            spending.yesterdaySpend,
                            spending.primaryCurrency
                          )}
                        </div>
                      </div>

                      <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-3.5">
                        <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                          Avg. Daily Spend
                        </div>
                        <div className="mt-1.5 text-lg font-extrabold text-slate-900 tabular-nums">
                          {formatCurrency(
                            spending.averageDailySpendThisMonth,
                            spending.primaryCurrency
                          )}
                        </div>
                        <div className="mt-1 text-[11px] text-slate-500 tabular-nums">
                          {spending.activeDailyBudget > 0
                            ? `Daily Budget: ${formatCurrency(
                              spending.activeDailyBudget,
                              spending.primaryCurrency
                            )}/day`
                            : `${formatNumber(spending.currentMonthClicks)} clicks MTD`}
                        </div>
                      </div>

                      <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-3.5">
                        <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                          This Month Leads
                        </div>
                        <div className="mt-1.5 text-lg font-extrabold text-slate-900 tabular-nums">
                          {formatNumber(spending.currentMonthLeads)}
                        </div>
                        <div className="mt-1 text-[11px] text-slate-500 tabular-nums">
                          {formatNumber(spending.currentMonthConversions, 2)} ad
                          conversions
                        </div>
                      </div>

                      <div className="rounded-xl border border-emerald-200/80 bg-emerald-50/50 p-3.5">
                        <div className="text-[11px] font-bold uppercase tracking-wider text-emerald-700">
                          Cost Per Lead (MTD)
                        </div>
                        <div className="mt-1.5 text-lg font-extrabold text-slate-900 tabular-nums">
                          {spending.currentMonthLeads > 0
                            ? formatCurrency(
                              spending.currentMonthCostPerLead,
                              spending.primaryCurrency
                            )
                            : '—'}
                        </div>
                        <div className="mt-1 text-[11px] text-emerald-700/80 tabular-nums">
                          {formatNumber(spending.currentMonthImpressions)}{' '}
                          impressions
                        </div>
                      </div>
                    </div>

                  </div>
                </section>
              )}

              {/* ============================================================= */}
              {/* DEDICATED CLIENT CAMPAIGN DETAILS SECTION (WITH ACCOUNT BOX)  */}
              {/* ============================================================= */}
              {spending && (
                <section className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-card">
                  <div className="flex flex-col gap-3 border-b border-slate-100 px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-6">
                    <div className="flex items-center gap-3">
                      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-blue-600 to-indigo-600 text-white shadow-sm">
                        <IconCampaigns className="h-4 w-4" />
                      </div>
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <h2 className="text-sm font-extrabold tracking-tight text-slate-900 sm:text-base">
                            Campaign Performance &amp; Spend Details
                          </h2>
                          {activeClientAccount && (
                            <span className="inline-flex items-center gap-1 rounded-full border border-blue-200 bg-blue-50 px-2.5 py-0.5 font-mono text-[11px] font-bold text-blue-700">
                              {activeClientAccount.accountName} ·{' '}
                              {activeClientAccount.formattedCustomerId}
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 text-xs text-slate-500">
                          {hasMultipleClientAccounts
                            ? 'Select any of your linked Google Ads accounts in the dropdown to inspect its campaigns, spend, clicks, and conversions.'
                            : `Active & spending Google Ads campaigns for ${spending.currentMonthLabel}.`}
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2.5">
                      {hasMultipleClientAccounts && (
                        <div className="flex items-center gap-2">
                          <label
                            htmlFor="client-campaign-account-select"
                            className="whitespace-nowrap text-[11px] font-extrabold uppercase tracking-wider text-slate-500"
                          >
                            Client Account:
                          </label>
                          <div className="relative flex items-center">
                            <IconGoogle className="pointer-events-none absolute left-3 h-3.5 w-3.5" />
                            <select
                              id="client-campaign-account-select"
                              value={selectedAccountId}
                              onChange={(e) =>
                                selectClientAccount(e.target.value)
                              }
                              className="h-9 max-w-[300px] truncate rounded-xl border border-blue-300 bg-blue-50/50 pl-8 pr-8 text-xs font-bold text-slate-900 shadow-sm transition hover:border-blue-400 focus:border-blue-600 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-600/15"
                            >
                              {clientAccounts.map((acct, idx) => (
                                <option key={acct.id} value={String(acct.id)}>
                                  {formatAccountOptionLabel(acct, idx)}
                                </option>
                              ))}
                              <option value="all">
                                All My Accounts ({clientAccounts.length})
                              </option>
                            </select>
                          </div>
                        </div>
                      )}

                      <Link
                        href="/dashboard/campaigns"
                        className="inline-flex h-9 items-center rounded-xl border border-slate-200 bg-slate-50 px-3.5 text-xs font-bold text-blue-700 transition hover:border-blue-200 hover:bg-blue-50"
                      >
                        Full Campaigns View →
                      </Link>
                    </div>
                  </div>

                  {Array.isArray(spending.currentMonthCampaigns) &&
                    spending.currentMonthCampaigns.length > 0 ? (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead>
                          <tr className="border-b border-slate-200/80 bg-slate-50/80 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                            <th className="px-5 py-3">Campaign</th>
                            <th className="px-3 py-3">Channel</th>
                            <th className="px-3 py-3">Status</th>
                            <th className="px-3 py-3 text-right">
                              Daily Budget
                            </th>
                            <th className="px-3 py-3 text-right">
                              Impressions
                            </th>
                            <th className="px-3 py-3 text-right">Clicks</th>
                            <th className="px-3 py-3 text-right">
                              Conversions
                            </th>
                            <th className="px-5 py-3 text-right">
                              This Month Spend
                            </th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {spending.currentMonthCampaigns.map((camp) => {
                            const isActive = camp.campaignStatus === 'ENABLED';
                            const campBudgetPct =
                              camp.monthlyBudget > 0
                                ? Math.min(
                                  100,
                                  Math.max(
                                    0,
                                    (camp.spend / camp.monthlyBudget) * 100
                                  )
                                )
                                : camp.sharePercent;

                            return (
                              <tr
                                key={`${camp.accountId}-${camp.campaignId}`}
                                className="transition-colors hover:bg-slate-50/80"
                              >
                                <td className="px-5 py-3.5">
                                  <div className="font-bold text-slate-900">
                                    {camp.campaignName}
                                  </div>
                                  <div className="mt-1.5 flex items-center gap-2">
                                    <div className="h-1.5 w-28 overflow-hidden rounded-full bg-slate-200/80">
                                      <div
                                        className="h-full rounded-full bg-gradient-to-r from-blue-600 to-indigo-500"
                                        style={{ width: `${campBudgetPct}%` }}
                                      />
                                    </div>
                                    <span className="text-[10px] font-semibold text-slate-500 tabular-nums">
                                      {camp.sharePercent.toFixed(1)}% of month
                                    </span>
                                  </div>
                                </td>

                                <td className="px-3 py-3.5">
                                  <span className="inline-flex rounded-md border border-slate-200 bg-slate-100/80 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-slate-700">
                                    {camp.campaignType.replace(/_/g, ' ')}
                                  </span>
                                </td>

                                <td className="px-3 py-3.5">
                                  <span
                                    className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[10px] font-bold uppercase ${isActive
                                      ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                                      : 'border-slate-200 bg-slate-100 text-slate-600'
                                      }`}
                                  >
                                    <span
                                      className={`h-1.5 w-1.5 rounded-full ${isActive
                                        ? 'bg-emerald-500'
                                        : 'bg-slate-400'
                                        }`}
                                    />
                                    {isActive ? 'Active' : camp.campaignStatus}
                                  </span>
                                </td>

                                <td className="px-3 py-3.5 text-right font-semibold text-slate-700 tabular-nums">
                                  {camp.dailyBudget > 0
                                    ? `${formatCurrency(
                                      camp.dailyBudget,
                                      camp.currencyCode
                                    )}/day`
                                    : '—'}
                                </td>

                                <td className="px-3 py-3.5 text-right font-medium text-slate-700 tabular-nums">
                                  {formatNumber(camp.impressions)}
                                </td>

                                <td className="px-3 py-3.5 text-right font-medium text-slate-700 tabular-nums">
                                  {formatNumber(camp.clicks)}
                                </td>

                                <td className="px-3 py-3.5 text-right font-bold text-emerald-700 tabular-nums">
                                  {formatNumber(camp.conversions, 2)}
                                </td>

                                <td className="px-5 py-3.5 text-right font-extrabold text-slate-900 tabular-nums">
                                  {formatCurrency(
                                    camp.spend,
                                    camp.currencyCode
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <div className="px-6 py-10 text-center">
                      <div className="text-sm font-bold text-slate-700">
                        No campaigns with activity this month for{' '}
                        {activeClientAccount
                          ? activeClientAccount.accountName
                          : 'the selected account'}
                      </div>
                      <p className="mt-1 text-xs text-slate-500">
                        {hasMultipleClientAccounts
                          ? 'Use the Client Account dropdown above to switch to your other Google Ads account.'
                          : 'Campaign metrics appear here automatically once Google Ads serves impressions.'}
                      </p>
                    </div>
                  )}
                </section>
              )}

              {/* ============================================================= */}
              {/* DEALERSHIP / CLINIC VIEW: SECTIONS A, B & C                   */}
              {/* ============================================================= */}
              <section className="space-y-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">

                    <h2 className="text-base font-extrabold tracking-tight text-slate-900">
                      {periodLabel} Ads Performance Summary
                    </h2>
                  </div>
                  <span className="text-xs font-medium text-slate-500">
                    Currency:{' '}
                    <strong className="text-slate-700">
                      {summary.primaryCurrency}
                    </strong>{' '}
                    · Avg CPC{' '}
                    <strong className="text-slate-700">
                      {formatCurrency(
                        summary.averageCpc,
                        summary.primaryCurrency
                      )}
                    </strong>
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
                  <BentoKpiCard
                    label={
                      datePreset === 'this_month'
                        ? 'This Month Spend'
                        : 'Selected Period Spend'
                    }
                    value={formatCurrency(
                      summary.totalSpend,
                      summary.primaryCurrency
                    )}
                    subValue={
                      datePreset !== 'this_month' && spending
                        ? `This Month: ${formatCurrency(
                          spending.currentMonthSpend,
                          spending.primaryCurrency
                        )}`
                        : undefined
                    }
                    tone="blue"
                  />
                  <BentoKpiCard
                    label="Total Impressions"
                    value={formatNumber(summary.totalImpressions)}
                    tone="indigo"
                  />
                  <BentoKpiCard
                    label="Total Clicks"
                    value={formatNumber(summary.totalClicks)}
                    tone="sky"
                  />
                  <BentoKpiCard
                    label="Total Conversions"
                    value={formatNumber(summary.activeCampaignConversions, 2)}
                    tone="emerald"
                  />
                  <BentoKpiCard
                    label="Total Leads"
                    value={formatNumber(summary.totalLeads)}
                    tone="amber"
                  />
                  <BentoKpiCard
                    label="Qualified Leads"
                    value={formatNumber(summary.qualifiedLeads)}
                    tone="emerald"
                  />
                </div>
              </section>

              {/* SECTION B – LEAD STATUS OVERVIEW */}
              <section className="space-y-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2.5">

                      <h2 className="text-base font-extrabold tracking-tight text-slate-900">
                        Lead Status Overview
                      </h2>
                    </div>

                  </div>
                  <Link
                    href="/dashboard/leads"
                    className="inline-flex items-center gap-1.5 rounded-xl border border-blue-200 bg-blue-50/80 px-3.5 py-2 text-xs font-bold text-blue-700 transition hover:bg-blue-100/80"
                  >
                    <IconLeads className="h-3.5 w-3.5" />
                    <span>Manage Lead Remarks →</span>
                  </Link>
                </div>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
                  <LeadClassificationCard
                    category="Patient Classification"
                    title="New Patients (YES)"
                    count={summary.leadStatusOverview.newPatientsYes}
                    totalLeads={summary.totalLeads}
                    tone="blue"
                  />
                  <LeadClassificationCard
                    category="Patient Classification"
                    title="Old Patients (NO)"
                    count={summary.leadStatusOverview.oldPatientsNo}
                    totalLeads={summary.totalLeads}
                    tone="slate"
                  />
                  <LeadClassificationCard
                    category="Appointment Classification"
                    title="Scheduled (YES)"
                    count={summary.leadStatusOverview.scheduledYes}
                    totalLeads={summary.totalLeads}
                    tone="emerald"
                  />
                  <LeadClassificationCard
                    category="Appointment Classification"
                    title="Not Scheduled (NO)"
                    count={summary.leadStatusOverview.notScheduledNo}
                    totalLeads={summary.totalLeads}
                    tone="rose"
                  />
                  <LeadClassificationCard
                    category="Unclassified / Queue"
                    title="Pending / Not Updated"
                    count={summary.leadStatusOverview.pendingNotUpdated}
                    totalLeads={summary.totalLeads}
                    tone="amber"
                  />
                </div>
              </section>

              {/* SECTION C – LEAD QUALIFICATION PERCENTAGE */}
              <section className="space-y-3.5">
                <div className="flex items-center gap-2.5">

                  <h2 className="text-base font-extrabold tracking-tight text-slate-900">
                    Lead Qualification Analytics
                  </h2>
                </div>

                <div className="relative overflow-hidden rounded-2xl border border-slate-200/90 bg-white p-6 shadow-card">
                  <div className="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-emerald-500 via-blue-600 to-indigo-600" />

                  <div className="grid grid-cols-1 items-center gap-6 lg:grid-cols-12">
                    <div className="lg:col-span-5">
                      <div className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-3 py-1 text-[11px] font-bold uppercase tracking-wider text-emerald-700 ring-1 ring-emerald-200/80">
                        <IconSparkles className="h-3.5 w-3.5" />
                        Lead Qualification Percentage
                      </div>

                      <div className="mt-3 flex items-baseline gap-3">
                        <span className="text-4xl font-extrabold tracking-tight text-slate-900 tabular-nums sm:text-5xl">
                          {summary.qualificationPercentage.toFixed(2)}%
                        </span>

                      </div>


                    </div>

                    <div className="space-y-4 lg:col-span-7">



                    </div>
                  </div>
                </div>
              </section>
            </>
          ) : (
            /* =============================================================== */
            /* SUPER ADMIN VIEW: GOOGLE ADS & LEADS EXECUTIVE OVERVIEW         */
            /* =============================================================== */
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <BentoKpiCard
                label="Total Ad Spend"
                value={formatCurrency(
                  summary.totalSpend,
                  summary.primaryCurrency
                )}
                tone="blue"
              />
              <BentoKpiCard
                label="Total Impressions"
                value={formatNumber(summary.totalImpressions)}
                tone="indigo"
              />
              <BentoKpiCard
                label="Total Clicks"
                value={formatNumber(summary.totalClicks)}
                tone="sky"
              />
              <BentoKpiCard
                label="Total Conversions"
                value={formatNumber(summary.totalConversions, 2)}
                tone="emerald"
              />
              <BentoKpiCard
                label="Average CPC"
                value={formatCurrency(
                  summary.averageCpc,
                  summary.primaryCurrency
                )}
                tone="slate"
              />
              <BentoKpiCard
                label="Cost Per Conversion"
                value={formatCurrency(
                  summary.costPerConversion,
                  summary.primaryCurrency
                )}
                tone="rose"
              />

              {/* Featured Wide Lead Intelligence Card */}
              <div className="relative overflow-hidden rounded-2xl border border-amber-200/80 bg-gradient-to-br from-white via-white to-amber-50/60 p-5 shadow-card transition hover:shadow-card-hover sm:col-span-2">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <span className="text-xs font-bold uppercase tracking-wider text-slate-500">
                      Verified Google Leads
                    </span>
                    <div className="mt-3 flex items-baseline gap-3">
                      <span className="text-2xl font-extrabold tracking-tight text-slate-900 tabular-nums">
                        {formatNumber(summary.totalLeads)}
                      </span>
                    </div>
                  </div>

                  <Link
                    href="/dashboard/leads"
                    className="text-xs font-bold text-blue-600 hover:text-blue-700 hover:underline"
                  >
                    Open Leads CRM →
                  </Link>
                </div>
              </div>
            </div>
          )}

          {/* Financial Expenditure Horizon Strip (Dark Obsidian Studio Ledger) */}
          {spending && (
            <div className="relative overflow-hidden rounded-2xl bg-[#0B1120] p-6 text-white shadow-elevated">
              <div className="pointer-events-none absolute -right-16 -top-16 h-56 w-56 rounded-full bg-blue-600/20 blur-3xl" />
              <div className="relative z-10 mb-4 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-bold text-white">
                    Expenditure &amp; Monthly Budget Horizons (Account Timezone Calibrated)
                  </h2>
                  <p className="text-xs text-slate-400">
                    Real-time Google Ads monthly budget allocation vs. spend velocity ({spending.primaryCurrency})
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {isSuperAdmin && canManageMonthlyBudget && (
                    <>
                      <button
                        type="button"
                        onClick={() => openMonthlyBudgetModal('csv')}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/10 px-2.5 py-1 text-[11px] font-bold text-slate-200 transition hover:bg-white/15"
                      >
                        <span>Import Billing CSV</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => openMonthlyBudgetModal('payment')}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-blue-400/30 bg-blue-500/15 px-2.5 py-1 text-[11px] font-bold text-blue-200 transition hover:bg-blue-500/25"
                      >
                        <IconPlus className="h-3 w-3" />
                        <span>Add Billing Payment</span>
                      </button>
                    </>
                  )}
                  <span className="rounded-lg border border-white/10 bg-white/5 px-2.5 py-1 font-mono text-[11px] font-semibold text-blue-300">
                    Currency · {spending.primaryCurrency}
                  </span>
                </div>
              </div>

              <div
                className={`relative z-10 grid grid-cols-2 gap-3 ${spending.monthlyBudgetAdded > 0
                  ? 'sm:grid-cols-3 lg:grid-cols-6'
                  : 'sm:grid-cols-4 lg:grid-cols-4'
                  }`}
              >
                {spending.monthlyBudgetAdded > 0 && (
                  <DarkSpendTile
                    label="Billing Added (Month)"
                    amount={formatCurrency(
                      spending.monthlyBudgetAdded,
                      spending.primaryCurrency
                    )}
                  />
                )}
                <DarkSpendTile
                  label="Current Month Spend"
                  amount={formatCurrency(
                    spending.currentMonthSpend,
                    spending.primaryCurrency
                  )}
                  highlighted
                />
                {spending.monthlyBudgetAdded > 0 && (
                  <DarkSpendTile
                    label={
                      spending.monthlyBudgetRemaining < 0
                        ? 'Over Budget'
                        : 'Remaining Budget'
                    }
                    amount={formatCurrency(
                      Math.abs(spending.monthlyBudgetRemaining),
                      spending.primaryCurrency
                    )}
                  />
                )}
                <DarkSpendTile
                  label="Today"
                  amount={formatCurrency(
                    spending.todaySpend,
                    spending.primaryCurrency
                  )}
                />
                <DarkSpendTile
                  label="Yesterday"
                  amount={formatCurrency(
                    spending.yesterdaySpend,
                    spending.primaryCurrency
                  )}
                />
                <DarkSpendTile
                  label="Previous Month"
                  amount={formatCurrency(
                    spending.previousMonthSpend,
                    spending.primaryCurrency
                  )}
                />
              </div>
            </div>
          )}

          {/* Google Ads Billing Funds Added / Billing Transactions CSV Import Popup */}
          <PopupModal
            open={Boolean(showBudgetModal && spending)}
            onClose={() => setShowBudgetModal(false)}
            title="Google Ads Billing — Funds Added"
            subtitle={
              <>
                Account budget orders sync via Google Ads API automatically. For card/bank payments from{' '}
                <strong>Google Ads → Billing → Transactions</strong>, import the Billing CSV or record a payment.
              </>
            }
            maxWidthClass="max-w-md"
          >
            {spending && (
              <form
                onSubmit={(e) => void handleSaveBillingFunds(e)}
                className="space-y-3.5"
              >
                <div className="grid grid-cols-2 gap-2 rounded-xl bg-slate-100 p-1">
                  <button
                    type="button"
                    onClick={() => {
                      setBillingTab('payment');
                      setBudgetError(null);
                    }}
                    className={`rounded-lg py-1.5 font-bold transition ${billingTab === 'payment'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                      }`}
                  >
                    + Add Billing Payment
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setBillingTab('csv');
                      setBudgetError(null);
                    }}
                    className={`rounded-lg py-1.5 font-bold transition ${billingTab === 'csv'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                      }`}
                  >
                    Import Billing CSV
                  </button>
                </div>

                {billingTab === 'payment' ? (
                  <>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="mb-1 block font-semibold text-slate-700">
                          Payment Date *
                        </label>
                        <input
                          type="date"
                          required
                          value={paymentDate}
                          onChange={(e) => setPaymentDate(e.target.value)}
                          className="w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2.5 font-medium text-slate-900 focus:border-blue-500 focus:bg-white focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block font-semibold text-slate-700">
                          Amount Added ({spending.primaryCurrency}) *
                        </label>
                        <input
                          type="number"
                          step="0.01"
                          min="0.01"
                          required
                          value={budgetInput}
                          onChange={(e) => setBudgetInput(e.target.value)}
                          placeholder="1000.00"
                          className="w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2.5 font-mono text-sm font-bold text-slate-900 focus:border-blue-500 focus:bg-white focus:outline-none"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="mb-1 block font-semibold text-slate-700">
                        Billing Description / Payment Method
                      </label>
                      <input
                        type="text"
                        value={budgetNotes}
                        onChange={(e) => setBudgetNotes(e.target.value)}
                        placeholder="e.g. Manual payment: Visa •••• 4242"
                        className="w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2 text-slate-900 focus:border-blue-500 focus:bg-white focus:outline-none"
                      />
                    </div>
                  </>
                ) : (
                  <div className="space-y-2.5">
                    <label className="block font-semibold text-slate-700">
                      Google Ads Billing Transactions CSV *
                    </label>
                    <input
                      type="file"
                      accept=".csv,text/csv"
                      onChange={handleBillingCsvFileChange}
                      className="w-full rounded-xl border border-dashed border-slate-300 bg-slate-50/70 p-3 text-xs text-slate-700 file:mr-3 file:rounded-lg file:border-0 file:bg-blue-600 file:px-3 file:py-1.5 file:text-xs file:font-bold file:text-white hover:file:bg-blue-500"
                    />
                    <p className="text-[11px] leading-relaxed text-slate-500">
                      In Google Ads, open <strong>Billing → Transactions</strong>, click{' '}
                      <strong>Download → CSV</strong>, and upload it here. Every{' '}
                      <em>Manual payment</em> / <em>Automatic payment</em> / <em>Funds added</em>{' '}
                      row is extracted and totaled automatically.
                    </p>
                    {csvFileName && (
                      <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 font-semibold text-emerald-800">
                        Loaded: {csvFileName}
                      </div>
                    )}
                  </div>
                )}

                {budgetError && (
                  <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 font-medium text-rose-700">
                    {budgetError}
                  </div>
                )}

                <div className="flex items-center justify-end gap-2 border-t border-slate-100 pt-4">
                  <button
                    type="button"
                    onClick={() => setShowBudgetModal(false)}
                    className="rounded-xl border border-slate-200 bg-white px-4 py-2 font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={budgetSaving}
                    className="rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 px-5 py-2 font-bold text-white shadow-glow-blue transition hover:from-blue-500 hover:to-indigo-500 disabled:opacity-50"
                  >
                    {budgetSaving
                      ? 'Importing...'
                      : billingTab === 'csv'
                        ? 'Import Billing Payments'
                        : 'Save Billing Payment'}
                  </button>
                </div>
              </form>
            )}
          </PopupModal>

          {/* 6 Interactive Recharts Studio Visualizations (Super Admin Only) */}
          {isSuperAdmin && (
            <GoogleAdsPerformanceCharts
              series={dailySeries}
              campaignSpending={spending?.campaignSpending || []}
              currencyCode={summary.primaryCurrency}
            />
          )}
        </>
      ) : null}
    </div>
  );
}

function BentoKpiCard({
  label,
  value,
  subValue,
  tone,
}: {
  label: string;
  value: string;
  subValue?: string;
  tone: 'blue' | 'indigo' | 'sky' | 'emerald' | 'slate' | 'rose' | 'amber';
}) {
  const topBars: Record<typeof tone, string> = {
    blue: 'from-blue-600 to-indigo-500',
    indigo: 'from-indigo-500 to-purple-500',
    sky: 'from-sky-500 to-blue-500',
    emerald: 'from-emerald-500 to-teal-500',
    slate: 'from-slate-600 to-slate-800',
    rose: 'from-rose-500 to-pink-500',
    amber: 'from-amber-500 to-orange-500',
  };

  return (
    <div className="group relative overflow-hidden rounded-2xl border border-slate-200/80 bg-white p-4 shadow-card transition hover:-translate-y-0.5 hover:shadow-card-hover">
      <div
        className={`absolute inset-x-0 top-0 h-1 bg-gradient-to-r ${topBars[tone]} opacity-80`}
      />
      <div className="text-[11px] font-bold uppercase leading-tight tracking-wider text-slate-500">
        {label}
      </div>

      <div className="mt-3 text-xl font-extrabold tracking-tight text-slate-900 tabular-nums xl:text-2xl">
        {value}
      </div>
      {subValue && (
        <div className="mt-1 text-[11px] font-semibold text-blue-700 tabular-nums">
          {subValue}
        </div>
      )}
    </div>
  );
}

function LeadClassificationCard({
  category,
  title,
  count,
  totalLeads,
  tone,
}: {
  category: string;
  title: string;
  count: number;
  totalLeads: number;
  tone: 'blue' | 'slate' | 'emerald' | 'rose' | 'amber';
}) {
  const share =
    totalLeads > 0 ? ((count / totalLeads) * 100).toFixed(1) : '0.0';

  const styles: Record<
    typeof tone,
    { border: string; pill: string; bar: string; dot: string }
  > = {
    blue: {
      border: 'border-blue-200/80',
      pill: 'bg-blue-50 text-blue-700',
      bar: 'bg-blue-600',
      dot: 'bg-blue-500',
    },
    slate: {
      border: 'border-slate-200/90',
      pill: 'bg-slate-100 text-slate-700',
      bar: 'bg-slate-600',
      dot: 'bg-slate-500',
    },
    emerald: {
      border: 'border-emerald-200/80',
      pill: 'bg-emerald-50 text-emerald-700',
      bar: 'bg-emerald-500',
      dot: 'bg-emerald-500',
    },
    rose: {
      border: 'border-rose-200/80',
      pill: 'bg-rose-50 text-rose-700',
      bar: 'bg-rose-500',
      dot: 'bg-rose-500',
    },
    amber: {
      border: 'border-amber-200/80',
      pill: 'bg-amber-50 text-amber-800',
      bar: 'bg-amber-500',
      dot: 'bg-amber-500',
    },
  };

  const st = styles[tone];

  return (
    <div
      className={`flex flex-col justify-between rounded-2xl border ${st.border} bg-white p-4 shadow-card transition hover:-translate-y-0.5 hover:shadow-card-hover`}
    >
      <div>
        <div className="flex items-center justify-between gap-1.5">
          <span className="truncate text-[10px] font-bold uppercase tracking-wider text-slate-400">

          </span>
          <span
            className={`shrink-0 rounded-full px-2 py-0.5 font-mono text-[10px] font-bold tabular-nums ${st.pill}`}
          >

          </span>
        </div>

        <div className="mt-2 flex items-center gap-2">
          <span className={`h-2 w-2 shrink-0 rounded-full ${st.dot}`} />
          <h3 className="text-xs font-extrabold text-slate-800">{title}</h3>
        </div>

        <div className="mt-2.5 text-3xl font-extrabold tracking-tight text-slate-900 tabular-nums">
          {formatNumber(count)}
        </div>
      </div>

      <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
        <div
          className={`h-full rounded-full ${st.bar} transition-all duration-500`}
          style={{
            width: `${totalLeads > 0
              ? Math.min(100, Math.max(0, (count / totalLeads) * 100))
              : 0
              }%`,
          }}
        />
      </div>
    </div>
  );
}

function DarkSpendTile({
  label,
  amount,
  highlighted = false,
}: {
  label: string;
  amount: string;
  highlighted?: boolean;
}) {
  return (
    <div
      className={`rounded-xl p-3.5 transition ${highlighted
        ? 'bg-gradient-to-br from-blue-600 to-indigo-600 shadow-glow-blue ring-1 ring-white/20'
        : 'border border-white/[0.08] bg-white/[0.04] hover:bg-white/[0.07]'
        }`}
    >
      <div
        className={`text-[11px] font-semibold ${highlighted ? 'text-blue-100' : 'text-slate-400'
          }`}
      >
        {label}
      </div>
      <div className="mt-1.5 text-lg font-extrabold tracking-tight text-white tabular-nums">
        {amount}
      </div>
    </div>
  );
}
