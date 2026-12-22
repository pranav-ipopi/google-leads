'use client';

import React, { useEffect, useRef, useState } from 'react';
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';
import { useDashboard } from '@/components/layout/DashboardContext';
import {
  IconAlertTriangle,
  IconBuilding,
  IconCalendar,
  IconCheckCircle,
  IconChevronLeft,
  IconChevronRight,
  IconClock,
  IconDownload,
  IconEye,
  IconKey,
  IconLeads,
  IconPhoneCall,
} from '@/components/ui/Icons';
import { PopupModal } from '@/components/ui/PopupModal';
import { formatNumber } from '@/lib/format';
import type {
  GoogleAdsLeadRow,
  LeadRemarkRow,
  LeadStatus,
} from '@/types/ads';

dayjs.extend(utc);

function resolveLeadScheduleStatus(
  lead: Pick<GoogleAdsLeadRow, 'isScheduled'>
): 'Scheduled' | 'Not Scheduled' | 'No Status' {
  if (lead.isScheduled === 'Yes') {
    return 'Scheduled';
  }
  if (lead.isScheduled === 'No') {
    return 'Not Scheduled';
  }
  return 'No Status';
}

function getStatusBadgeStyle(
  status: 'Scheduled' | 'Not Scheduled' | 'No Status'
): {
  pill: string;
  dot: string;
} {
  if (status === 'Scheduled') {
    return {
      pill: 'border-emerald-200 bg-emerald-50 text-emerald-700',
      dot: 'bg-emerald-500',
    };
  }
  if (status === 'Not Scheduled') {
    return {
      pill: 'border-rose-200 bg-rose-50 text-rose-700',
      dot: 'bg-rose-500',
    };
  }
  return {
    pill: 'border-slate-200 bg-slate-100 text-slate-600',
    dot: 'bg-slate-400',
  };
}

