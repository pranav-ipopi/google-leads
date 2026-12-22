'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { useDashboard } from '@/components/layout/DashboardContext';
import {
  IconAlertTriangle,
  IconBuilding,
  IconCalendar,
  IconChevronLeft,
  IconChevronRight,
  IconClock,
  IconDownload,
  IconEye,
  IconLeads,
  IconPhoneCall,
  IconRefresh,
  IconSearch,
} from '@/components/ui/Icons';
import { PopupModal } from '@/components/ui/PopupModal';
import { formatNumber } from '@/lib/format';
import type {
  FormReportCategory,
  FormReportLeadRow,
} from '@/app/api/webhooks/form-reports/route';

type ActiveCategoryFilter = 'all' | FormReportCategory | 'daily_leads';

interface ModuleStatCard {
  category: FormReportCategory;
  title: string;
  subtitle: string;
  selectedCount: number;
  thisMonthCount: number;
  allTimeCount: number;
  scheduledCount?: number;
  notScheduledCount?: number;
  noStatusCount?: number;
}

interface FormReportsApiResponse {
  success: boolean;
  timezone: string;
  range: {
    mode: string;
    startDate: string | null;
    endDate: string | null;
    currentMonthStart: string;
    currentMonthEnd: string;
  };
  summary: {
    selectedTotal: number;
    thisMonthTotal: number;
    allTimeTotal: number;
    dailyPendingCount: number;
    statusCounts?: {
      scheduledCount: number;
      notScheduledCount: number;
      noStatusCount: number;
      total: number;
    };
    modules: ModuleStatCard[];
  };
  websites: Array<{
    websiteId: string;
    websiteName: string;
    websiteUrl: string;
    status: string;
  }>;
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  leads: FormReportLeadRow[];
}

const CATEGORY_THEME: Record<
  FormReportCategory,
  {
    accentBar: string;
    badge: string;
    dot: string;
    activeBorder: string;
  }
> = {
  appointment: {
    accentBar: 'from-blue-600 to-indigo-500',
    badge: 'border-blue-200 bg-blue-50 text-blue-700',
    dot: 'bg-blue-500',
    activeBorder: 'border-blue-500 ring-2 ring-blue-500/15 bg-blue-50/25',
  },
  banner_appointment: {
    accentBar: 'from-amber-500 to-orange-500',
    badge: 'border-amber-200 bg-amber-50 text-amber-800',
    dot: 'bg-amber-500',
    activeBorder: 'border-amber-500 ring-2 ring-amber-500/15 bg-amber-50/25',
  },
  request_appointment: {
    accentBar: 'from-sky-500 to-cyan-500',
    badge: 'border-sky-200 bg-sky-50 text-sky-700',
    dot: 'bg-sky-500',
    activeBorder: 'border-sky-500 ring-2 ring-sky-500/15 bg-sky-50/25',
  },
  contact: {
    accentBar: 'from-emerald-500 to-teal-500',
    badge: 'border-emerald-200 bg-emerald-50 text-emerald-700',
    dot: 'bg-emerald-500',
    activeBorder:
      'border-emerald-500 ring-2 ring-emerald-500/15 bg-emerald-50/25',
  },
};

const STANDARD_FIELD_KEYS = new Set([
  'name',
  'patient_name',
  'full_name',
  'phone',
  'mobile',
  'tel',
  'email',
  'subject',
  'service',
  'model',
  'treatment',
  'preferred_date',
  'date',
  'preferred_time',
  'time',
  'type',
  'form_type',
  'location',
  'message',
]);

function getInitials(name: string): string {
  const parts = (name || 'P').trim().split(/\s+/);
  if (parts.length >= 2) {
    return `${parts[0][0] || ''}${parts[1][0] || ''}`.toUpperCase();
  }
  return (parts[0]?.slice(0, 2) || 'PT').toUpperCase();
}

function splitIstDateTime(istText: string): { date: string; time: string } {
  const cleaned = (istText || '').replace(/\s*IST$/i, '').trim();
  const commaIdx = cleaned.lastIndexOf(',');
  if (commaIdx !== -1) {
    return {
      date: cleaned.slice(0, commaIdx).trim(),
      time: `${cleaned.slice(commaIdx + 1).trim()} IST`,
    };
  }
  const parts = cleaned.split(/\s+/);
  if (parts.length >= 5) {
    return {
      date: parts.slice(0, 3).join(' '),
      time: `${parts.slice(3).join(' ')} IST`,
    };
  }
  return { date: istText, time: 'IST' };
}

function getStatusSelectClasses(
  status: 'Scheduled' | 'Not Scheduled' | 'No Status'
): string {
  if (status === 'Scheduled') {
    return 'border-emerald-200 bg-emerald-50 text-emerald-700 focus:border-emerald-400';
  }
  if (status === 'Not Scheduled') {
    return 'border-rose-200 bg-rose-50 text-rose-700 focus:border-rose-400';
  }
  return 'border-slate-200 bg-slate-50 text-slate-700 focus:border-blue-400';
}

