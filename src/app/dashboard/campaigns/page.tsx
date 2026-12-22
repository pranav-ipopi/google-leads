'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useDashboard } from '@/components/layout/DashboardContext';
import {
  IconAlertTriangle,
  IconArrowUpDown,
  IconBuilding,
  IconCalendar,
  IconCampaigns,
  IconChevronLeft,
  IconChevronRight,
  IconClose,
  IconDownload,
  IconGoogle,
  IconSearch,
} from '@/components/ui/Icons';
import { PopupModal } from '@/components/ui/PopupModal';
import {
  formatCompactNumber,
  formatCurrency,
  formatNumber,
  formatPercent,
} from '@/lib/format';
import type { CampaignPerformanceRow } from '@/types/ads';

const CAMPAIGN_TYPES = [
  'ALL',
  'SEARCH',
  'DISPLAY',
  'VIDEO',
  'PERFORMANCE_MAX',
  'DEMAND_GEN',
  'SHOPPING',
  'LOCAL',
  'MULTI_CHANNEL',
];

type SortColumn =
  | 'spend'
  | 'conversions'
  | 'clicks'
  | 'impressions'
  | 'cpc'
  | 'cost_per_conversion';

interface DetailedCampaignPayload {
  campaign: {
    id: number;
    campaignId: string;
    campaignName: string;
    campaignType: string;
    advertisingChannel: string | null;
    campaignStatus: string;
    biddingStrategy: string | null;
    dailyBudget: number;
    startDate: string | null;
    endDate: string | null;
    currencyCode: string;
    timezone: string;
    accountName: string;
    dealerName: string;
    metrics: {
      impressions: number;
      clicks: number;
      ctr: number;
      averageCpc: number;
      spend: number;
      conversions: number;
      conversionRate: number;
      costPerConversion: number;
      conversionValue: number;
      totalLeads: number;
      googleFormLeads: number;
      websiteLeads: number;
    };
  };
  dailySeries: Array<{
    date: string;
    spend: number;
    clicks: number;
    conversions: number;
  }>;
}

const DARK_TOOLTIP_STYLE: React.CSSProperties = {
  backgroundColor: '#0f172a',
  border: '1px solid rgba(148, 163, 184, 0.2)',
  borderRadius: '12px',
  padding: '10px 14px',
  boxShadow: '0 16px 36px -8px rgba(15, 23, 42, 0.45)',
  color: '#f8fafc',
  fontSize: '12px',
};