function parseCallDurationInfo(lead: GoogleAdsLeadRow): {
  seconds: number | null;
  isMissed: boolean;
  label: string;
  subLabel: string | null;
} {
  if (lead.leadSource === 'website_form') {
    return {
      seconds: null,
      isMissed: false,
      label: 'Web Form',
      subLabel: null,
    };
  }

  let sec: number | null = null;
  const rawDur =
    lead.customFields?.call_duration_seconds ||
    lead.customFields?.['Call Duration (s)'];
  if (rawDur !== undefined && rawDur !== null && rawDur !== '') {
    const num = Number(String(rawDur).replace(/[^0-9.]/g, ''));
    if (Number.isFinite(num)) sec = Math.round(num);
  }

  if (sec === null) {
    const combined = `${lead.vehicle || ''} ${lead.notes || ''}`;
    const match = combined.match(/\((\d+)s\b/i);
    if (match) {
      sec = Number(match[1]);
    }
  }

  const missedCheck = `${lead.phone || ''} ${lead.customerName || ''} ${lead.vehicle || ''} ${lead.notes || ''}`.toLowerCase();
  const isMissed =
    missedCheck.includes('missed') || (sec !== null && sec === 0);

  if (sec === null) {
    return {
      seconds: null,
      isMissed,
      label: isMissed ? '0 sec' : 'Lead Form',
      subLabel: isMissed ? 'Missed' : null,
    };
  }

  if (sec === 0 || isMissed) {
    return {
      seconds: 0,
      isMissed: true,
      label: '0 sec',
      subLabel: 'Missed call',
    };
  }

  if (sec >= 60) {
    const mins = Math.floor(sec / 60);
    const rem = sec % 60;
    return {
      seconds: sec,
      isMissed: false,
      label: `${sec} sec`,
      subLabel: `${mins}m ${rem}s`,
    };
  }

  return {
    seconds: sec,
    isMissed: false,
    label: `${sec} sec`,
    subLabel: null,
  };
}

function formatLeadWallClockDate(submittedAt: string): {
  dateText: string;
  timeText: string;
} {
  // Submitted timestamps from Google Ads are stored in clinic local wall-clock YYYY-MM-DD HH:mm:ss
  const clean = submittedAt.replace('T', ' ').replace('Z', '').trim();
  const parsed = dayjs(clean);
  if (!parsed.isValid()) {
    return {
      dateText: submittedAt.slice(0, 10),
      timeText: submittedAt.slice(11, 16),
    };
  }
  return {
    dateText: parsed.format('DD MMM YYYY'),
    timeText: parsed.format('hh:mm A'),
  };
}

function formatRemarkUtcTimestamp(utcDateTime: string | null | undefined): string {
  if (!utcDateTime) return '—';
  const normalized = utcDateTime.endsWith('Z')
    ? utcDateTime
    : `${utcDateTime.replace(' ', 'T')}Z`;
  const parsed = dayjs.utc(normalized).local();
  if (!parsed.isValid()) return utcDateTime;
  return parsed.format('DD MMM YYYY hh:mm:ss a');
}

function formatFollowUpBadgeDate(isoDate: string | null | undefined): string | null {
  if (!isoDate) return null;
  const parsed = dayjs(isoDate);
  return parsed.isValid() ? parsed.format('DD MMM YYYY') : isoDate;
}

function isDialablePhone(phone: string | null | undefined): boolean {
  if (!phone) return false;
  const digits = phone.replace(/\D/g, '');
  return digits.length >= 7 && !phone.toLowerCase().includes('call lead');
}

export default function GoogleAdsLeadsPage() {
  const {
    user,
    accounts,
    buildFilterQueryString,
    refreshVersion,
  } = useDashboard();

  const canEditLeads = ['super_admin', 'dealer_admin', 'analyst'].includes(
    user.role
  );

  const [page, setPage] = useState(1);
  const pageSize = 20;

  const [leads, setLeads] = useState<GoogleAdsLeadRow[]>([]);
  const [resolvedRange, setResolvedRange] = useState<{
    startDate: string;
    endDate: string;
    timezone: string;
  } | null>(null);
  const [totalCount, setTotalCount] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [statusCounts, setStatusCounts] = useState<{
    scheduledCount: number;
    notScheduledCount: number;
    noStatusCount: number;
    total: number;
  }>({
    scheduledCount: 0,
    notScheduledCount: 0,
    noStatusCount: 0,
    total: 0,
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const hasLoadedOnceRef = useRef(false);

  // Inline Expandable Remarks Section state
  const [expandedLeadId, setExpandedLeadId] = useState<number | null>(null);
  const [remarksByLead, setRemarksByLead] = useState<
    Record<number, LeadRemarkRow[]>
  >({});
  const [remarksLoadingId, setRemarksLoadingId] = useState<number | null>(null);
  const [newPatientDraft, setNewPatientDraft] = useState<'Yes' | 'No' | ''>('');
  const [scheduledDraft, setScheduledDraft] = useState<'Yes' | 'No' | ''>('');
  const [remarkDraft, setRemarkDraft] = useState<string>('');
  const [updatingRemark, setUpdatingRemark] = useState<boolean>(false);
  const [remarkFeedback, setRemarkFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  // Modal: Website/Webhook Setup Guide & Complete Form Details Popup
  const [showGuideModal, setShowGuideModal] = useState(false);
  const [formDetailLead, setFormDetailLead] =
    useState<GoogleAdsLeadRow | null>(null);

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
    async function loadLeads() {
      if (!hasLoadedOnceRef.current) {
        setLoading(true);
      }
      setError(null);
      try {
        const qs = buildFilterQueryString({
          page,
          pageSize,
          leadSource: 'google_lead_form',
          ...(statusFilter !== 'all' ? { leadStatus: statusFilter } : {}),
        });

        const res = await fetch(`/api/google-ads/leads?${qs}`, {
          cache: 'no-store',
        });
        const json = await res.json();
        if (!active) return;

        if (!res.ok || !json.success) {
          throw new Error(json?.error?.message || 'Failed to fetch leads.');
        }

        setLeads(json.leads || []);
        setResolvedRange(json.dateRange || null);
        setTotalCount(json.pagination?.total || 0);
        setTotalPages(json.pagination?.totalPages || 1);
        if (json.statusCounts) {
          setStatusCounts(json.statusCounts);
        }
        hasLoadedOnceRef.current = true;
      } catch (err) {
        if (active) {
          setError(err instanceof Error ? err.message : 'Error loading leads.');
        }
      } finally {
        if (active) setLoading(false);
      }
    }

    void loadLeads();
    return () => {
      active = false;
    };
  }, [baseFilterQs, buildFilterQueryString, page, refreshVersion, statusFilter]);

  async function toggleRemarksSection(lead: GoogleAdsLeadRow) {
    if (expandedLeadId === lead.id) {
      setExpandedLeadId(null);
      setRemarkFeedback(null);
      return;
    }

    setExpandedLeadId(lead.id);
    setNewPatientDraft(lead.isNewPatient || '');
    setScheduledDraft(lead.isScheduled || '');
    setRemarkDraft('');
    setRemarkFeedback(null);

    setRemarksLoadingId(lead.id);
    try {
      const res = await fetch(`/api/google-ads/leads/${lead.id}`, {
        cache: 'no-store',
      });
      const json = await res.json();
      if (res.ok && json.success) {
        if (Array.isArray(json.remarks)) {
          setRemarksByLead((prev) => ({
            ...prev,
            [lead.id]: json.remarks as LeadRemarkRow[],
          }));
        }
        if (json.lead?.isNewPatient) {
          setNewPatientDraft(json.lead.isNewPatient);
        }
        if (json.lead?.isScheduled) {
          setScheduledDraft(json.lead.isScheduled);
        }
      }
    } catch {
      // Ignore history fetch errors
    } finally {
      setRemarksLoadingId(null);
    }
  }

  async function handleUpdateRemark(lead: GoogleAdsLeadRow) {
    if (!remarkDraft.trim() && !newPatientDraft && !scheduledDraft) {
      setRemarkFeedback({
        type: 'error',
        text: 'Please select Yes/No or enter a remark before clicking Update.',
      });
      return;
    }

    const derivedStatus: LeadStatus =
      scheduledDraft === 'Yes'
        ? 'Scheduled'
        : scheduledDraft === 'No'
          ? 'Not Scheduled'
          : resolveLeadScheduleStatus(lead);

    setUpdatingRemark(true);
    setRemarkFeedback(null);
    try {
      const res = await fetch(`/api/google-ads/leads/${lead.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          leadStatus: derivedStatus,
          isNewPatient: newPatientDraft || null,
          isScheduled: scheduledDraft || null,
          remark: remarkDraft.trim(),
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        setRemarkFeedback({
          type: 'error',
          text: json?.error?.message || 'Failed to update remark.',
        });
        return;
      }

      if (Array.isArray(json.remarks)) {
        setRemarksByLead((prev) => ({
          ...prev,
          [lead.id]: json.remarks as LeadRemarkRow[],
        }));
      }

      const summary = json.leadSummary;
      const prevStatus = resolveLeadScheduleStatus(lead);
      const nextResolvedStatus: 'Scheduled' | 'Not Scheduled' | 'No Status' =
        (summary?.isScheduled ?? (scheduledDraft || null)) === 'Yes'
          ? 'Scheduled'
          : (summary?.isScheduled ?? (scheduledDraft || null)) === 'No'
            ? 'Not Scheduled'
            : 'No Status';
      if (prevStatus !== nextResolvedStatus) {
        setStatusCounts((sc) => ({
          ...sc,
          scheduledCount:
            sc.scheduledCount +
            (nextResolvedStatus === 'Scheduled' ? 1 : 0) -
            (prevStatus === 'Scheduled' ? 1 : 0),
          notScheduledCount:
            sc.notScheduledCount +
            (nextResolvedStatus === 'Not Scheduled' ? 1 : 0) -
            (prevStatus === 'Not Scheduled' ? 1 : 0),
          noStatusCount:
            sc.noStatusCount +
            (nextResolvedStatus === 'No Status' ? 1 : 0) -
            (prevStatus === 'No Status' ? 1 : 0),
        }));
      }

      setLeads((prev) =>
        prev.map((l) =>
          l.id === lead.id
            ? {
                ...l,
                leadStatus: summary?.leadStatus ?? derivedStatus,
                isNewPatient:
                  summary?.isNewPatient !== undefined
                    ? summary.isNewPatient
                    : newPatientDraft || null,
                isScheduled:
                  summary?.isScheduled !== undefined
                    ? summary.isScheduled
                    : scheduledDraft || null,
                lastRemark:
                  summary?.lastRemark ??
                  (remarkDraft.trim() || l.lastRemark || null),
                remarkUpdatedAt:
                  summary?.remarkUpdatedAt ?? new Date().toISOString(),
              }
            : l
        )
      );

      setRemarkDraft('');
      setRemarkFeedback({
        type: 'success',
        text: 'Remark updated.',
      });
      setTimeout(() => setRemarkFeedback(null), 2500);
    } catch {
      setRemarkFeedback({
        type: 'error',
        text: 'Network error while updating remark.',
      });
    } finally {
      setUpdatingRemark(false);
    }
  }

  function handleExportCsv() {
    const qs = buildFilterQueryString({
      format: 'csv',
      leadSource: 'google_lead_form',
    });
    window.location.href = `/api/google-ads/leads?${qs}`;
  }

  return (
    <div className="space-y-6 animate-fade-in">
      {/* Executive Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-start gap-3.5">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-emerald-500 to-teal-600 text-white shadow-md">
            <IconLeads className="h-5 w-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-xl font-extrabold tracking-tight text-slate-900 sm:text-2xl">
                Lead CRM &amp; Call Follow-Up
              </h1>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-[11px] font-bold text-emerald-700 tabular-nums">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                {formatNumber(totalCount)} Verified Leads
              </span>
              {resolvedRange && (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-2.5 py-0.5 text-[11px] font-medium text-slate-600 tabular-nums">
                  <IconClock className="h-3 w-3 text-slate-400" />
                  {resolvedRange.startDate === resolvedRange.endDate
                    ? resolvedRange.startDate
                    : `${resolvedRange.startDate} → ${resolvedRange.endDate}`}{' '}
                  · {resolvedRange.timezone}
                </span>
              )}
            </div>
            <p className="mt-1 text-xs text-slate-500 sm:text-sm">
              Track Google Ads call leads, durations, new patient &amp; scheduled status, and complete remark history.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {user.role === 'super_admin' && (
            <button
              type="button"
              onClick={() => setShowGuideModal(true)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200/90 bg-white px-3.5 py-2.5 text-xs font-semibold text-slate-700 shadow-sm transition hover:border-slate-300 hover:bg-slate-50"
            >
              <IconKey className="h-3.5 w-3.5 text-slate-500" />
              Webhook &amp; Intake API
            </button>
          )}
          <button
            type="button"
            onClick={handleExportCsv}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200/90 bg-white px-3.5 py-2.5 text-xs font-semibold text-slate-800 shadow-sm transition hover:border-slate-300 hover:bg-slate-50"
          >
            <IconDownload className="h-3.5 w-3.5 text-slate-500" />
            Export CSV
          </button>
        </div>
      </div>

      {error && (
        <div className="flex items-center gap-2.5 rounded-2xl border border-rose-200 bg-rose-50/90 px-4 py-3 text-xs font-medium text-rose-800">
          <IconAlertTriangle className="h-4 w-4 shrink-0 text-rose-600" />
          <span>{error}</span>
        </div>
      )}

      {/* Scheduled vs Not Scheduled vs No Status Summary Cards */}
      {(() => {
        const denom = Math.max(
          1,
          statusCounts.total ||
            statusCounts.scheduledCount +
              statusCounts.notScheduledCount +
              statusCounts.noStatusCount
        );
        const schedPct = Math.round((statusCounts.scheduledCount / denom) * 100);
        const notSchedPct = Math.round(
          (statusCounts.notScheduledCount / denom) * 100
        );
        const noStatPct = Math.round((statusCounts.noStatusCount / denom) * 100);

        return (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <button
              type="button"
              onClick={() => {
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
                  <span>Scheduled</span>
                </div>
                <div className="mt-1 text-2xl font-extrabold text-slate-900 tabular-nums">
                  {formatNumber(statusCounts.scheduledCount)}
                </div>
              </div>
              <span className="rounded-xl border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-bold text-emerald-700 tabular-nums">
                {statusCounts.total ? `${schedPct}%` : '0%'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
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
                  <span>Not Scheduled</span>
                </div>
                <div className="mt-1 text-2xl font-extrabold text-slate-900 tabular-nums">
                  {formatNumber(statusCounts.notScheduledCount)}
                </div>
              </div>
              <span className="rounded-xl border border-rose-200 bg-rose-50 px-2.5 py-1 text-xs font-bold text-rose-700 tabular-nums">
                {statusCounts.total ? `${notSchedPct}%` : '0%'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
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
                  <span>No Status</span>
                </div>
                <div className="mt-1 text-2xl font-extrabold text-slate-900 tabular-nums">
                  {formatNumber(statusCounts.noStatusCount)}
                </div>
              </div>
              <span className="rounded-xl border border-slate-200 bg-slate-100 px-2.5 py-1 text-xs font-bold text-slate-600 tabular-nums">
                {statusCounts.total ? `${noStatPct}%` : '0%'}
              </span>
            </button>
          </div>
        );
      })()}

      {/* CRM Leads Data Table: Date | Number | Call Duration | Status | Last Remark | Updated | Remark */}
      <div className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-card">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200/80 bg-slate-50/90 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                <th className="px-5 py-3.5">Date</th>
                <th className="px-4 py-3.5">Number</th>
                <th className="px-4 py-3.5">Call Duration</th>
                <th className="px-4 py-3.5">Status</th>
                <th className="px-4 py-3.5">Last Remark</th>
                <th className="px-4 py-3.5">Updated</th>
                <th className="px-5 py-3.5 text-right">Remark</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                Array.from({ length: 6 }).map((_, idx) => (
                  <tr key={idx} className="animate-pulse">
                    <td className="px-5 py-4">
                      <div className="h-3.5 w-24 rounded bg-slate-200/80" />
                      <div className="mt-1.5 h-2.5 w-16 rounded bg-slate-100" />
                    </td>
                    <td className="px-4 py-4">
                      <div className="h-3.5 w-32 rounded bg-slate-200/80" />
                      <div className="mt-1.5 h-2.5 w-28 rounded bg-slate-100" />
                    </td>
                    <td className="px-4 py-4">
                      <div className="h-6 w-20 rounded-full bg-slate-100" />
                    </td>
                    <td className="px-4 py-4">
                      <div className="h-6 w-20 rounded-full bg-slate-100" />
                    </td>
                    <td className="px-4 py-4">
                      <div className="h-3.5 w-40 rounded bg-slate-100" />
                    </td>
                    <td className="px-4 py-4">
                      <div className="h-3.5 w-32 rounded bg-slate-100" />
                    </td>
                    <td className="px-5 py-4 text-right">
                      <div className="ml-auto h-7 w-20 rounded-lg bg-slate-100" />
                    </td>
                  </tr>
                ))
              ) : leads.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-5 py-16 text-center">
                    <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-2xl bg-slate-100 text-slate-400">
                      <IconLeads className="h-5 w-5" />
                    </div>
                    <div className="mt-3 text-sm font-semibold text-slate-700">
                      No lead records found
                    </div>
                    <p className="mt-1 text-xs text-slate-400">
                      New Google Ads call and lead-form entries appear here automatically. Website form submissions appear under Website Form Reports.
                    </p>
                  </td>
                </tr>
              ) : (
                leads.map((lead) => {
                  const isExpanded = expandedLeadId === lead.id;
                  const dt = formatLeadWallClockDate(lead.submittedAt);
                  const dur = parseCallDurationInfo(lead);
                  const scheduleStatus = resolveLeadScheduleStatus(lead);
                  const statusStyle = getStatusBadgeStyle(scheduleStatus);
                  const followUpFmt = formatFollowUpBadgeDate(
                    lead.nextFollowUpDate
                  );
                  const leadRemarks = remarksByLead[lead.id] || [];
                  const dialable = isDialablePhone(lead.phone);

                  return (
                    <React.Fragment key={lead.id}>
                      <tr
                        onClick={() => void toggleRemarksSection(lead)}
                        className={`cursor-pointer transition-colors ${
                          isExpanded
                            ? 'bg-blue-50/55'
                            : 'hover:bg-slate-50/80'
                        }`}
                      >
                        {/* 1. DATE */}
                        <td className="whitespace-nowrap px-5 py-3.5 tabular-nums">
                          <div className="font-semibold text-slate-900">
                            {dt.dateText}
                          </div>
                          <div className="mt-0.5 inline-flex items-center gap-1 text-[11px] text-slate-500">
                            <IconClock className="h-3 w-3 text-slate-400" />
                            {dt.timeText}
                          </div>
                        </td>

                        {/* 2. NUMBER */}
                        <td className="px-4 py-3.5">
                          <div className="flex items-center gap-2">
                            <span
                              className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${
                                lead.leadSource === 'website_form'
                                  ? 'bg-indigo-50 text-indigo-600'
                                  : dur.isMissed
                                    ? 'bg-rose-50 text-rose-600'
                                    : 'bg-blue-50 text-blue-600'
                              }`}
                            >
                              {lead.leadSource === 'website_form' ? (
                                <IconLeads className="h-3.5 w-3.5" />
                              ) : (
                                <IconPhoneCall className="h-3.5 w-3.5" />
                              )}
                            </span>
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-1.5">
                                {lead.leadSource === 'website_form' &&
                                  lead.customerName && (
                                    <span className="font-extrabold text-slate-900">
                                      {lead.customerName}
                                    </span>
                                  )}
                                {lead.leadSource === 'website_form' &&
                                  lead.customerName &&
                                  lead.phone && (
                                    <span className="text-slate-300">•</span>
                                  )}
                                {dialable ? (
                                  <a
                                    href={`tel:${lead.phone}`}
                                    onClick={(e) => e.stopPropagation()}
                                    className="font-bold text-slate-900 tabular-nums hover:text-blue-600"
                                  >
                                    {lead.customFields?.raw_phone || lead.phone}
                                  </a>
                                ) : (
                                  <span className="font-bold text-slate-900 tabular-nums">
                                    {lead.phone ||
                                      lead.customerName ||
                                      'Restricted'}
                                  </span>
                                )}
                              </div>
                              {lead.leadSource === 'website_form' &&
                                (lead.email ||
                                  lead.notes ||
                                  lead.customFields?.message ||
                                  lead.vehicle) && (
                                  <div className="mt-0.5 max-w-[320px] truncate text-[11px] text-slate-600">
                                    {[
                                      lead.email,
                                      lead.customFields?.subject ||
                                        lead.customFields?.service ||
                                        lead.vehicle,
                                      (lead.customFields?.message ||
                                        lead.notes) &&
                                        `Msg: ${lead.customFields?.message || lead.notes}`,
                                    ]
                                      .filter(Boolean)
                                      .join(' · ')}
                                  </div>
                                )}
                              <div className="mt-0.5 flex flex-wrap items-center gap-1 text-[11px] text-slate-500">
                                <IconBuilding className="h-3 w-3 shrink-0 text-slate-400" />
                                <span className="max-w-[160px] truncate font-medium text-slate-600">
                                  {lead.dealerName}
                                </span>
                                {lead.campaignName && (
                                  <>
                                    <span className="text-slate-300">•</span>
                                    <span className="max-w-[140px] truncate text-slate-400">
                                      {lead.campaignName}
                                    </span>
                                  </>
                                )}
                              </div>
                            </div>
                          </div>
                        </td>

                        {/* 3. CALL DURATION */}
                        <td className="whitespace-nowrap px-4 py-3.5 tabular-nums">
                          {lead.leadSource === 'website_form' ? (
                            <div>
                              <span className="inline-flex items-center gap-1.5 rounded-full border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-[11px] font-bold text-indigo-700">
                                <span className="h-1.5 w-1.5 rounded-full bg-indigo-500" />
                                Web Form
                              </span>
                              {lead.customFields?.form_name && (
                                <div className="mt-0.5 max-w-[150px] truncate pl-1 text-[10px] font-medium text-slate-500">
                                  {lead.customFields.form_name}
                                </div>
                              )}
                            </div>
                          ) : dur.isMissed ? (
                            <span className="inline-flex items-center gap-1.5 rounded-full border border-rose-200 bg-rose-50 px-2.5 py-1 text-[11px] font-bold text-rose-700">
                              <span className="h-1.5 w-1.5 rounded-full bg-rose-500" />
                              0 sec (Missed)
                            </span>
                          ) : dur.seconds !== null && dur.seconds >= 60 ? (
                            <div>
                              <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[11px] font-bold text-emerald-700">
                                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                                {dur.label}
                              </span>
                              {dur.subLabel && (
                                <div className="mt-0.5 pl-1 text-[10px] font-medium text-slate-400">
                                  {dur.subLabel}
                                </div>
                              )}
                            </div>
                          ) : (
                            <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-100 px-2.5 py-1 text-[11px] font-semibold text-slate-700">
                              {dur.label}
                            </span>
                          )}
                        </td>

                        {/* 4. STATUS */}
                        <td className="whitespace-nowrap px-4 py-3.5">
                          <span
                            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-bold ${statusStyle.pill}`}
                          >
                            <span
                              className={`h-1.5 w-1.5 rounded-full ${statusStyle.dot}`}
                            />
                            {scheduleStatus}
                          </span>
                        </td>

                        {/* 5. LAST REMARK */}
                        <td className="max-w-[280px] px-4 py-3.5">
                          {lead.lastRemark ||
                          lead.isNewPatient ||
                          lead.isScheduled ? (
                            <div>
                              {lead.lastRemark && (
                                <div className="line-clamp-2 font-medium text-slate-800">
                                  {lead.lastRemark}
                                </div>
                              )}
                              <div className="mt-1 flex flex-wrap items-center gap-1">
                                {lead.isNewPatient && (
                                  <span
                                    className={`inline-flex items-center rounded-md border px-1.5 py-0.5 text-[10px] font-semibold ${
                                      lead.isNewPatient === 'Yes'
                                        ? 'border-blue-200 bg-blue-50 text-blue-700'
                                        : 'border-slate-200 bg-slate-100 text-slate-600'
                                    }`}
                                  >
                                    New Patient: {lead.isNewPatient}
                                  </span>
                                )}
                                {lead.isScheduled && (
                                  <span
                                    className={`inline-flex items-center rounded-md border px-1.5 py-0.5 text-[10px] font-semibold ${
                                      lead.isScheduled === 'Yes'
                                        ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                                        : 'border-rose-200 bg-rose-50 text-rose-700'
                                    }`}
                                  >
                                    Scheduled: {lead.isScheduled}
                                  </span>
                                )}
                                {followUpFmt && (
                                  <span className="inline-flex items-center gap-1 rounded-md border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">
                                    <IconCalendar className="h-3 w-3" />
                                    Next: {followUpFmt}
                                  </span>
                                )}
                              </div>
                            </div>
                          ) : (
                            <span className="text-slate-400">No remark yet</span>
                          )}
                        </td>

                        {/* 6. UPDATED */}
                        <td className="whitespace-nowrap px-4 py-3.5 text-[11px] text-slate-600 tabular-nums">
                          {lead.remarkUpdatedAt ? (
                            <span className="inline-flex items-center gap-1 font-medium text-slate-700">
                              <IconClock className="h-3 w-3 text-slate-400" />
                              {formatRemarkUtcTimestamp(lead.remarkUpdatedAt)}
                            </span>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>

                        {/* 7. REMARK & FORM DETAILS ACTION BUTTONS */}
                        <td
                          className="whitespace-nowrap px-5 py-3.5 text-right"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="inline-flex items-center justify-end gap-1.5">
                            {lead.leadSource === 'website_form' && (
                              <button
                                type="button"
                                onClick={() => setFormDetailLead(lead)}
                                className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50/80 px-2.5 py-1.5 text-xs font-semibold text-indigo-700 shadow-sm transition hover:bg-indigo-100"
                              >
                                <IconEye className="h-3.5 w-3.5" />
                                Form Details
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => void toggleRemarksSection(lead)}
                              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
                                isExpanded
                                  ? 'border-blue-300 bg-blue-600 text-white shadow-sm'
                                  : 'border-slate-200 bg-white text-blue-600 shadow-sm hover:border-blue-300 hover:bg-blue-50'
                              }`}
                            >
                              {isExpanded ? '✕ Close' : 'Remarks'}
                            </button>
                          </div>
                        </td>
                      </tr>

                      {/* INLINE EXPANDED REMARKS & FORM DETAILS SECTION */}
                      {isExpanded && (
                        <tr className="bg-slate-50/70">
                          <td colSpan={7} className="p-4 sm:p-5">
                            <div className="rounded-xl border border-slate-200 bg-white shadow-md">
                              {/* Card Header */}
                              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-3.5">
                                <div className="flex flex-wrap items-center gap-2.5">
                                  <h3 className="text-sm font-bold text-slate-900">
                                    {lead.leadSource === 'website_form'
                                      ? 'Complete Form Details & Remarks'
                                      : 'Remarks Section'}
                                  </h3>
                                  <span className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-[11px] font-medium text-slate-600">
                                    {lead.customerName
                                      ? `${lead.customerName} (${lead.phone || `Lead #${lead.id}`})`
                                      : lead.phone || `Lead #${lead.id}`}{' '}
                                    · {lead.dealerName}
                                  </span>
                                </div>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setExpandedLeadId(null);
                                    setRemarkFeedback(null);
                                  }}
                                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-blue-600 transition hover:bg-blue-50"
                                >
                                  ✕ Close
                                </button>
                              </div>

                              {/* Complete Website Form Submission Details Card (for website_form leads) */}
                              {lead.leadSource === 'website_form' && (() => {
                                const formInfo = extractPortalWebsiteFormDetails(lead);
                                return (
                                  <div className="border-b border-slate-100 bg-indigo-50/35 px-5 py-4">
                                    <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                                      <div className="flex flex-wrap items-center gap-2">
                                        <span className="rounded-md bg-indigo-600 px-2 py-0.5 text-[11px] font-bold text-white">
                                          {formInfo.formName}
                                        </span>
                                        {formInfo.formType && (
                                          <span className="rounded-md border border-slate-200 bg-white px-2 py-0.5 font-mono text-[10px] font-semibold text-slate-600">
                                            Type: {formInfo.formType}
                                          </span>
                                        )}
                                        {formInfo.websiteId && (
                                          <span className="rounded-md border border-slate-200 bg-white px-2 py-0.5 font-mono text-[10px] text-slate-500">
                                            {formInfo.websiteId}
                                          </span>
                                        )}
                                      </div>
                                      {formInfo.pageUrl && (
                                        <a
                                          href={formInfo.pageUrl}
                                          target="_blank"
                                          rel="noreferrer"
                                          className="max-w-xs truncate font-mono text-[11px] font-semibold text-blue-600 hover:underline"
                                        >
                                          {formInfo.pageUrl}
                                        </a>
                                      )}
                                    </div>
                                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                                      {formInfo.fields.map((fld, idx) => (
                                        <div
                                          key={`${fld.name}-${idx}`}
                                          className={`rounded-lg border border-slate-200/90 bg-white px-3 py-2 ${
                                            fld.value.length > 70 ||
                                            fld.name.toLowerCase() === 'message'
                                              ? 'sm:col-span-2 lg:col-span-3'
                                              : ''
                                          }`}
                                        >
                                          <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                                            {fld.label}
                                          </div>
                                          <div className="mt-0.5 whitespace-pre-wrap break-words text-xs font-semibold text-slate-900">
                                            {fld.value}
                                          </div>
                                        </div>
                                      ))}
                                    </div>
                                  </div>
                                );
                              })()}

                              {/* Split Two-Column Body */}
                              <div className="grid grid-cols-1 gap-6 p-5 lg:grid-cols-12">
                                {/* Left Column: New Patient (Yes/No) -> Scheduled (Yes/No) -> Follow-Up & Status -> Remark -> Update */}
                                <div className="space-y-4 lg:col-span-6">
                                  {/* 1. New Patient Radio Dots (Yes / No) */}
                                  <div className="rounded-lg border border-slate-200 bg-slate-50/70 px-3.5 py-2.5">
                                    <label className="mb-1.5 block text-xs font-semibold text-slate-700">
                                      New Patient
                                    </label>
                                    <div className="flex items-center gap-6">
                                      <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-semibold text-slate-800">
                                        <input
                                          type="radio"
                                          name={`new-patient-${lead.id}`}
                                          disabled={!canEditLeads || updatingRemark}
                                          checked={newPatientDraft === 'Yes'}
                                          onChange={() =>
                                            setNewPatientDraft('Yes')
                                          }
                                          className="h-4 w-4 cursor-pointer border-slate-300 text-blue-600 focus:ring-blue-500"
                                        />
                                        <span>Yes</span>
                                      </label>
                                      <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-semibold text-slate-800">
                                        <input
                                          type="radio"
                                          name={`new-patient-${lead.id}`}
                                          disabled={!canEditLeads || updatingRemark}
                                          checked={newPatientDraft === 'No'}
                                          onChange={() =>
                                            setNewPatientDraft('No')
                                          }
                                          className="h-4 w-4 cursor-pointer border-slate-300 text-blue-600 focus:ring-blue-500"
                                        />
                                        <span>No</span>
                                      </label>
                                    </div>
                                  </div>

                                  {/* 2. Scheduled Radio Dots (Yes / No) */}
                                  <div className="rounded-lg border border-slate-200 bg-slate-50/70 px-3.5 py-2.5">
                                    <label className="mb-1.5 block text-xs font-semibold text-slate-700">
                                      Scheduled
                                    </label>
                                    <div className="flex items-center gap-6">
                                      <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-semibold text-slate-800">
                                        <input
                                          type="radio"
                                          name={`scheduled-${lead.id}`}
                                          disabled={!canEditLeads || updatingRemark}
                                          checked={scheduledDraft === 'Yes'}
                                          onChange={() =>
                                            setScheduledDraft('Yes')
                                          }
                                          className="h-4 w-4 cursor-pointer border-slate-300 text-blue-600 focus:ring-blue-500"
                                        />
                                        <span>Yes</span>
                                      </label>
                                      <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-semibold text-slate-800">
                                        <input
                                          type="radio"
                                          name={`scheduled-${lead.id}`}
                                          disabled={!canEditLeads || updatingRemark}
                                          checked={scheduledDraft === 'No'}
                                          onChange={() =>
                                            setScheduledDraft('No')
                                          }
                                          className="h-4 w-4 cursor-pointer border-slate-300 text-blue-600 focus:ring-blue-500"
                                        />
                                        <span>No</span>
                                      </label>
                                    </div>
                                  </div>

                                  {/* 3. Remark Message Box */}
                                  <div>
                                    <label className="mb-1.5 block text-xs font-semibold text-slate-700">
                                      Remarks Message
                                    </label>
                                    <textarea
                                      rows={3}
                                      disabled={!canEditLeads || updatingRemark}
                                      value={remarkDraft}
                                      onChange={(e) =>
                                        setRemarkDraft(e.target.value)
                                      }
                                      placeholder="Enter remarks here..."
                                      className="w-full rounded-lg border border-slate-300 bg-white p-3 text-xs text-slate-900 placeholder:text-slate-400 transition focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/15 disabled:bg-slate-100"
                                    />
                                  </div>

                                  <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                                    <div>
                                      {remarkFeedback && (
                                        <span
                                          className={`inline-flex items-center gap-1 text-xs font-semibold ${
                                            remarkFeedback.type === 'success'
                                              ? 'text-emerald-600'
                                              : 'text-rose-600'
                                          }`}
                                        >
                                          {remarkFeedback.type === 'success' && (
                                            <IconCheckCircle className="h-3.5 w-3.5" />
                                          )}
                                          {remarkFeedback.text}
                                        </span>
                                      )}
                                    </div>

                                    {canEditLeads && (
                                      <button
                                        type="button"
                                        disabled={updatingRemark}
                                        onClick={() =>
                                          void handleUpdateRemark(lead)
                                        }
                                        className="rounded-md bg-blue-600 px-5 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-blue-700 disabled:opacity-50"
                                      >
                                        {updatingRemark
                                          ? 'Updating...'
                                          : 'Update'}
                                      </button>
                                    )}
                                  </div>
                                </div>

                                {/* Right Column: All Remarks History Feed (Newest Stacked Above Previous Updates) */}
                                <div className="lg:col-span-6">
                                  <div className="mb-2 flex items-center justify-between">
                                    <span className="text-xs font-semibold text-slate-700">
                                      All Remarks
                                    </span>
                                    {leadRemarks.length > 0 && (
                                      <span className="text-[11px] font-medium text-slate-400">
                                        {leadRemarks.length}{' '}
                                        {leadRemarks.length === 1
                                          ? 'update'
                                          : 'updates (newest on top)'}
                                      </span>
                                    )}
                                  </div>

                                  {remarksLoadingId === lead.id &&
                                  leadRemarks.length === 0 ? (
                                    <div className="animate-pulse space-y-2.5">
                                      <div className="h-24 rounded-lg border border-slate-200 bg-slate-50 p-4" />
                                    </div>
                                  ) : leadRemarks.length === 0 ? (
                                    <div className="flex min-h-[180px] flex-col items-center justify-center rounded-lg border border-dashed border-slate-200 bg-slate-50/60 p-6 text-center">
                                      <div className="text-xs font-semibold text-slate-600">
                                        No remarks recorded yet
                                      </div>
                                      <p className="mt-1 text-[11px] text-slate-400">
                                        Select New Patient (Yes/No), Scheduled (Yes/No), and enter a remark on the left, then click Update.
                                      </p>
                                    </div>
                                  ) : (
                                    <div className="max-h-80 space-y-3 overflow-y-auto pr-1">
                                      {leadRemarks.map((rem, idx) => {
                                        const remFollowUp =
                                          formatFollowUpBadgeDate(
                                            rem.nextFollowUpDate
                                          );
                                        const isLatest = idx === 0;
                                        return (
                                          <div
                                            key={rem.id}
                                            className={`rounded-lg border p-3.5 transition ${
                                              isLatest
                                                ? 'border-emerald-200 bg-emerald-50/35 shadow-sm'
                                                : 'border-slate-200 bg-slate-50/70'
                                            }`}
                                          >
                                            <div className="flex flex-wrap items-center gap-1.5">
                                              {isLatest ? (
                                                <span className="inline-flex items-center rounded-full bg-emerald-600 px-2.5 py-0.5 text-[10px] font-bold text-white">
                                                  Latest
                                                </span>
                                              ) : (
                                                <span className="inline-flex items-center rounded-full border border-slate-200 bg-white px-2 py-0.5 text-[10px] font-semibold text-slate-500">
                                                  Previous #{leadRemarks.length - idx}
                                                </span>
                                              )}

                                              {rem.isNewPatient && (
                                                <span
                                                  className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[10px] font-semibold ${
                                                    rem.isNewPatient === 'Yes'
                                                      ? 'border-blue-200 bg-blue-50 text-blue-700'
                                                      : 'border-slate-200 bg-white text-slate-600'
                                                  }`}
                                                >
                                                  New Patient: {rem.isNewPatient}
                                                </span>
                                              )}

                                              {rem.isScheduled && (
                                                <span
                                                  className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[10px] font-semibold ${
                                                    rem.isScheduled === 'Yes'
                                                      ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                                                      : 'border-rose-200 bg-rose-50 text-rose-700'
                                                  }`}
                                                >
                                                  Scheduled: {rem.isScheduled}
                                                </span>
                                              )}

                                              {remFollowUp && (
                                                <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-[10px] font-semibold text-amber-800">
                                                  <IconCalendar className="h-3 w-3" />
                                                  Follow-up: {remFollowUp}
                                                </span>
                                              )}
                                            </div>

                                            <div className="mt-2 whitespace-pre-wrap text-sm font-medium text-slate-900">
                                              {rem.remark}
                                            </div>

                                            <div className="mt-2.5 flex items-center justify-end">
                                              <span className="inline-flex items-center gap-1 text-[11px] text-slate-400 tabular-nums">
                                                <IconClock className="h-3 w-3" />
                                                {formatRemarkUtcTimestamp(
                                                  rem.createdAt
                                                )}
                                              </span>
                                            </div>
                                          </div>
                                        );
                                      })}
                                    </div>
                                  )}
                                </div>
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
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
            <span className="tabular-nums">{formatNumber(totalCount)}</span> leads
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

      {/* Webhook & Website Lead Intake Setup Guide Popup */}
      <PopupModal
        open={showGuideModal}
        onClose={() => setShowGuideModal(false)}
        title="Real-Time Lead Intake Endpoints"
        subtitle="Connect Google Ads Lead Form Webhooks and first-party website forms directly to MySQL."
        maxWidthClass="max-w-2xl"
        footer={
          <button
            type="button"
            onClick={() => setShowGuideModal(false)}
            className="ml-auto rounded-xl bg-slate-900 px-4 py-2 font-semibold text-white transition hover:bg-slate-800"
          >
            Close Guide
          </button>
        }
      >
        <div className="space-y-5">
          <div className="space-y-2">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-800">
              A. Google Ads Lead Form Webhook (Near-Real-Time + 15m GAQL Backup)
            </h3>
            <p className="text-slate-600">
              In <strong>Google Ads → Lead Form Asset → Webhook Integration</strong>, paste the account URL below and set the matching secret key under{' '}
              <strong>Accounts &amp; Sync → Webhook Key</strong>:
            </p>
            <div className="space-y-2 rounded-xl bg-slate-950 p-4 font-mono text-[11px] text-slate-200">
              {accounts
                .filter((a) => !a.isManagerAccount)
                .map((a) => (
                  <div key={a.id} className="leading-relaxed">
                    <span className="text-slate-400">
                      # {a.accountName} ({a.formattedCustomerId})
                    </span>
                    <br />
                    <span className="text-emerald-400">POST</span>{' '}
                    {typeof window !== 'undefined'
                      ? window.location.origin
                      : ''}
                    /api/google-ads/leads/webhook?accountId={a.id}
                  </div>
                ))}
              {accounts.filter((a) => !a.isManagerAccount).length === 0 && (
                <div>
                  <span className="text-emerald-400">POST</span>{' '}
                  /api/google-ads/leads/webhook?accountId=&lt;ACCOUNT_ID&gt;
                </div>
              )}
            </div>
          </div>

          <div className="space-y-2">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-800">
              B. First-Party Website Form Intake API
            </h3>
            <p className="text-slate-600">
              When a visitor clicks a Google Ad (<code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono">?gclid=...</code>) and submits an inquiry form on a dealership website, send an HTTP POST with your dealership&apos;s{' '}
              <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono">X-Dealer-Api-Key</code>:
            </p>
            <pre className="overflow-x-auto rounded-xl bg-slate-950 p-4 font-mono text-[11px] leading-relaxed text-slate-200">
{`POST /api/google-ads/leads
Headers:
  Content-Type: application/json
  X-Dealer-Api-Key: dlr_<YOUR_DEALERSHIP_KEY>

Body:
{
  "dealerId": 1,
  "customerName": "Alex Rivera",
  "phone": "+15550192834",
  "email": "alex@example.com",
  "vehicle": "New Patient Consultation",
  "gclid": "EAIaIQobChMI...",
  "gbraid": null,
  "wbraid": null,
  "campaignId": "20948172635",
  "campaignSource": "google_cpc",
  "landingPage": "https://clinic.example.com/book?gclid=...",
  "consentGranted": true,
  "adTrackingConsent": true
}`}
            </pre>
          </div>
        </div>
      </PopupModal>

      {/* Complete Website Form Submission Details Popup */}
      <PopupModal
        open={formDetailLead !== null}
        onClose={() => setFormDetailLead(null)}
        title={
          formDetailLead
            ? `Complete Form Submission — ${formDetailLead.customerName || formDetailLead.phone || `Lead #${formDetailLead.id}`}`
            : 'Complete Form Submission Details'
        }
        subtitle={
          formDetailLead
            ? `${formDetailLead.dealerName} • Submitted ${formatLeadWallClockDate(formDetailLead.submittedAt).dateText} ${formatLeadWallClockDate(formDetailLead.submittedAt).timeText}`
            : ''
        }
        maxWidthClass="max-w-2xl"
        footer={
          <div className="flex w-full items-center justify-between">
            {formDetailLead && isDialablePhone(formDetailLead.phone) ? (
              <a
                href={`tel:${formDetailLead.phone}`}
                className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2 text-xs font-bold text-white hover:bg-blue-700"
              >
                <IconPhoneCall className="h-3.5 w-3.5" />
                Call {formDetailLead.customFields?.raw_phone || formDetailLead.phone}
              </a>
            ) : (
              <span />
            )}
            <button
              type="button"
              onClick={() => setFormDetailLead(null)}
              className="rounded-xl border border-slate-200 bg-slate-900 px-4 py-2 text-xs font-semibold text-white transition hover:bg-slate-800"
            >
              Close
            </button>
          </div>
        }
      >
        {formDetailLead && (() => {
          const info = extractPortalWebsiteFormDetails(formDetailLead);
          return (
            <div className="space-y-4 text-xs">
              <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3">
                <span className="rounded-lg bg-indigo-600 px-2.5 py-1 text-[11px] font-bold text-white">
                  {info.formName}
                </span>
                {info.formType && (
                  <span className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-mono text-[11px] font-semibold text-slate-700">
                    Type: {info.formType}
                  </span>
                )}
                {info.websiteId && (
                  <span className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-mono text-[11px] text-slate-600">
                    Site: {info.websiteId}
                  </span>
                )}
                {info.localLeadId && (
                  <span className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-mono text-[11px] text-slate-600">
                    Ref #{info.localLeadId}
                  </span>
                )}
              </div>

              <div>
                <h4 className="mb-2 text-[11px] font-extrabold uppercase tracking-wider text-slate-600">
                  All Submitted Form Fields ({info.fields.length})
                </h4>
                <div className="divide-y divide-slate-100 overflow-hidden rounded-xl border border-slate-200 bg-white">
                  {info.fields.map((fld, idx) => (
                    <div
                      key={`${fld.name}-${idx}`}
                      className="grid grid-cols-1 gap-1 px-4 py-3 sm:grid-cols-12 sm:gap-3"
                    >
                      <div className="sm:col-span-4">
                        <div className="font-bold text-slate-700">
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

              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <div>
                    <span className="text-[11px] text-slate-500">Clinic: </span>
                    <strong className="text-slate-800">
                      {formDetailLead.dealerName}
                    </strong>
                  </div>
                  <div>
                    <span className="text-[11px] text-slate-500">Source: </span>
                    <strong className="text-slate-800">
                      {formDetailLead.campaignSource || 'Website Form'}
                    </strong>
                  </div>
                  {info.pageTitle && (
                    <div className="sm:col-span-2">
                      <span className="text-[11px] text-slate-500">
                        Page Title:{' '}
                      </span>
                      <strong className="text-slate-800">
                        {info.pageTitle}
                      </strong>
                    </div>
                  )}
                  {info.pageUrl && (
                    <div className="sm:col-span-2">
                      <span className="text-[11px] text-slate-500">
                        Submitted URL:{' '}
                      </span>
                      <a
                        href={info.pageUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="break-all font-mono text-[11px] font-semibold text-blue-600 hover:underline"
                      >
                        {info.pageUrl}
                      </a>
                    </div>
                  )}
                </div>
              </div>
            </div>
          );
        })()}
      </PopupModal>
    </div>
  );
}

function formatPortalFieldLabel(rawKey: string): string {
  return rawKey
    .replace(/^field:/i, '')
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function extractPortalWebsiteFormDetails(lead: GoogleAdsLeadRow) {
  const cf = lead.customFields || {};
  const fields: Array<{ label: string; name: string; value: string }> = [];
  const seen = new Set<string>();

  if (cf.form_fields_json) {
    try {
      const parsed = JSON.parse(cf.form_fields_json) as unknown;
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (item && typeof item === 'object') {
            const obj = item as Record<string, unknown>;
            const name = String(obj.name || '').trim();
            const label = String(
              obj.label || formatPortalFieldLabel(name || 'Field')
            ).trim();
            const value = String(obj.value ?? '').trim();
            if (value) {
              fields.push({ label, name: name || label, value });
              if (name) seen.add(name.toLowerCase());
            }
          }
        }
      }
    } catch {
      // Fall back to explicit fields below
    }
  }

  const pushIfMissing = (
    label: string,
    name: string,
    val: string | null | undefined
  ) => {
    const clean = val ? String(val).trim() : '';
    if (!clean || seen.has(name.toLowerCase())) return;
    seen.add(name.toLowerCase());
    fields.push({ label, name, value: clean });
  };

  if (fields.length === 0) {
    pushIfMissing(
      'Patient Name',
      'name',
      lead.customerName || cf.patient_name
    );
    pushIfMissing('Phone Number', 'phone', cf.raw_phone || lead.phone);
    pushIfMissing('Email Address', 'email', lead.email || cf.email);
    pushIfMissing('Subject', 'subject', cf.subject);
    const msgVal = cf.message || lead.notes;
    pushIfMissing(
      'Treatment / Service',
      'service',
      cf.service ||
        (lead.vehicle && lead.vehicle !== msgVal ? lead.vehicle : null)
    );
    pushIfMissing('Preferred Date', 'preferred_date', cf.preferred_date);
    pushIfMissing('Preferred Time', 'preferred_time', cf.preferred_time);
    pushIfMissing('Clinic Location', 'location', cf.clinic_location);
    pushIfMissing('Message', 'message', msgVal);
  }

  const skipMeta = new Set([
    'website_id',
    'website_name',
    'local_lead_id',
    'patient_name',
    'phone',
    'raw_phone',
    'email',
    'treatment',
    'clinic_location',
    'source',
    'form_name',
    'form_id',
    'form_type',
    'form_action',
    'page_url',
    'page_path',
    'page_title',
    'form_fields_json',
    'submitted_fields_json',
    'gclid',
    'gbraid',
    'wbraid',
    'utm_source',
    'utm_medium',
    'utm_campaign',
    'utm_term',
  ]);

  for (const [k, v] of Object.entries(cf)) {
    const cleanKey = k.replace(/^field:/i, '');
    const low = cleanKey.toLowerCase();
    if (skipMeta.has(k.toLowerCase()) || seen.has(low)) continue;
    const sv = v ? String(v).trim() : '';
    if (sv) {
      seen.add(low);
      fields.push({
        label: formatPortalFieldLabel(cleanKey),
        name: cleanKey,
        value: sv,
      });
    }
  }

  return {
    formName:
      cf.form_name ||
      lead.leadFormName?.replace(/\s*\(Website Webhook\)$/i, '') ||
      'Website Enquiry Form',
    formType: cf.form_type || null,
    websiteId: cf.website_id || null,
    localLeadId: cf.local_lead_id || null,
    pageUrl: cf.page_url || lead.landingPage || null,
    pageTitle: cf.page_title || null,
    fields,
  };
}