export function WebsiteFormReportsView({
  embedded = false,
  initialWebsiteId = 'ALL',
}: {
  embedded?: boolean;
  initialWebsiteId?: string;
}) {
  const { user } = useDashboard();
  const canEditStatus = ['super_admin', 'dealer_admin', 'analyst'].includes(
    user.role
  );

  const [websiteId, setWebsiteId] = useState<string>(initialWebsiteId);
  const [category, setCategory] = useState<ActiveCategoryFilter>('all');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [rangeMode, setRangeMode] = useState<'all' | 'month' | 'custom'>('all');
  const [startDate, setStartDate] = useState<string>('');
  const [endDate, setEndDate] = useState<string>('');
  const [search, setSearch] = useState<string>('');
  const [page, setPage] = useState<number>(1);

  const [data, setData] = useState<FormReportsApiResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [updatingLeadId, setUpdatingLeadId] = useState<number | null>(null);
  const [selectedLead, setSelectedLead] = useState<FormReportLeadRow | null>(
    null
  );

  const buildQueryParams = useCallback(
    (extra?: Record<string, string>) => {
      const params = new URLSearchParams({
        websiteId,
        category,
        status: statusFilter,
        rangeMode,
        page: String(page),
        pageSize: '25',
      });
      if (search.trim()) params.set('search', search.trim());
      if (rangeMode === 'custom') {
        if (startDate) params.set('startDate', startDate);
        if (endDate) params.set('endDate', endDate);
      }
      if (extra) {
        for (const [k, v] of Object.entries(extra)) {
          params.set(k, v);
        }
      }
      return params;
    },
    [
      websiteId,
      category,
      statusFilter,
      rangeMode,
      page,
      search,
      startDate,
      endDate,
    ]
  );

  const loadReports = useCallback(
    async (silent = false) => {
      if (silent) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      setError(null);
      try {
        const qs = buildQueryParams().toString();
        const res = await fetch(`/api/webhooks/form-reports?${qs}`, {
          cache: 'no-store',
        });
        const json = await res.json();
        if (!res.ok || !json.success) {
          throw new Error(
            json?.error?.message || 'Unable to load website form reports.'
          );
        }
        setData(json as FormReportsApiResponse);
        if (!startDate && json.range?.currentMonthStart) {
          setStartDate(json.range.currentMonthStart);
        }
        if (!endDate && json.range?.currentMonthEnd) {
          setEndDate(json.range.currentMonthEnd);
        }
      } catch (err) {
        setError(
          err instanceof Error ? err.message : 'Unable to load form reports.'
        );
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [buildQueryParams, startDate, endDate]
  );

  useEffect(() => {
    void loadReports();
  }, [loadReports]);

  async function handleStatusChange(
    row: FormReportLeadRow,
    nextStatus: 'Scheduled' | 'Not Scheduled' | 'No Status'
  ) {
    if (!canEditStatus) return;
    setUpdatingLeadId(row.id);
    try {
      const res = await fetch('/api/webhooks/form-reports', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          leadId: row.id,
          leadStatus: nextStatus,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json?.error?.message || 'Failed to update status.');
      }
      const prevStatus = row.leadStatus;
      setData((prev) => {
        if (!prev) return prev;
        const sc = prev.summary.statusCounts;
        const nextStatusCounts =
          sc && prevStatus !== nextStatus
            ? {
                ...sc,
                scheduledCount:
                  sc.scheduledCount +
                  (nextStatus === 'Scheduled' ? 1 : 0) -
                  (prevStatus === 'Scheduled' ? 1 : 0),
                notScheduledCount:
                  sc.notScheduledCount +
                  (nextStatus === 'Not Scheduled' ? 1 : 0) -
                  (prevStatus === 'Not Scheduled' ? 1 : 0),
                noStatusCount:
                  sc.noStatusCount +
                  (nextStatus === 'No Status' ? 1 : 0) -
                  (prevStatus === 'No Status' ? 1 : 0),
              }
            : sc;

        const nextModules =
          prevStatus !== nextStatus
            ? prev.summary.modules.map((m) =>
                m.category !== row.formCategory
                  ? m
                  : {
                      ...m,
                      scheduledCount:
                        (m.scheduledCount ?? 0) +
                        (nextStatus === 'Scheduled' ? 1 : 0) -
                        (prevStatus === 'Scheduled' ? 1 : 0),
                      notScheduledCount:
                        (m.notScheduledCount ?? 0) +
                        (nextStatus === 'Not Scheduled' ? 1 : 0) -
                        (prevStatus === 'Not Scheduled' ? 1 : 0),
                      noStatusCount:
                        (m.noStatusCount ?? 0) +
                        (nextStatus === 'No Status' ? 1 : 0) -
                        (prevStatus === 'No Status' ? 1 : 0),
                    }
              )
            : prev.summary.modules;

        return {
          ...prev,
          summary: {
            ...prev.summary,
            statusCounts: nextStatusCounts,
            modules: nextModules,
          },
          leads: prev.leads.map((l) =>
            l.id === row.id ? { ...l, leadStatus: nextStatus } : l
          ),
        };
      });
      if (selectedLead?.id === row.id) {
        setSelectedLead({ ...selectedLead, leadStatus: nextStatus });
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to update lead status.'
      );
    } finally {
      setUpdatingLeadId(null);
    }
  }

  function handleExportCsv() {
    const qs = buildQueryParams({ format: 'csv' }).toString();
    window.open(`/api/webhooks/form-reports?${qs}`, '_blank');
  }

  const summary = data?.summary;
  const leads = data?.leads || [];
  const websites = data?.websites || [];

  const modules: ModuleStatCard[] = summary?.modules || [
    {
      category: 'appointment',
      title: 'Appointment',
      subtitle: 'Popup & Direct Form',
      selectedCount: 0,
      thisMonthCount: 0,
      allTimeCount: 0,
    },
    {
      category: 'banner_appointment',
      title: 'Banner Form',
      subtitle: 'Home & Service Banners',
      selectedCount: 0,
      thisMonthCount: 0,
      allTimeCount: 0,
    },
    {
      category: 'request_appointment',
      title: 'Request Appointment',
      subtitle: 'Landing Page Form',
      selectedCount: 0,
      thisMonthCount: 0,
      allTimeCount: 0,
    },
    {
      category: 'contact',
      title: 'Contact Us',
      subtitle: 'General Enquiry Form',
      selectedCount: 0,
      thisMonthCount: 0,
      allTimeCount: 0,
    },
  ];

  const activeCategoryTitle =
    category === 'all'
      ? 'All Website Form Submissions'
      : category === 'appointment'
        ? 'Appointment Form Report'
        : category === 'banner_appointment'
          ? 'Banner Form Report'
          : category === 'request_appointment'
            ? 'Request An Appointment Report'
            : category === 'contact'
              ? 'Contact Us Form Report'
              : 'Daily Pending Leads (10:00 AM – 10:00 AM IST)';

  return (
    <div className="space-y-5 animate-fade-in">
      {/* Standalone Page Header (omitted when embedded inside Dental Webhooks tab to prevent duplicate headers) */}
      {!embedded && (
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-3.5">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-blue-600 to-indigo-600 text-white shadow-md">
              <IconLeads className="h-5 w-5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-xl font-extrabold tracking-tight text-slate-900 sm:text-2xl">
                  Website Form Reports
                </h1>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-[11px] font-bold text-emerald-700 tabular-nums">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                  {formatNumber(summary?.allTimeTotal ?? 0)} Total Submissions
                </span>
                <span className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-white px-2.5 py-0.5 text-[11px] font-medium text-slate-600">
                  <IconClock className="h-3 w-3 text-slate-400" />
                  Asia/Kolkata (IST)
                </span>
              </div>
              <p className="mt-1 text-xs text-slate-500 sm:text-sm">
                Unified reporting across Appointment, Banner, Request
                Appointment, and Contact Us forms with complete patient inquiry
                details.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void loadReports(true)}
              disabled={refreshing}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200/90 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 shadow-sm transition hover:border-slate-300 hover:bg-slate-50 disabled:opacity-50"
            >
              <IconRefresh
                className={`h-3.5 w-3.5 text-slate-500 ${refreshing ? 'animate-spin' : ''}`}
              />
              Refresh
            </button>
            <button
              type="button"
              onClick={handleExportCsv}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200/90 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 shadow-sm transition hover:border-slate-300 hover:bg-slate-50"
            >
              <IconDownload className="h-3.5 w-3.5 text-slate-500" />
              Export CSV
            </button>
          </div>
        </div>
      )}

      {/* Interactive Form Module KPI Cards (Clean Enterprise White Cards with Top Accent Bar) */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
        {/* 1. All Forms Card */}
        <button
          type="button"
          onClick={() => {
            setCategory('all');
            setPage(1);
          }}
          className={`relative overflow-hidden rounded-2xl border p-3.5 text-left shadow-card transition hover:border-slate-300 ${
            category === 'all'
              ? 'border-slate-900 bg-slate-900/[0.03] ring-2 ring-slate-900/15'
              : 'border-slate-200/80 bg-white'
          }`}
        >
          <div className="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-slate-800 to-slate-600" />
          <div className="flex items-center justify-between gap-1">
            <span className="truncate text-[10px] font-bold uppercase tracking-wider text-slate-500">
              All Forms
            </span>
            {category === 'all' && (
              <span className="h-2 w-2 shrink-0 rounded-full bg-slate-900" />
            )}
          </div>
          <div className="mt-1.5 text-2xl font-extrabold text-slate-900 tabular-nums">
            {formatNumber(summary?.selectedTotal ?? 0)}
          </div>
          <div className="mt-1 flex items-center justify-between text-[11px] font-medium text-slate-500 tabular-nums">
            <span>Month: {formatNumber(summary?.thisMonthTotal ?? 0)}</span>
            <span>All: {formatNumber(summary?.allTimeTotal ?? 0)}</span>
          </div>
          <div className="mt-1.5 flex items-center gap-2 border-t border-slate-100 pt-1.5 text-[10px] font-bold tabular-nums">
            <span className="text-emerald-700" title="Scheduled across all forms">
              Sched: {formatNumber(summary?.statusCounts?.scheduledCount ?? 0)}
            </span>
            <span className="text-slate-300">·</span>
            <span className="text-rose-700" title="Not Scheduled across all forms">
              Not: {formatNumber(summary?.statusCounts?.notScheduledCount ?? 0)}
            </span>
          </div>
        </button>

        {/* 2-5. Individual Form Module Cards */}
        {modules.map((mod) => {
          const theme = CATEGORY_THEME[mod.category];
          const isActive = category === mod.category;
          const shortTitle =
            mod.category === 'request_appointment'
              ? 'Request Appt'
              : mod.title;
          return (
            <button
              key={mod.category}
              type="button"
              onClick={() => {
                setCategory(mod.category);
                setPage(1);
              }}
              className={`relative overflow-hidden rounded-2xl border p-3.5 text-left shadow-card transition hover:border-slate-300 ${
                isActive ? theme.activeBorder : 'border-slate-200/80 bg-white'
              }`}
            >
              <div
                className={`absolute inset-x-0 top-0 h-1 bg-gradient-to-r ${theme.accentBar}`}
              />
              <div className="flex items-center justify-between gap-1">
                <span
                  className="truncate text-[10px] font-bold uppercase tracking-wider text-slate-500"
                  title={mod.title}
                >
                  {shortTitle}
                </span>
                <span
                  className={`h-2 w-2 shrink-0 rounded-full ${
                    isActive ? theme.dot : 'bg-slate-200'
                  }`}
                />
              </div>
              <div className="mt-1.5 text-2xl font-extrabold text-slate-900 tabular-nums">
                {formatNumber(mod.selectedCount)}
              </div>
              <div className="mt-1 flex items-center justify-between text-[11px] font-medium text-slate-500 tabular-nums">
                <span>Month: {formatNumber(mod.thisMonthCount)}</span>
                <span>All: {formatNumber(mod.allTimeCount)}</span>
              </div>
              <div className="mt-1.5 flex items-center gap-2 border-t border-slate-100 pt-1.5 text-[10px] font-bold tabular-nums">
                <span className="text-emerald-700" title={`Scheduled in ${mod.title}`}>
                  Sched: {formatNumber(mod.scheduledCount ?? 0)}
                </span>
                <span className="text-slate-300">·</span>
                <span className="text-rose-700" title={`Not Scheduled in ${mod.title}`}>
                  Not: {formatNumber(mod.notScheduledCount ?? 0)}
                </span>
              </div>
            </button>
          );
        })}

        {/* 6. Daily Leads (10 AM - 10 AM IST Pending) Card */}
        <button
          type="button"
          onClick={() => {
            setCategory('daily_leads');
            setPage(1);
          }}
          className={`relative overflow-hidden rounded-2xl border p-3.5 text-left shadow-card transition hover:border-slate-300 ${
            category === 'daily_leads'
              ? 'border-violet-500 bg-violet-50/25 ring-2 ring-violet-500/15'
              : 'border-slate-200/80 bg-white'
          }`}
        >
          <div className="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-violet-600 to-purple-500" />
          <div className="flex items-center justify-between gap-1">
            <span className="truncate text-[10px] font-bold uppercase tracking-wider text-slate-500">
              Daily Queue
            </span>
            <span
              className={`h-2 w-2 shrink-0 rounded-full ${
                category === 'daily_leads' ? 'bg-violet-600' : 'bg-slate-200'
              }`}
            />
          </div>
          <div className="mt-1.5 text-2xl font-extrabold text-slate-900 tabular-nums">
            {formatNumber(summary?.dailyPendingCount ?? 0)}
          </div>
          <div className="mt-1 truncate text-[11px] font-medium text-slate-500">
            10 AM – 10 AM Pending
          </div>
        </button>
      </div>

      {/* Scheduled vs Not Scheduled vs No Status Summary Cards */}
      {(() => {
        const sc = summary?.statusCounts;
        const sched = sc?.scheduledCount ?? 0;
        const notSched = sc?.notScheduledCount ?? 0;
        const noStat = sc?.noStatusCount ?? 0;
        const denom = Math.max(1, sc?.total ?? sched + notSched + noStat);
        const schedPct = Math.round((sched / denom) * 100);
        const notSchedPct = Math.round((notSched / denom) * 100);
        const noStatPct = Math.round((noStat / denom) * 100);

        return (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {/* Scheduled Count (Across All Forms) */}
            <button
              type="button"
              onClick={() => {
                setCategory('all');
                setStatusFilter((prev) =>
                  prev === 'Scheduled' ? 'all' : 'Scheduled'
                );
                setPage(1);
              }}
              className={`flex items-center justify-between rounded-2xl border px-4 py-3.5 text-left shadow-card transition ${
                statusFilter === 'Scheduled'
                  ? 'border-emerald-500 bg-emerald-50/40 ring-2 ring-emerald-500/15'
                  : 'border-slate-200/80 bg-white hover:border-emerald-300'
              }`}
            >
              <div>
                <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-emerald-700">
                  <span className="h-2 w-2 rounded-full bg-emerald-500" />
                  <span>Scheduled (All Forms)</span>
                </div>
                <div className="mt-1 text-2xl font-extrabold text-slate-900 tabular-nums">
                  {formatNumber(sched)}
                </div>
                <div className="mt-0.5 text-[10px] font-medium text-slate-400">
                  Combined across all 4 form reports
                </div>
              </div>
              <span className="rounded-xl border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-bold text-emerald-700 tabular-nums">
                {sc?.total ? `${schedPct}%` : '0%'}
              </span>
            </button>

            {/* Not Scheduled Count (Across All Forms) */}
            <button
              type="button"
              onClick={() => {
                setCategory('all');
                setStatusFilter((prev) =>
                  prev === 'Not Scheduled' ? 'all' : 'Not Scheduled'
                );
                setPage(1);
              }}
              className={`flex items-center justify-between rounded-2xl border px-4 py-3.5 text-left shadow-card transition ${
                statusFilter === 'Not Scheduled'
                  ? 'border-rose-500 bg-rose-50/40 ring-2 ring-rose-500/15'
                  : 'border-slate-200/80 bg-white hover:border-rose-300'
              }`}
            >
              <div>
                <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-rose-700">
                  <span className="h-2 w-2 rounded-full bg-rose-500" />
                  <span>Not Scheduled (All Forms)</span>
                </div>
                <div className="mt-1 text-2xl font-extrabold text-slate-900 tabular-nums">
                  {formatNumber(notSched)}
                </div>
                <div className="mt-0.5 text-[10px] font-medium text-slate-400">
                  Combined across all 4 form reports
                </div>
              </div>
              <span className="rounded-xl border border-rose-200 bg-rose-50 px-2.5 py-1 text-xs font-bold text-rose-700 tabular-nums">
                {sc?.total ? `${notSchedPct}%` : '0%'}
              </span>
            </button>

            {/* No Status Count (Across All Forms) */}
            <button
              type="button"
              onClick={() => {
                setCategory('all');
                setStatusFilter((prev) =>
                  prev === 'No Status' ? 'all' : 'No Status'
                );
                setPage(1);
              }}
              className={`flex items-center justify-between rounded-2xl border px-4 py-3.5 text-left shadow-card transition ${
                statusFilter === 'No Status'
                  ? 'border-slate-500 bg-slate-100/70 ring-2 ring-slate-500/15'
                  : 'border-slate-200/80 bg-white hover:border-slate-300'
              }`}
            >
              <div>
                <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-600">
                  <span className="h-2 w-2 rounded-full bg-slate-400" />
                  <span>No Status (All Forms)</span>
                </div>
                <div className="mt-1 text-2xl font-extrabold text-slate-900 tabular-nums">
                  {formatNumber(noStat)}
                </div>
                <div className="mt-0.5 text-[10px] font-medium text-slate-400">
                  Combined across all 4 form reports
                </div>
              </div>
              <span className="rounded-xl border border-slate-200 bg-slate-100 px-2.5 py-1 text-xs font-bold text-slate-600 tabular-nums">
                {sc?.total ? `${noStatPct}%` : '0%'}
              </span>
            </button>
          </div>
        );
      })()}

      {/* Unified Responsive Filter & Date Range Toolbar */}
      <div className="rounded-2xl border border-slate-200/80 bg-white p-3.5 shadow-card">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          {/* Left Filters: Search + Website + Status */}
          <div className="flex flex-1 flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center">
            <div className="relative min-w-0 flex-1 sm:min-w-[220px] sm:max-w-xs">
              <IconSearch className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                placeholder="Search patient, phone, subject, message..."
                className="h-9 w-full rounded-xl border border-slate-200 bg-slate-50/70 pl-9 pr-3 text-xs font-medium text-slate-900 placeholder:text-slate-400 transition focus:border-blue-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/15"
              />
            </div>

            {(user.role === 'super_admin' || websites.length > 1) && (
              <select
                value={websiteId}
                onChange={(e) => {
                  setWebsiteId(e.target.value);
                  setPage(1);
                }}
                aria-label="Filter by dental website"
                className="h-9 rounded-xl border border-slate-200 bg-slate-50/70 px-3 text-xs font-semibold text-slate-800 transition focus:border-blue-500 focus:bg-white focus:outline-none"
              >
                <option value="ALL">
                  All Dental Websites ({websites.length})
                </option>
                {websites.map((w) => (
                  <option key={w.websiteId} value={w.websiteId}>
                    {w.websiteName}
                  </option>
                ))}
              </select>
            )}

            <select
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value);
                setPage(1);
              }}
              aria-label="Filter by lead status"
              className="h-9 rounded-xl border border-slate-200 bg-slate-50/70 px-3 text-xs font-semibold text-slate-800 transition focus:border-blue-500 focus:bg-white focus:outline-none"
            >
              <option value="all">All Statuses</option>
              <option value="Scheduled">
                Scheduled ({formatNumber(summary?.statusCounts?.scheduledCount ?? 0)})
              </option>
              <option value="Not Scheduled">
                Not Scheduled ({formatNumber(summary?.statusCounts?.notScheduledCount ?? 0)})
              </option>
              <option value="No Status">
                No Status ({formatNumber(summary?.statusCounts?.noStatusCount ?? 0)})
              </option>
            </select>
          </div>

          {/* Right Controls: Segmented Date Period + Custom Dates + Embedded Actions */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-xl border border-slate-200/80 bg-slate-100/80 p-0.5">
              {(
                [
                  { id: 'all', label: 'All-Time' },
                  { id: 'month', label: 'This Month' },
                  { id: 'custom', label: 'Custom' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    setRangeMode(opt.id);
                    setPage(1);
                  }}
                  className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                    rangeMode === opt.id
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            {rangeMode === 'custom' && (
              <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-1.5 text-xs">
                <IconCalendar className="h-3.5 w-3.5 text-slate-400" />
                <input
                  type="date"
                  value={startDate}
                  onChange={(e) => {
                    setStartDate(e.target.value);
                    setPage(1);
                  }}
                  aria-label="From date"
                  className="bg-transparent font-semibold text-slate-700 focus:outline-none"
                />
                <span className="text-slate-400">→</span>
                <input
                  type="date"
                  value={endDate}
                  onChange={(e) => {
                    setEndDate(e.target.value);
                    setPage(1);
                  }}
                  aria-label="To date"
                  className="bg-transparent font-semibold text-slate-700 focus:outline-none"
                />
              </div>
            )}

            {embedded && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void loadReports(true)}
                  disabled={refreshing}
                  title="Refresh form reports"
                  className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
                >
                  <IconRefresh
                    className={`h-3.5 w-3.5 text-slate-500 ${refreshing ? 'animate-spin' : ''}`}
                  />
                  <span className="hidden sm:inline">Refresh</span>
                </button>
                <button
                  type="button"
                  onClick={handleExportCsv}
                  className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-800 transition hover:bg-slate-50"
                >
                  <IconDownload className="h-3.5 w-3.5 text-slate-500" />
                  <span>Export CSV</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {error && (
        <div className="flex items-center gap-2.5 rounded-2xl border border-rose-200 bg-rose-50/90 px-4 py-3 text-xs font-medium text-rose-800">
          <IconAlertTriangle className="h-4 w-4 shrink-0 text-rose-600" />
          <span>{error}</span>
        </div>
      )}

      {/* Main Report Card Container (Responsive Cards on Mobile/Tablet + Executive Table on Desktop) */}
      <div className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-card">
        {/* Subtle Section Title Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/60 px-4 py-3 sm:px-5">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
              {activeCategoryTitle}
            </h3>
            <span className="rounded-full border border-slate-200 bg-white px-2.5 py-0.5 text-[11px] font-bold text-slate-700 tabular-nums">
              {formatNumber(data?.total ?? 0)}
            </span>
            {category !== 'all' && (
              <button
                type="button"
                onClick={() => {
                  setCategory('all');
                  setPage(1);
                }}
                className="text-[11px] font-semibold text-blue-600 hover:underline"
              >
                Reset filter
              </button>
            )}
          </div>
          <span className="hidden text-[11px] text-slate-400 sm:inline">
            Select any record to inspect complete submission metadata
          </span>
        </div>

        {/* Loading / Empty States */}
        {loading ? (
          <div className="divide-y divide-slate-100">
            {Array.from({ length: 5 }).map((_, idx) => (
              <div
                key={idx}
                className="flex animate-pulse items-center justify-between gap-4 px-5 py-4"
              >
                <div className="space-y-2">
                  <div className="h-3.5 w-36 rounded bg-slate-200/80" />
                  <div className="h-2.5 w-24 rounded bg-slate-100" />
                </div>
                <div className="hidden h-3.5 w-56 rounded bg-slate-100 sm:block" />
                <div className="h-7 w-24 rounded-lg bg-slate-100" />
              </div>
            ))}
          </div>
        ) : leads.length === 0 ? (
          <div className="px-5 py-16 text-center">
            <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-2xl bg-slate-100 text-slate-400">
              <IconLeads className="h-5 w-5" />
            </div>
            <div className="mt-3 text-sm font-semibold text-slate-700">
              No form submissions found
            </div>
            <p className="mt-1 text-xs text-slate-400">
              Adjust your date period, website, or form category filter above.
            </p>
          </div>
        ) : (
          <>
            {/* =============================================================== */}
            {/* MOBILE & TABLET RESPONSIVE CARDS (< lg)                         */}
            {/* =============================================================== */}
            <div className="divide-y divide-slate-100 lg:hidden">
              {leads.map((row) => {
                const theme = CATEGORY_THEME[row.formCategory];
                const dt = splitIstDateTime(row.submittedAtIst);
                const extraFields = row.allFields.filter(
                  (f) => !STANDARD_FIELD_KEYS.has(f.name.toLowerCase())
                );

                return (
                  <div
                    key={row.id}
                    onClick={() => setSelectedLead(row)}
                    className="cursor-pointer space-y-3 p-4 transition hover:bg-slate-50/70"
                  >
                    {/* Top Row: Patient + Category Badge */}
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-xs font-bold text-slate-700">
                          {getInitials(row.customerName)}
                        </div>
                        <div className="min-w-0">
                          <div className="truncate text-sm font-bold text-slate-900">
                            {row.customerName}
                          </div>
                          <div
                            className="mt-0.5 flex flex-wrap items-center gap-2 text-xs"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <a
                              href={`tel:${row.phone}`}
                              className="inline-flex items-center gap-1 font-semibold text-blue-600 tabular-nums"
                            >
                              <IconPhoneCall className="h-3 w-3" />
                              {row.rawPhone || row.phone}
                            </a>
                            {row.email && (
                              <span className="truncate text-slate-500">
                                • {row.email}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      <span
                        className={`shrink-0 rounded-full border px-2.5 py-0.5 text-[10px] font-bold ${theme.badge}`}
                      >
                        {row.formCategoryLabel}
                      </span>
                    </div>

                    {/* Clinic & Timestamp Meta */}
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                      <span className="inline-flex items-center gap-1 font-semibold text-slate-700">
                        <IconBuilding className="h-3 w-3 text-slate-400" />
                        {row.websiteName}
                        {row.formType && (
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-600">
                            {row.formType}
                          </span>
                        )}
                      </span>
                      <span className="tabular-nums">
                        {dt.date} · {dt.time}
                      </span>
                    </div>

                    {/* Inquiry Details Box */}
                    {(row.subject ||
                      row.service ||
                      row.preferredDate ||
                      row.message ||
                      extraFields.length > 0) && (
                      <div className="space-y-1.5 rounded-xl border border-slate-100 bg-slate-50/80 p-3 text-xs">
                        {row.subject && (
                          <div>
                            <span className="font-semibold text-slate-500">
                              Subject:{' '}
                            </span>
                            <span className="font-semibold text-slate-900">
                              {row.subject}
                            </span>
                          </div>
                        )}
                        {row.service && (
                          <div>
                            <span className="font-semibold text-slate-500">
                              Service:{' '}
                            </span>
                            <span className="font-semibold text-slate-800">
                              {row.service}
                            </span>
                          </div>
                        )}
                        {row.preferredDate && (
                          <div className="text-amber-800">
                            <span className="font-semibold">
                              Preferred Date:{' '}
                            </span>
                            {row.preferredDate}
                            {row.preferredTime ? ` (${row.preferredTime})` : ''}
                          </div>
                        )}
                        {row.message && (
                          <div className="whitespace-pre-wrap break-words text-slate-700">
                            {row.message}
                          </div>
                        )}
                        {extraFields.length > 0 && (
                          <div className="flex flex-wrap gap-1 pt-1">
                            {extraFields.map((ef, i) => (
                              <span
                                key={`${ef.name}-${i}`}
                                className="rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] text-slate-600"
                              >
                                <strong className="text-slate-700">
                                  {ef.label}:
                                </strong>{' '}
                                {ef.value}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    )}

                    {/* Bottom Controls: Status Select + View Form Button */}
                    <div
                      className="flex items-center justify-between gap-2 pt-0.5"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <select
                        value={row.leadStatus}
                        disabled={!canEditStatus || updatingLeadId === row.id}
                        onChange={(e) =>
                          void handleStatusChange(
                            row,
                            e.target.value as
                              | 'Scheduled'
                              | 'Not Scheduled'
                              | 'No Status'
                          )
                        }
                        aria-label={`Status for ${row.customerName}`}
                        className={`h-8 rounded-lg border px-2.5 text-xs font-bold transition focus:outline-none ${getStatusSelectClasses(
                          row.leadStatus
                        )}`}
                      >
                        <option value="No Status">No Status</option>
                        <option value="Scheduled">Scheduled</option>
                        <option value="Not Scheduled">Not Scheduled</option>
                      </select>

                      <button
                        type="button"
                        onClick={() => setSelectedLead(row)}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-blue-600 shadow-sm transition hover:border-blue-300 hover:bg-blue-50"
                      >
                        <IconEye className="h-3.5 w-3.5" />
                        View Details
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* =============================================================== */}
            {/* DESKTOP EXECUTIVE 6-COLUMN TABLE (lg+)                          */}
            {/* =============================================================== */}
            <div className="hidden overflow-x-auto lg:block">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200/80 bg-slate-50/90 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    <th className="px-5 py-3.5">Submitted (IST)</th>
                    <th className="px-4 py-3.5">Patient &amp; Contact</th>
                    <th className="px-4 py-3.5">Website &amp; Form</th>
                    <th className="px-4 py-3.5">Submitted Form Details</th>
                    <th className="px-4 py-3.5">Status</th>
                    <th className="px-5 py-3.5 text-right">Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {leads.map((row) => {
                    const theme = CATEGORY_THEME[row.formCategory];
                    const dt = splitIstDateTime(row.submittedAtIst);
                    const extraFields = row.allFields.filter(
                      (f) => !STANDARD_FIELD_KEYS.has(f.name.toLowerCase())
                    );

                    return (
                      <tr
                        key={row.id}
                        onClick={() => setSelectedLead(row)}
                        className="cursor-pointer align-top transition-colors hover:bg-slate-50/80"
                      >
                        {/* 1. Submitted Date & Time */}
                        <td className="whitespace-nowrap px-5 py-4 tabular-nums">
                          <div className="font-semibold text-slate-900">
                            {dt.date}
                          </div>
                          <div className="mt-0.5 inline-flex items-center gap-1 text-[11px] text-slate-500">
                            <IconClock className="h-3 w-3 text-slate-400" />
                            {dt.time}
                          </div>
                          <div className="mt-0.5 font-mono text-[10px] text-slate-400">
                            #{row.localLeadId}
                          </div>
                        </td>

                        {/* 2. Patient & Contact */}
                        <td className="px-4 py-4">
                          <div className="flex items-start gap-2.5">
                            <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-[11px] font-bold text-slate-700">
                              {getInitials(row.customerName)}
                            </div>
                            <div className="min-w-0">
                              <div className="font-bold text-slate-900">
                                {row.customerName}
                              </div>
                              <div
                                className="mt-0.5"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <a
                                  href={`tel:${row.phone}`}
                                  className="inline-flex items-center gap-1 font-semibold text-slate-700 tabular-nums transition hover:text-blue-600"
                                >
                                  <IconPhoneCall className="h-3 w-3 text-blue-600" />
                                  {row.rawPhone || row.phone}
                                </a>
                              </div>
                              {row.email && (
                                <div className="mt-0.5 max-w-[200px] truncate text-[11px] text-slate-500">
                                  {row.email}
                                </div>
                              )}
                            </div>
                          </div>
                        </td>

                        {/* 3. Website & Form Category */}
                        <td className="whitespace-nowrap px-4 py-4">
                          <div className="flex items-center gap-1.5 font-bold text-slate-900">
                            <IconBuilding className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                            <span>{row.websiteName}</span>
                          </div>
                          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                            <span
                              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[10px] font-bold ${theme.badge}`}
                            >
                              <span
                                className={`h-1.5 w-1.5 rounded-full ${theme.dot}`}
                              />
                              {row.formCategoryLabel}
                            </span>
                            {row.formType && (
                              <span className="rounded-md border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-mono text-[10px] font-medium text-slate-600">
                                {row.formType}
                              </span>
                            )}
                          </div>
                        </td>

                        {/* 4. Complete Submitted Form Details */}
                        <td className="max-w-md px-4 py-4">
                          <div className="space-y-1.5">
                            {(row.subject ||
                              row.service ||
                              row.preferredDate ||
                              row.location) && (
                              <div className="flex flex-wrap items-center gap-1.5">
                                {row.subject && (
                                  <span className="rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-semibold text-slate-800">
                                    Subject: {row.subject}
                                  </span>
                                )}
                                {row.service && (
                                  <span className="rounded-md border border-blue-200 bg-blue-50/60 px-2 py-0.5 text-[11px] font-semibold text-blue-800">
                                    {row.service}
                                  </span>
                                )}
                                {row.preferredDate && (
                                  <span className="inline-flex items-center gap-1 rounded-md border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800">
                                    <IconCalendar className="h-3 w-3" />
                                    {row.preferredDate}
                                    {row.preferredTime
                                      ? ` · ${row.preferredTime}`
                                      : ''}
                                  </span>
                                )}
                              </div>
                            )}

                            {row.message ? (
                              <div className="rounded-xl border border-slate-100 bg-slate-50/80 px-3 py-2 text-xs leading-relaxed text-slate-700 whitespace-pre-wrap break-words">
                                {row.message}
                              </div>
                            ) : (
                              !row.subject &&
                              !row.service &&
                              !row.preferredDate && (
                                <span className="text-[11px] text-slate-400">
                                  Standard contact submission ({row.allFields.length}{' '}
                                  fields)
                                </span>
                              )
                            )}

                            {extraFields.length > 0 && (
                              <div className="flex flex-wrap gap-1">
                                {extraFields.map((ef, i) => (
                                  <span
                                    key={`${ef.name}-${i}`}
                                    className="rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[10px] text-slate-600"
                                  >
                                    <strong className="font-semibold text-slate-800">
                                      {ef.label}:
                                    </strong>{' '}
                                    {ef.value}
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>
                        </td>

                        {/* 5. Status */}
                        <td
                          className="whitespace-nowrap px-4 py-4"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <select
                            value={row.leadStatus}
                            disabled={
                              !canEditStatus || updatingLeadId === row.id
                            }
                            onChange={(e) =>
                              void handleStatusChange(
                                row,
                                e.target.value as
                                  | 'Scheduled'
                                  | 'Not Scheduled'
                                  | 'No Status'
                              )
                            }
                            aria-label={`Status for ${row.customerName}`}
                            className={`h-8 rounded-xl border px-2.5 text-[11px] font-bold transition focus:outline-none ${getStatusSelectClasses(
                              row.leadStatus
                            )}`}
                          >
                            <option value="No Status">No Status</option>
                            <option value="Scheduled">Scheduled</option>
                            <option value="Not Scheduled">Not Scheduled</option>
                          </select>
                        </td>

                        {/* 6. Details Button */}
                        <td
                          className="whitespace-nowrap px-5 py-4 text-right"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <button
                            type="button"
                            onClick={() => setSelectedLead(row)}
                            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-blue-600 shadow-sm transition hover:border-blue-300 hover:bg-blue-50"
                          >
                            <IconEye className="h-3.5 w-3.5" />
                            View
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}

        {/* Pagination Footer */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 bg-slate-50/70 px-4 py-3.5 text-xs text-slate-600 sm:px-5">
          <div>
            Showing page{' '}
            <strong className="font-semibold text-slate-900 tabular-nums">
              {data?.page || 1}
            </strong>{' '}
            of{' '}
            <strong className="font-semibold text-slate-900 tabular-nums">
              {data?.totalPages || 1}
            </strong>{' '}
            <span className="text-slate-400">•</span>{' '}
            <span className="tabular-nums">
              {formatNumber(data?.total ?? 0)}
            </span>{' '}
            submissions
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={(data?.page || 1) <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-3 py-1.5 font-semibold text-slate-700 shadow-sm transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <IconChevronLeft className="h-3.5 w-3.5" />
              Previous
            </button>
            <button
              type="button"
              disabled={(data?.page || 1) >= (data?.totalPages || 1)}
              onClick={() =>
                setPage((p) => Math.min(data?.totalPages || 1, p + 1))
              }
              className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-3 py-1.5 font-semibold text-slate-700 shadow-sm transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
            >
              Next
              <IconChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Centered Popup Modal: Complete Form Submission Details */}
      <PopupModal
        open={selectedLead !== null}
        onClose={() => setSelectedLead(null)}
        maxWidthClass="max-w-2xl"
        title={
          selectedLead
            ? `${selectedLead.customerName} — ${selectedLead.formCategoryLabel}`
            : 'Complete Form Details'
        }
        subtitle={
          selectedLead
            ? `${selectedLead.websiteName} • Submitted ${selectedLead.submittedAtIst}`
            : ''
        }
        footer={
          <div className="flex w-full flex-wrap items-center justify-between gap-2">
            {selectedLead?.phone ? (
              <a
                href={`tel:${selectedLead.phone}`}
                className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2 text-xs font-bold text-white shadow-sm transition hover:bg-blue-700"
              >
                <IconPhoneCall className="h-3.5 w-3.5" />
                Call {selectedLead.rawPhone || selectedLead.phone}
              </a>
            ) : (
              <span />
            )}
            <button
              type="button"
              onClick={() => setSelectedLead(null)}
              className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
            >
              Close
            </button>
          </div>
        }
      >
        {selectedLead && (
          <div className="space-y-5 text-xs">
            {/* Patient & Status Header Card */}
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200/90 bg-slate-50/70 p-4">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white text-xs font-extrabold text-slate-800 shadow-sm ring-1 ring-slate-200/80">
                  {getInitials(selectedLead.customerName)}
                </div>
                <div>
                  <div className="text-sm font-extrabold text-slate-900">
                    {selectedLead.customerName}
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
                    <span
                      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-bold ${
                        CATEGORY_THEME[selectedLead.formCategory].badge
                      }`}
                    >
                      {selectedLead.formCategoryLabel}
                    </span>
                    {selectedLead.formType && (
                      <span className="rounded border border-slate-200 bg-white px-1.5 py-0.5 font-mono text-[10px] text-slate-600">
                        {selectedLead.formType}
                      </span>
                    )}
                    <span className="font-mono text-[10px] text-slate-400">
                      #{selectedLead.localLeadId}
                    </span>
                  </div>
                </div>
              </div>

              <select
                value={selectedLead.leadStatus}
                disabled={
                  !canEditStatus || updatingLeadId === selectedLead.id
                }
                onChange={(e) =>
                  void handleStatusChange(
                    selectedLead,
                    e.target.value as
                      | 'Scheduled'
                      | 'Not Scheduled'
                      | 'No Status'
                  )
                }
                aria-label="Update lead status"
                className={`h-8 rounded-xl border px-3 text-xs font-bold focus:outline-none ${getStatusSelectClasses(
                  selectedLead.leadStatus
                )}`}
              >
                <option value="No Status">No Status</option>
                <option value="Scheduled">Scheduled</option>
                <option value="Not Scheduled">Not Scheduled</option>
              </select>
            </div>

            {/* Complete Submitted Form Fields */}
            <div>
              <div className="mb-2 flex items-center justify-between">
                <h4 className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                  Submitted Form Fields
                </h4>
                <span className="text-[11px] font-medium text-slate-400">
                  {selectedLead.allFields.length}{' '}
                  {selectedLead.allFields.length === 1 ? 'field' : 'fields'}
                </span>
              </div>
              <div className="divide-y divide-slate-100 overflow-hidden rounded-2xl border border-slate-200/90 bg-white">
                {selectedLead.allFields.map((fld, idx) => (
                  <div
                    key={`${fld.name}-${idx}`}
                    className="grid grid-cols-1 gap-1 px-4 py-3 sm:grid-cols-12 sm:gap-4"
                  >
                    <div className="sm:col-span-4">
                      <div className="font-semibold text-slate-700">
                        {fld.label}
                      </div>
                      <div className="font-mono text-[10px] text-slate-400">
                        {fld.name}
                      </div>
                    </div>
                    <div className="whitespace-pre-wrap break-words font-semibold text-slate-900 sm:col-span-8">
                      {fld.value}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Delivery & Page Context */}
            <div className="rounded-2xl border border-slate-200/80 bg-slate-50/60 p-4">
              <h4 className="mb-2.5 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                Source &amp; Page Metadata
              </h4>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <div>
                  <div className="text-[10px] font-semibold uppercase text-slate-400">
                    Dental Website
                  </div>
                  <div className="mt-0.5 font-semibold text-slate-800">
                    {selectedLead.websiteName} ({selectedLead.websiteId})
                  </div>
                </div>
                <div>
                  <div className="text-[10px] font-semibold uppercase text-slate-400">
                    Submitted Time (IST)
                  </div>
                  <div className="mt-0.5 font-semibold text-slate-800 tabular-nums">
                    {selectedLead.submittedAtIst}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] font-semibold uppercase text-slate-400">
                    Form Name
                  </div>
                  <div className="mt-0.5 font-semibold text-slate-800">
                    {selectedLead.formName}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] font-semibold uppercase text-slate-400">
                    Location / Clinic
                  </div>
                  <div className="mt-0.5 font-semibold text-slate-800">
                    {selectedLead.location || selectedLead.dealerName || '—'}
                  </div>
                </div>
                {selectedLead.pageUrl && (
                  <div className="sm:col-span-2">
                    <div className="text-[10px] font-semibold uppercase text-slate-400">
                      Submitted Page URL
                    </div>
                    <a
                      href={selectedLead.pageUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="mt-0.5 inline-block break-all font-mono text-[11px] font-semibold text-blue-600 hover:underline"
                    >
                      {selectedLead.pageUrl}
                    </a>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </PopupModal>
    </div>
  );
}