export default function CampaignsPage() {
  const {
    user,
    clientAccounts,
    selectedDealerId,
    selectedAccountId,
    setSelectedAccountId,
    selectClientAccount,
    formatAccountOptionLabel,
    buildFilterQueryString,
    refreshVersion,
  } = useDashboard();
  const isSuperAdmin = user.role === 'super_admin';

  const scopedAccounts = useMemo(() => {
    if (!isSuperAdmin) return clientAccounts;
    if (selectedDealerId === 'all') return clientAccounts;
    return clientAccounts.filter(
      (a) => String(a.dealerId) === selectedDealerId
    );
  }, [isSuperAdmin, clientAccounts, selectedDealerId]);

  const showAccountDropdown = isSuperAdmin
    ? selectedDealerId !== 'all' && scopedAccounts.length > 1
    : scopedAccounts.length > 1;

  function handleSwitchCampaignAccount(nextAccountId: string) {
    if (isSuperAdmin) {
      setSelectedAccountId(nextAccountId);
    } else {
      selectClientAccount(nextAccountId);
    }
    setPage(1);
  }

  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState('ALL');
  const [sortBy, setSortBy] = useState<SortColumn>('spend');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('desc');
  const [page, setPage] = useState(1);
  const pageSize = 20;

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const hasLoadedOnceRef = useRef(false);
  const [campaigns, setCampaigns] = useState<CampaignPerformanceRow[]>([]);
  const [totalPages, setTotalPages] = useState(1);
  const [totalCount, setTotalCount] = useState(0);

  const [selectedDetail, setSelectedDetail] =
    useState<DetailedCampaignPayload | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(search);
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [search]);

  const baseFilterQs = buildFilterQueryString();
  const prevFilterQsRef = useRef(baseFilterQs);

  useEffect(() => {
    if (prevFilterQsRef.current !== baseFilterQs) {
      prevFilterQsRef.current = baseFilterQs;
      if (page !== 1) {
        setPage(1);
        return;
      }
    }

    let active = true;
    async function loadCampaigns() {
      if (!hasLoadedOnceRef.current) {
        setLoading(true);
      }
      setError(null);
      try {
        const qs = buildFilterQueryString({
          search: debouncedSearch || undefined,
          status: 'ENABLED',
          type: typeFilter,
          sortBy,
          sortOrder,
          page,
          pageSize,
        });
        const res = await fetch(`/api/google-ads/campaigns?${qs}`, {
          cache: 'no-store',
        });
        const json = await res.json();
        if (!active) return;

        if (!res.ok || !json.success) {
          throw new Error(json?.error?.message || 'Failed to load campaigns.');
        }

        setCampaigns(json.campaigns || []);
        setTotalPages(json.pagination?.totalPages || 1);
        setTotalCount(json.pagination?.total || 0);
        hasLoadedOnceRef.current = true;
      } catch (err) {
        if (active) {
          setError(
            err instanceof Error ? err.message : 'Error loading campaigns.'
          );
        }
      } finally {
        if (active) setLoading(false);
      }
    }

    void loadCampaigns();
    return () => {
      active = false;
    };
  }, [
    baseFilterQs,
    buildFilterQueryString,
    debouncedSearch,
    typeFilter,
    sortBy,
    sortOrder,
    page,
    refreshVersion,
  ]);

  function toggleSort(col: SortColumn) {
    if (sortBy === col) {
      setSortOrder((prev) => (prev === 'desc' ? 'asc' : 'desc'));
    } else {
      setSortBy(col);
      setSortOrder('desc');
    }
    setPage(1);
  }

  function handleExportCsv() {
    const qs = buildFilterQueryString({
      search: debouncedSearch || undefined,
      status: 'ENABLED',
      type: typeFilter,
      sortBy,
      sortOrder,
      format: 'csv',
    });
    window.location.href = `/api/google-ads/campaigns?${qs}`;
  }

  async function openCampaignDetail(campaignDbId: number) {
    setDetailLoading(true);
    try {
      const qs = buildFilterQueryString();
      const res = await fetch(
        `/api/google-ads/campaigns/${campaignDbId}?${qs}`,
        { cache: 'no-store' }
      );
      const json = await res.json();
      if (res.ok && json.success) {
        setSelectedDetail({
          campaign: json.campaign,
          dailySeries: json.dailySeries || [],
        });
      }
    } finally {
      setDetailLoading(false);
    }
  }

  const pageStats = useMemo(() => {
    const currency = campaigns[0]?.currencyCode || 'USD';
    let enabledCount = 0;
    let totalSpend = 0;
    let totalClicks = 0;
    let totalConversions = 0;
    let maxSpend = 0;

    for (const c of campaigns) {
      if (c.campaignStatus.toUpperCase() === 'ENABLED') enabledCount += 1;
      totalSpend += c.spend;
      totalClicks += c.clicks;
      totalConversions += c.conversions;
      if (c.spend > maxSpend) maxSpend = c.spend;
    }

    return {
      currency,
      enabledCount,
      totalSpend,
      totalClicks,
      totalConversions,
      maxSpend,
    };
  }, [campaigns]);

  return (
    <div className="space-y-6 animate-fade-in">
      {/* Executive Page Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-start gap-3.5">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-blue-600 to-indigo-600 text-white shadow-glow-blue">
            <IconCampaigns className="h-5 w-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-xl font-extrabold tracking-tight text-slate-900 sm:text-2xl">
                Campaign Performance Explorer
              </h1>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-indigo-200/80 bg-indigo-50/80 px-2.5 py-0.5 text-[11px] font-semibold text-indigo-700">
                <span className="h-1.5 w-1.5 rounded-full bg-indigo-500" />
                Read-Only GAQL
              </span>
            </div>
            <p className="mt-1 text-xs text-slate-500 sm:text-sm">
              Granular search, Performance Max &amp; call-extension delivery metrics across{' '}
              <span className="font-semibold text-slate-700 tabular-nums">
                {totalCount}
              </span>{' '}
              active running campaigns. Click any row to inspect daily trends.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {showAccountDropdown && (
            <div className="flex items-center gap-2">
              <label
                htmlFor="campaigns-page-account-select"
                className="whitespace-nowrap text-[11px] font-extrabold uppercase tracking-wider text-slate-500"
              >
                Account:
              </label>
              <div className="relative flex items-center">
                <IconGoogle className="pointer-events-none absolute left-3 h-3.5 w-3.5" />
                <select
                  id="campaigns-page-account-select"
                  value={selectedAccountId}
                  onChange={(e) =>
                    handleSwitchCampaignAccount(e.target.value)
                  }
                  className="h-10 max-w-[310px] truncate rounded-xl border border-blue-300 bg-white pl-8 pr-8 text-xs font-bold text-slate-900 shadow-sm transition hover:border-blue-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/15"
                >
                  {scopedAccounts.map((acct, idx) => (
                    <option key={acct.id} value={String(acct.id)}>
                      {formatAccountOptionLabel(acct, idx)}
                    </option>
                  ))}
                  <option value="all">
                    All Accounts ({scopedAccounts.length})
                  </option>
                </select>
              </div>
            </div>
          )}

          <button
            type="button"
            onClick={handleExportCsv}
            className="inline-flex items-center gap-2 rounded-xl border border-slate-200/90 bg-white px-4 py-2.5 text-xs font-semibold text-slate-800 shadow-sm transition hover:border-slate-300 hover:bg-slate-50 active:scale-[0.99]"
          >
            <IconDownload className="h-4 w-4 text-slate-500" />
            Export CSV
          </button>
        </div>
      </div>

      {/* Micro Summary Strip */}
      <div className="grid grid-cols-2 gap-3.5 lg:grid-cols-4">
        <div className="rounded-2xl border border-slate-200/80 bg-white px-4 py-3.5 shadow-card">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Running Campaigns
          </div>
          <div className="mt-1 flex items-baseline justify-between gap-2">
            <span className="text-xl font-extrabold text-slate-900 tabular-nums">
              {formatNumber(totalCount)}
            </span>
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
              Active &amp; Live
            </span>
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200/80 bg-white px-4 py-3.5 shadow-card">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Page Ad Spend
          </div>
          <div className="mt-1 flex items-baseline justify-between gap-2">
            <span className="text-xl font-extrabold text-slate-900 tabular-nums">
              {formatCurrency(pageStats.totalSpend, pageStats.currency)}
            </span>
            <span className="text-[11px] font-medium text-slate-400">
              Current view
            </span>
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200/80 bg-white px-4 py-3.5 shadow-card">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Page Clicks
          </div>
          <div className="mt-1 flex items-baseline justify-between gap-2">
            <span className="text-xl font-extrabold text-slate-900 tabular-nums">
              {formatNumber(pageStats.totalClicks)}
            </span>
            <span className="text-[11px] font-medium text-slate-400">
              Verified traffic
            </span>
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200/80 bg-white px-4 py-3.5 shadow-card">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Page Conversions
          </div>
          <div className="mt-1 flex items-baseline justify-between gap-2">
            <span className="text-xl font-extrabold text-emerald-600 tabular-nums">
              {formatNumber(pageStats.totalConversions, 2)}
            </span>
            <span className="text-[11px] font-medium text-slate-400">
              Google Ads reported
            </span>
          </div>
        </div>
      </div>

      {/* Filters & Sorting Command Toolbar */}
      <div className="flex flex-col gap-3.5 rounded-2xl border border-slate-200/80 bg-white p-4 shadow-card lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-1 flex-wrap items-center gap-3">
          {/* Multi-Account Client Dropdown inside Campaigns Toolbar */}
          {showAccountDropdown && (
            <div className="relative flex items-center">
              <IconBuilding className="pointer-events-none absolute left-3 h-3.5 w-3.5 text-blue-600" />
              <select
                value={selectedAccountId}
                onChange={(e) => handleSwitchCampaignAccount(e.target.value)}
                aria-label="Filter campaigns by Google Ads account"
                className="rounded-xl border border-blue-200 bg-blue-50/60 py-1.5 pl-8 pr-7 text-xs font-bold text-slate-900 transition focus:border-blue-600 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-600/15"
              >
                {scopedAccounts.map((acct, idx) => (
                  <option key={acct.id} value={String(acct.id)}>
                    {formatAccountOptionLabel(acct, idx)}
                  </option>
                ))}
                <option value="all">
                  All Accounts ({scopedAccounts.length})
                </option>
              </select>
            </div>
          )}

          {/* Search Input */}
          <div className="relative w-full sm:max-w-xs">
            <IconSearch className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search campaign name or ID..."
              className="w-full rounded-xl border border-slate-200 bg-slate-50/70 py-2 pl-9 pr-8 text-xs font-medium text-slate-900 placeholder:text-slate-400 transition focus:border-blue-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/15"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-md p-0.5 text-slate-400 hover:bg-slate-200/70 hover:text-slate-600"
                aria-label="Clear search"
              >
                <IconClose className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {/* Running Campaigns Indicator Pill */}
          <div className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-200/80 bg-emerald-50/80 px-3 py-1.5 text-[11px] font-semibold text-emerald-800">
            <span className="h-2 w-2 rounded-full bg-emerald-500" />
            Running Campaigns Only
          </div>

          {/* Channel Type Dropdown */}
          <div className="flex items-center gap-1.5">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              Channel
            </span>
            <select
              value={typeFilter}
              onChange={(e) => {
                setTypeFilter(e.target.value);
                setPage(1);
              }}
              className="rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-1.5 text-xs font-semibold text-slate-700 transition focus:border-blue-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/15"
            >
              {CAMPAIGN_TYPES.map((tp) => (
                <option key={tp} value={tp}>
                  {tp === 'ALL' ? 'All Channels' : tp.replace(/_/g, ' ')}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Quick Sort Pills */}
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="mr-1 inline-flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            <IconArrowUpDown className="h-3.5 w-3.5" />
            Sort
          </span>
          {(
            [
              { key: 'spend', label: 'Spend' },
              { key: 'conversions', label: 'Conversions' },
              { key: 'clicks', label: 'Clicks' },
              { key: 'cost_per_conversion', label: 'Cost / Conv.' },
            ] as const
          ).map((item) => {
            const active = sortBy === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => toggleSort(item.key)}
                className={`inline-flex items-center gap-1 rounded-xl px-3 py-1.5 text-xs font-semibold transition ${
                  active
                    ? 'bg-slate-900 text-white shadow-sm'
                    : 'border border-slate-200 bg-slate-50/80 text-slate-600 hover:border-slate-300 hover:bg-white hover:text-slate-900'
                }`}
              >
                {item.label}
                {active && (
                  <span className="text-[10px] text-blue-300">
                    {sortOrder === 'desc' ? '↓' : '↑'}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {error && (
        <div className="flex items-center gap-2.5 rounded-2xl border border-rose-200 bg-rose-50/90 px-4 py-3 text-xs font-medium text-rose-800">
          <IconAlertTriangle className="h-4 w-4 shrink-0 text-rose-600" />
          <span>{error}</span>
        </div>
      )}

      {/* Campaign Performance Data Table */}
      <div className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-card">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200/80 bg-slate-50/80 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                <th className="px-5 py-3.5">Campaign</th>
                <th className="px-3 py-3.5">Channel</th>
                <th className="px-3 py-3.5">Status</th>
                <SortableHeader
                  label="Impressions"
                  column="impressions"
                  activeColumn={sortBy}
                  sortOrder={sortOrder}
                  onSort={toggleSort}
                />
                <SortableHeader
                  label="Clicks"
                  column="clicks"
                  activeColumn={sortBy}
                  sortOrder={sortOrder}
                  onSort={toggleSort}
                />
                <th className="px-3 py-3.5 text-right">CTR</th>
                <SortableHeader
                  label="Avg. CPC"
                  column="cpc"
                  activeColumn={sortBy}
                  sortOrder={sortOrder}
                  onSort={toggleSort}
                />
                <SortableHeader
                  label="Spend"
                  column="spend"
                  activeColumn={sortBy}
                  sortOrder={sortOrder}
                  onSort={toggleSort}
                />
                <SortableHeader
                  label="Conversions"
                  column="conversions"
                  activeColumn={sortBy}
                  sortOrder={sortOrder}
                  onSort={toggleSort}
                />
                <SortableHeader
                  label="Cost / Conv."
                  column="cost_per_conversion"
                  activeColumn={sortBy}
                  sortOrder={sortOrder}
                  onSort={toggleSort}
                  className="pr-5"
                />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                Array.from({ length: 6 }).map((_, idx) => (
                  <tr key={idx} className="animate-pulse">
                    <td className="px-5 py-4">
                      <div className="h-3.5 w-48 rounded bg-slate-200/80" />
                      <div className="mt-2 h-2.5 w-32 rounded bg-slate-100" />
                    </td>
                    <td className="px-3 py-4">
                      <div className="h-5 w-16 rounded-md bg-slate-100" />
                    </td>
                    <td className="px-3 py-4">
                      <div className="h-5 w-16 rounded-full bg-slate-100" />
                    </td>
                    <td className="px-3 py-4 text-right">
                      <div className="ml-auto h-3.5 w-14 rounded bg-slate-100" />
                    </td>
                    <td className="px-3 py-4 text-right">
                      <div className="ml-auto h-3.5 w-12 rounded bg-slate-100" />
                    </td>
                    <td className="px-3 py-4 text-right">
                      <div className="ml-auto h-3.5 w-10 rounded bg-slate-100" />
                    </td>
                    <td className="px-3 py-4 text-right">
                      <div className="ml-auto h-3.5 w-14 rounded bg-slate-100" />
                    </td>
                    <td className="px-3 py-4 text-right">
                      <div className="ml-auto h-3.5 w-16 rounded bg-slate-200/80" />
                    </td>
                    <td className="px-3 py-4 text-right">
                      <div className="ml-auto h-3.5 w-12 rounded bg-slate-100" />
                    </td>
                    <td className="px-3 py-4 pr-5 text-right">
                      <div className="ml-auto h-3.5 w-14 rounded bg-slate-100" />
                    </td>
                  </tr>
                ))
              ) : campaigns.length === 0 ? (
                <tr>
                  <td colSpan={10} className="px-5 py-16 text-center">
                    <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-2xl bg-slate-100 text-slate-400">
                      <IconCampaigns className="h-5 w-5" />
                    </div>
                    <div className="mt-3 text-sm font-semibold text-slate-700">
                      No matching campaigns found
                    </div>
                    <p className="mt-1 text-xs text-slate-400">
                      Adjust your search, status filter, or date range in the top command bar.
                    </p>
                  </td>
                </tr>
              ) : (
                campaigns.map((c) => {
                  const spendRatio =
                    pageStats.maxSpend > 0
                      ? Math.min(100, Math.round((c.spend / pageStats.maxSpend) * 100))
                      : 0;

                  return (
                    <tr
                      key={c.id}
                      onClick={() => void openCampaignDetail(c.id)}
                      className="group cursor-pointer transition-colors hover:bg-blue-50/40"
                    >
                      <td className="px-5 py-3.5">
                        <div className="flex items-center gap-2">
                          <span className="font-semibold text-slate-900 transition-colors group-hover:text-blue-600">
                            {c.campaignName}
                          </span>
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
                          <span className="inline-flex items-center gap-1 font-medium text-slate-600">
                            <IconBuilding className="h-3 w-3 text-slate-400" />
                            {c.dealerName}
                          </span>
                          <span className="text-slate-300">•</span>
                          <span>{c.accountName}</span>
                          <span className="text-slate-300">•</span>
                          <span className="font-mono text-[10px] text-slate-400">
                            #{c.campaignId}
                          </span>
                        </div>
                      </td>

                      <td className="px-3 py-3.5">
                        <ChannelBadge type={c.campaignType} />
                      </td>

                      <td className="px-3 py-3.5">
                        <StatusBadge status={c.campaignStatus} />
                      </td>

                      <td className="px-3 py-3.5 text-right font-medium text-slate-700 tabular-nums">
                        {formatNumber(c.impressions)}
                      </td>

                      <td className="px-3 py-3.5 text-right font-medium text-slate-700 tabular-nums">
                        {formatNumber(c.clicks)}
                      </td>

                      <td className="px-3 py-3.5 text-right text-slate-600 tabular-nums">
                        {formatPercent(c.ctr)}
                      </td>

                      <td className="px-3 py-3.5 text-right text-slate-700 tabular-nums">
                        {formatCurrency(c.cpc, c.currencyCode)}
                      </td>

                      <td className="px-3 py-3.5 text-right">
                        <div className="font-bold text-slate-900 tabular-nums">
                          {formatCurrency(c.spend, c.currencyCode)}
                        </div>
                        <div className="ml-auto mt-1 h-1 w-20 overflow-hidden rounded-full bg-slate-100">
                          <div
                            className="h-full rounded-full bg-gradient-to-r from-blue-500 to-indigo-500"
                            style={{ width: `${spendRatio}%` }}
                          />
                        </div>
                      </td>

                      <td className="px-3 py-3.5 text-right">
                        <span className="inline-flex items-center rounded-lg bg-emerald-50 px-2 py-0.5 font-bold text-emerald-700 tabular-nums">
                          {formatNumber(c.conversions, 2)}
                        </span>
                        {c.leadsCount > 0 && (
                          <div className="mt-0.5 text-[10px] font-semibold text-blue-600 tabular-nums">
                            {c.leadsCount} CRM {c.leadsCount === 1 ? 'lead' : 'leads'}
                          </div>
                        )}
                      </td>

                      <td className="px-3 py-3.5 pr-5 text-right">
                        <div className="inline-flex items-center justify-end gap-2">
                          <span className="font-semibold text-slate-700 tabular-nums">
                            {formatCurrency(c.costPerConversion, c.currencyCode)}
                          </span>
                          <IconChevronRight className="h-3.5 w-3.5 text-slate-300 transition-transform group-hover:translate-x-0.5 group-hover:text-blue-500" />
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Footer */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 bg-slate-50/70 px-5 py-3.5 text-xs text-slate-600">
          <div>
            Showing page{' '}
            <strong className="font-semibold text-slate-900 tabular-nums">
              {page}
            </strong>{' '}
            of{' '}
            <strong className="font-semibold text-slate-900 tabular-nums">
              {totalPages}
            </strong>{' '}
            <span className="text-slate-400">•</span>{' '}
            <span className="tabular-nums">{formatNumber(totalCount)}</span> total campaigns
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-3 py-1.5 font-semibold text-slate-700 shadow-sm transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <IconChevronLeft className="h-3.5 w-3.5" />
              Previous
            </button>
            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-3 py-1.5 font-semibold text-slate-700 shadow-sm transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
            >
              Next
              <IconChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Centered Campaign Details Popup (Portal to document.body, no blur, no side drawer) */}
      <PopupModal
        open={Boolean(detailLoading || selectedDetail)}
        onClose={() => {
          if (!detailLoading) setSelectedDetail(null);
        }}
        disableClose={detailLoading}
        maxWidthClass="max-w-2xl"
        headerBadges={
          selectedDetail ? (
            <>
              <ChannelBadge type={selectedDetail.campaign.campaignType} />
              <StatusBadge status={selectedDetail.campaign.campaignStatus} />
              <span className="font-mono text-[11px] font-semibold text-slate-400">
                ID #{selectedDetail.campaign.campaignId}
              </span>
            </>
          ) : undefined
        }
        title={
          selectedDetail
            ? selectedDetail.campaign.campaignName
            : 'Loading Campaign Details...'
        }
        subtitle={
          selectedDetail ? (
            <span className="inline-flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
              <IconBuilding className="h-3.5 w-3.5 text-blue-600" />
              <strong className="font-semibold text-slate-700">
                {selectedDetail.campaign.dealerName}
              </strong>
              <span>•</span>
              <span>{selectedDetail.campaign.accountName}</span>
              <span>•</span>
              <span>{selectedDetail.campaign.timezone}</span>
            </span>
          ) : (
            'Retrieving Google Ads campaign configuration and daily spend series.'
          )
        }
        footer={
          <>
            <span className="text-[11px] font-medium text-slate-400">
              Read-only Google Ads API v26 synchronization
            </span>
            <button
              type="button"
              disabled={detailLoading}
              onClick={() => setSelectedDetail(null)}
              className="ml-auto rounded-xl border border-slate-200 bg-white px-4 py-2 font-semibold text-slate-700 shadow-sm transition hover:bg-slate-100 disabled:opacity-50"
            >
              Close
            </button>
          </>
        }
      >
        {detailLoading || !selectedDetail ? (
          <div className="flex flex-col items-center justify-center py-14 text-center">
            <div className="h-9 w-9 animate-spin rounded-full border-2 border-slate-200 border-t-blue-600" />
            <p className="mt-3 text-sm font-semibold text-slate-700">
              Loading campaign telemetry...
            </p>
            <p className="mt-1 text-xs text-slate-400">
              Retrieving GAQL configuration metadata and daily expenditure series.
            </p>
          </div>
        ) : (
          <div className="space-y-5">
            {/* Metadata Grid */}
            <div className="grid grid-cols-2 gap-3 rounded-2xl border border-slate-200/80 bg-slate-50/80 p-4 text-xs sm:grid-cols-4">
              <div>
                <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                  Channel
                </div>
                <div className="mt-1 font-bold text-slate-900">
                  {(
                    selectedDetail.campaign.advertisingChannel ||
                    selectedDetail.campaign.campaignType
                  ).replace(/_/g, ' ')}
                </div>
              </div>
              <div>
                <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                  Daily Budget
                </div>
                <div className="mt-1 font-bold text-slate-900 tabular-nums">
                  {formatCurrency(
                    selectedDetail.campaign.dailyBudget,
                    selectedDetail.campaign.currencyCode
                  )}
                </div>
              </div>
              <div>
                <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                  Bidding Strategy
                </div>
                <div className="mt-1 truncate font-bold text-slate-900">
                  {(
                    selectedDetail.campaign.biddingStrategy || 'Standard'
                  ).replace(/_/g, ' ')}
                </div>
              </div>
              <div>
                <div className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                  <IconCalendar className="h-3 w-3" />
                  Schedule
                </div>
                <div className="mt-1 font-bold text-slate-900 tabular-nums">
                  {selectedDetail.campaign.startDate || '—'} →{' '}
                  {selectedDetail.campaign.endDate || 'Active'}
                </div>
              </div>
            </div>

            {/* Primary KPI Grid */}
            <div className="grid grid-cols-2 gap-3.5 sm:grid-cols-4">
              <div className="rounded-2xl border border-slate-200/80 bg-white p-3.5 shadow-sm">
                <div className="text-[11px] font-semibold text-slate-500">
                  Total Spend
                </div>
                <div className="mt-1 text-lg font-extrabold text-slate-900 tabular-nums">
                  {formatCurrency(
                    selectedDetail.campaign.metrics.spend,
                    selectedDetail.campaign.currencyCode
                  )}
                </div>
              </div>

              <div className="rounded-2xl border border-slate-200/80 bg-white p-3.5 shadow-sm">
                <div className="text-[11px] font-semibold text-slate-500">
                  Conversion Rate
                </div>
                <div className="mt-1 text-lg font-extrabold text-slate-900 tabular-nums">
                  {formatPercent(
                    selectedDetail.campaign.metrics.conversionRate
                  )}
                </div>
              </div>

              <div className="rounded-2xl border border-slate-200/80 bg-white p-3.5 shadow-sm">
                <div className="text-[11px] font-semibold text-slate-500">
                  Conversion Value
                </div>
                <div className="mt-1 text-lg font-extrabold text-emerald-600 tabular-nums">
                  {formatCurrency(
                    selectedDetail.campaign.metrics.conversionValue,
                    selectedDetail.campaign.currencyCode
                  )}
                </div>
              </div>

              <div className="rounded-2xl border border-blue-200/80 bg-blue-50/50 p-3.5 shadow-sm">
                <div className="text-[11px] font-semibold text-blue-700">
                  Verified CRM Leads
                </div>
                <div className="mt-1 text-lg font-extrabold text-blue-950 tabular-nums">
                  {selectedDetail.campaign.metrics.totalLeads}
                </div>
                <div className="mt-0.5 text-[10px] font-medium text-blue-700/80">
                  {selectedDetail.campaign.metrics.googleFormLeads} Google •{' '}
                  {selectedDetail.campaign.metrics.websiteLeads} Web
                </div>
              </div>
            </div>

            {/* Funnel Metrics Ledger */}
            <div className="grid grid-cols-3 gap-2 rounded-2xl border border-slate-200/80 bg-white p-4 text-center sm:grid-cols-6">
              <div>
                <div className="text-[10px] font-semibold uppercase text-slate-400">
                  Impr.
                </div>
                <div className="mt-1 text-xs font-bold text-slate-800 tabular-nums">
                  {formatCompactNumber(
                    selectedDetail.campaign.metrics.impressions
                  )}
                </div>
              </div>
              <div>
                <div className="text-[10px] font-semibold uppercase text-slate-400">
                  Clicks
                </div>
                <div className="mt-1 text-xs font-bold text-slate-800 tabular-nums">
                  {formatNumber(selectedDetail.campaign.metrics.clicks)}
                </div>
              </div>
              <div>
                <div className="text-[10px] font-semibold uppercase text-slate-400">
                  CTR
                </div>
                <div className="mt-1 text-xs font-bold text-slate-800 tabular-nums">
                  {formatPercent(selectedDetail.campaign.metrics.ctr)}
                </div>
              </div>
              <div>
                <div className="text-[10px] font-semibold uppercase text-slate-400">
                  Avg. CPC
                </div>
                <div className="mt-1 text-xs font-bold text-slate-800 tabular-nums">
                  {formatCurrency(
                    selectedDetail.campaign.metrics.averageCpc,
                    selectedDetail.campaign.currencyCode
                  )}
                </div>
              </div>
              <div>
                <div className="text-[10px] font-semibold uppercase text-slate-400">
                  Conv.
                </div>
                <div className="mt-1 text-xs font-bold text-emerald-700 tabular-nums">
                  {formatNumber(
                    selectedDetail.campaign.metrics.conversions,
                    2
                  )}
                </div>
              </div>
              <div>
                <div className="text-[10px] font-semibold uppercase text-slate-400">
                  Cost/Conv
                </div>
                <div className="mt-1 text-xs font-bold text-slate-800 tabular-nums">
                  {formatCurrency(
                    selectedDetail.campaign.metrics.costPerConversion,
                    selectedDetail.campaign.currencyCode
                  )}
                </div>
              </div>
            </div>

            {/* Daily Spend Studio Area Chart (Super Admin Only) */}
            {isSuperAdmin && (
              <div className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-sm">
                <div className="mb-3 flex items-center justify-between">
                  <div>
                    <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                      Daily Expenditure Trajectory
                    </h3>
                    <p className="text-[11px] text-slate-400">
                      Selected reporting window ({selectedDetail.dailySeries.length} active days)
                    </p>
                  </div>
                  <span className="rounded-lg bg-blue-50 px-2.5 py-1 text-[11px] font-bold text-blue-700 tabular-nums">
                    {selectedDetail.campaign.currencyCode}
                  </span>
                </div>

                <div className="h-56 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart
                      data={selectedDetail.dailySeries}
                      margin={{ top: 8, right: 8, left: 0, bottom: 0 }}
                    >
                      <defs>
                        <linearGradient
                          id="campaignPopupSpend"
                          x1="0"
                          y1="0"
                          x2="0"
                          y2="1"
                        >
                          <stop
                            offset="5%"
                            stopColor="#2563eb"
                            stopOpacity={0.32}
                          />
                          <stop
                            offset="95%"
                            stopColor="#2563eb"
                            stopOpacity={0.0}
                          />
                        </linearGradient>
                      </defs>
                      <CartesianGrid
                        vertical={false}
                        strokeDasharray="3 3"
                        stroke="#e2e8f0"
                      />
                      <XAxis
                        dataKey="date"
                        axisLine={false}
                        tickLine={false}
                        tick={{ fontSize: 11, fill: '#64748b' }}
                      />
                      <YAxis
                        axisLine={false}
                        tickLine={false}
                        width={56}
                        tick={{ fontSize: 11, fill: '#64748b' }}
                        tickFormatter={(v) =>
                          formatCompactNumber(Number(v ?? 0))
                        }
                      />
                      <Tooltip
                        contentStyle={DARK_TOOLTIP_STYLE}
                        labelStyle={{
                          color: '#94a3b8',
                          fontWeight: 600,
                          marginBottom: 4,
                        }}
                        itemStyle={{ color: '#f8fafc', fontWeight: 700 }}
                        formatter={(val) =>
                          formatCurrency(
                            Number(val ?? 0),
                            selectedDetail.campaign.currencyCode
                          )
                        }
                      />
                      <Area
                        type="monotone"
                        dataKey="spend"
                        name="Daily Spend"
                        stroke="#2563eb"
                        strokeWidth={2.4}
                        fill="url(#campaignPopupSpend)"
                        activeDot={{
                          r: 5,
                          fill: '#2563eb',
                          stroke: '#ffffff',
                          strokeWidth: 2,
                        }}
                      />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              </div>
            )}
          </div>
        )}
      </PopupModal>
    </div>
  );
}

function SortableHeader({
  label,
  column,
  activeColumn,
  sortOrder,
  onSort,
  className = '',
}: {
  label: string;
  column: SortColumn;
  activeColumn: SortColumn;
  sortOrder: 'asc' | 'desc';
  onSort: (col: SortColumn) => void;
  className?: string;
}) {
  const active = activeColumn === column;
  return (
    <th
      onClick={() => onSort(column)}
      className={`cursor-pointer select-none px-3 py-3.5 text-right transition-colors hover:text-slate-900 ${
        active ? 'text-blue-600' : ''
      } ${className}`}
    >
      <span className="inline-flex items-center justify-end gap-1">
        {label}
        {active && (
          <span className="text-[10px] font-bold text-blue-600">
            {sortOrder === 'desc' ? '↓' : '↑'}
          </span>
        )}
      </span>
    </th>
  );
}

function ChannelBadge({
  type,
  dark = false,
}: {
  type: string;
  dark?: boolean;
}) {
  const upper = type.toUpperCase();
  if (dark) {
    return (
      <span className="inline-flex rounded-md border border-white/15 bg-white/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-blue-200">
        {upper.replace(/_/g, ' ')}
      </span>
    );
  }

  const tone =
    upper === 'SEARCH'
      ? 'border-blue-200/70 bg-blue-50/80 text-blue-700'
      : upper === 'PERFORMANCE_MAX'
        ? 'border-violet-200/70 bg-violet-50/80 text-violet-700'
        : upper === 'DISPLAY'
          ? 'border-indigo-200/70 bg-indigo-50/80 text-indigo-700'
          : upper === 'VIDEO'
            ? 'border-rose-200/70 bg-rose-50/80 text-rose-700'
            : 'border-slate-200 bg-slate-100/80 text-slate-700';

  return (
    <span
      className={`inline-flex rounded-lg border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${tone}`}
    >
      {upper.replace(/_/g, ' ')}
    </span>
  );
}

function StatusBadge({ status }: { status: string }) {
  const upper = status.toUpperCase();
  const styles =
    upper === 'ENABLED'
      ? {
          pill: 'border-emerald-200 bg-emerald-50 text-emerald-700',
          dot: 'bg-emerald-500',
        }
      : upper === 'PAUSED'
        ? {
            pill: 'border-amber-200 bg-amber-50 text-amber-700',
            dot: 'bg-amber-500',
          }
        : {
            pill: 'border-slate-200 bg-slate-100 text-slate-600',
            dot: 'bg-slate-400',
          };

  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[10px] font-bold tracking-wide ${styles.pill}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${styles.dot}`} />
      {upper}
    </span>
  );
}
