'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { useDashboard } from '@/components/layout/DashboardContext';
import {
  IconAlertTriangle,
  IconBuilding,
  IconCalendar,
  IconCheckCircle,
  IconChevronLeft,
  IconChevronRight,
  IconClock,
  IconEye,
  IconKey,
  IconLeads,
  IconLock,
  IconPhoneCall,
  IconPlus,
  IconRefresh,
  IconSearch,
} from '@/components/ui/Icons';
import { PopupModal } from '@/components/ui/PopupModal';
import { WebsiteFormReportsView } from '@/components/webhooks/WebsiteFormReportsView';
import { formatNumber } from '@/lib/format';
import type {
  CentralWebhookLeadItem,
  DentalClinicOption,
  FieldMappingConfig,
  RegisteredWebsitePublic,
  WebhookDashboardStats,
  WebhookLogItem,
} from '@/types/webhooks';

const AVAILABLE_WEBHOOK_EVENTS = [
  { key: 'new_lead', label: 'new_lead (Standard Lead Submission)' },
  { key: 'appointment_request', label: 'appointment_request (Dental Appointment)' },
  { key: 'consultation_lead', label: 'consultation_lead (Implant / Ortho Consult)' },
  { key: 'callback_request', label: 'callback_request (Quick Callback Form)' },
];

type ActiveTab = 'websites' | 'logs' | 'leads';

interface IssuedCredentialsState {
  websiteName: string;
  websiteId: string;
  apiKey: string;
  webhookUrl: string;
}

export default function DentalWebhooksManagementPage() {
  const { user, dealers } = useDashboard();
  const isSuperAdmin = user.role === 'super_admin';
  const isDentalPortalUser =
    isSuperAdmin ||
    dealers.some(
      (d) =>
        (d.brand || '').toLowerCase().includes('dental') ||
        (d.dealerName || '').toLowerCase().includes('dental') ||
        (d.dealerName || '').toLowerCase().includes('smile') ||
        Boolean(d.websiteDomain)
    );

  const [activeTab, setActiveTab] = useState<ActiveTab>('websites');
  const [webhookEndpointUrl, setWebhookEndpointUrl] = useState<string>('');
  const [websites, setWebsites] = useState<RegisteredWebsitePublic[]>([]);
  const [dentalClinics, setDentalClinics] = useState<DentalClinicOption[]>([]);
  const [stats, setStats] = useState<WebhookDashboardStats | null>(null);

  // Logs state & filters
  const [logs, setLogs] = useState<WebhookLogItem[]>([]);
  const [logPage, setLogPage] = useState(1);
  const [logTotalPages, setLogTotalPages] = useState(1);
  const [logTotalCount, setLogTotalCount] = useState(0);
  const [logWebsiteFilter, setLogWebsiteFilter] = useState('ALL');
  const [logEventFilter, setLogEventFilter] = useState('all');
  const [logStatusFilter, setLogStatusFilter] = useState('all');
  const [logStartDate, setLogStartDate] = useState('');
  const [logEndDate, setLogEndDate] = useState('');

  // Central Received Leads state & filters
  const [centralLeads, setCentralLeads] = useState<CentralWebhookLeadItem[]>([]);
  const [leadsPage, setLeadsPage] = useState(1);
  const [leadsTotalPages, setLeadsTotalPages] = useState(1);
  const [leadsTotalCount, setLeadsTotalCount] = useState(0);
  const [leadsWebsiteFilter, setLeadsWebsiteFilter] = useState('ALL');
  const [leadsSearch, setLeadsSearch] = useState('');
  const [leadsStartDate, setLeadsStartDate] = useState('');
  const [leadsEndDate, setLeadsEndDate] = useState('');

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [banner, setBanner] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const [copiedLabel, setCopiedLabel] = useState<string | null>(null);

  // Add / Edit Website Popup state
  const [showWebsiteFormModal, setShowWebsiteFormModal] = useState(false);
  const [editingWebsite, setEditingWebsite] =
    useState<RegisteredWebsitePublic | null>(null);
  const [formWebsiteName, setFormWebsiteName] = useState('');
  const [formWebsiteId, setFormWebsiteId] = useState('');
  const [formWebsiteUrl, setFormWebsiteUrl] = useState('');
  const [formDealerId, setFormDealerId] = useState('');
  const [formFramework, setFormFramework] = useState('Next.js');
  const [formDatabaseType, setFormDatabaseType] = useState('MySQL');
  const [formStatus, setFormStatus] = useState<'active' | 'inactive'>('active');
  const [formEvents, setFormEvents] = useState<string[]>(['new_lead']);
  const [showMappingEditor, setShowMappingEditor] = useState(false);
  const [formMapping, setFormMapping] = useState<FieldMappingConfig>({});
  const [formSaving, setFormSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // One-time Issued API Key Popup
  const [issuedCreds, setIssuedCreds] =
    useState<IssuedCredentialsState | null>(null);

  // Website Details & Integration Instructions Popup
  const [detailModalOpen, setDetailModalOpen] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [selectedWebsiteDetail, setSelectedWebsiteDetail] = useState<{
    website: RegisteredWebsitePublic;
    recentLogs: WebhookLogItem[];
    recentLeads: CentralWebhookLeadItem[];
  } | null>(null);

  // Payload Inspector Popup
  const [inspectedLog, setInspectedLog] = useState<WebhookLogItem | null>(null);
  const [inspectedLead, setInspectedLead] =
    useState<CentralWebhookLeadItem | null>(null);
  const [retryingLogId, setRetryingLogId] = useState<number | null>(null);

  function copyToClipboard(text: string, label: string) {
    if (!text) return;
    void navigator.clipboard.writeText(text);
    setCopiedLabel(label);
    window.setTimeout(() => setCopiedLabel(null), 2000);
  }

  const loadWebsites = useCallback(async () => {
    const res = await fetch('/api/webhooks/websites', { cache: 'no-store' });
    const json = await res.json();
    if (!res.ok || !json.success) {
      throw new Error(
        json?.error?.message || 'Failed to load registered dental websites.'
      );
    }
    setWebsites(json.websites || []);
    setDentalClinics(json.dentalClinics || []);
    if (json.webhookEndpointUrl) {
      setWebhookEndpointUrl(json.webhookEndpointUrl);
    }
  }, []);

  const loadLogsAndStats = useCallback(async () => {
    const params = new URLSearchParams({
      page: String(logPage),
      pageSize: '20',
    });
    if (logWebsiteFilter !== 'ALL') params.set('websiteId', logWebsiteFilter);
    if (logEventFilter !== 'all') params.set('eventType', logEventFilter);
    if (logStatusFilter !== 'all') params.set('status', logStatusFilter);
    if (logStartDate) params.set('startDate', logStartDate);
    if (logEndDate) params.set('endDate', logEndDate);

    const res = await fetch(`/api/webhooks/logs?${params.toString()}`, {
      cache: 'no-store',
    });
    const json = await res.json();
    if (!res.ok || !json.success) {
      throw new Error(
        json?.error?.message || 'Failed to load webhook delivery logs.'
      );
    }
    setStats(json.stats || null);
    setLogs(json.logs || []);
    setLogTotalPages(json.pagination?.totalPages || 1);
    setLogTotalCount(json.pagination?.total || 0);
  }, [
    logPage,
    logWebsiteFilter,
    logEventFilter,
    logStatusFilter,
    logStartDate,
    logEndDate,
  ]);

  const loadCentralLeads = useCallback(async () => {
    const params = new URLSearchParams({
      page: String(leadsPage),
      pageSize: '20',
    });
    if (leadsWebsiteFilter !== 'ALL') {
      params.set('websiteId', leadsWebsiteFilter);
    }
    if (leadsSearch.trim()) params.set('search', leadsSearch.trim());
    if (leadsStartDate) params.set('startDate', leadsStartDate);
    if (leadsEndDate) params.set('endDate', leadsEndDate);

    const res = await fetch(`/api/webhooks/leads?${params.toString()}`, {
      cache: 'no-store',
    });
    const json = await res.json();
    if (!res.ok || !json.success) {
      throw new Error(
        json?.error?.message || 'Failed to load central dental leads.'
      );
    }
    setCentralLeads(json.leads || []);
    setLeadsTotalPages(json.pagination?.totalPages || 1);
    setLeadsTotalCount(json.pagination?.total || 0);
  }, [
    leadsPage,
    leadsWebsiteFilter,
    leadsSearch,
    leadsStartDate,
    leadsEndDate,
  ]);

  const refreshAll = useCallback(
    async (isManual = false) => {
      if (!isSuperAdmin) return;
      if (isManual) setRefreshing(true);
      try {
        await Promise.all([
          loadWebsites(),
          loadLogsAndStats(),
          loadCentralLeads(),
        ]);
      } catch (err) {
        setBanner({
          type: 'error',
          text:
            err instanceof Error
              ? err.message
              : 'Failed to load webhook management data.',
        });
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [isSuperAdmin, loadWebsites, loadLogsAndStats, loadCentralLeads]
  );

  useEffect(() => {
    void refreshAll(false);
  }, [refreshAll]);

  function suggestWebsiteIdFromName(name: string): string {
    return name
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 48);
  }

  function openCreateWebsiteModal() {
    setEditingWebsite(null);
    setFormWebsiteName('');
    setFormWebsiteId('');
    setFormWebsiteUrl('');
    setFormDealerId('');
    setFormFramework('Next.js');
    setFormDatabaseType('MySQL');
    setFormStatus('active');
    setFormEvents(['new_lead']);
    setFormMapping({});
    setShowMappingEditor(false);
    setFormError(null);
    setShowWebsiteFormModal(true);
  }

  function openEditWebsiteModal(site: RegisteredWebsitePublic) {
    setEditingWebsite(site);
    setFormWebsiteName(site.websiteName);
    setFormWebsiteId(site.websiteId);
    setFormWebsiteUrl(site.websiteUrl);
    setFormDealerId(site.dealerId ? String(site.dealerId) : '');
    setFormFramework(site.framework);
    setFormDatabaseType(site.databaseType);
    setFormStatus(site.status);
    setFormEvents(
      site.supportedEvents.length > 0 ? site.supportedEvents : ['new_lead']
    );
    setFormMapping(site.fieldMapping || {});
    setShowMappingEditor(Boolean(site.fieldMapping));
    setFormError(null);
    setShowWebsiteFormModal(true);
  }

  async function handleSaveWebsite(e: React.FormEvent) {
    e.preventDefault();
    setFormSaving(true);
    setFormError(null);

    try {
      const payload = {
        websiteName: formWebsiteName.trim(),
        websiteId: formWebsiteId.trim() || undefined,
        websiteUrl: formWebsiteUrl.trim(),
        dealerId: formDealerId ? Number(formDealerId) : null,
        framework: formFramework.trim() || 'Next.js',
        databaseType: formDatabaseType.trim() || 'MySQL',
        status: formStatus,
        supportedEvents: formEvents.length > 0 ? formEvents : ['new_lead'],
        fieldMapping: showMappingEditor ? formMapping : null,
      };

      const url = editingWebsite
        ? `/api/webhooks/websites/${editingWebsite.id}`
        : '/api/webhooks/websites';
      const method = editingWebsite ? 'PATCH' : 'POST';

      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        setFormError(
          json?.error?.message || 'Unable to save dental website configuration.'
        );
        return;
      }

      setShowWebsiteFormModal(false);
      await refreshAll(false);

      if (!editingWebsite && json.issuedCredentials) {
        setIssuedCreds({
          websiteName: formWebsiteName.trim(),
          websiteId: json.issuedCredentials.websiteId,
          apiKey: json.issuedCredentials.apiKey,
          webhookUrl: json.issuedCredentials.webhookUrl,
        });
      } else {
        setBanner({
          type: 'success',
          text: `Updated "${formWebsiteName.trim()}" configuration.`,
        });
      }
    } catch {
      setFormError('Network error while saving dental website.');
    } finally {
      setFormSaving(false);
    }
  }

  async function handleToggleWebsiteStatus(site: RegisteredWebsitePublic) {
    const nextStatus = site.status === 'active' ? 'inactive' : 'active';
    try {
      const res = await fetch(`/api/webhooks/websites/${site.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: nextStatus }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        setBanner({
          type: 'error',
          text: json?.error?.message || 'Failed to update website status.',
        });
        return;
      }
      setBanner({
        type: 'success',
        text: `${site.websiteName} (${site.websiteId}) is now ${nextStatus.toUpperCase()}.`,
      });
      await refreshAll(false);
    } catch {
      setBanner({
        type: 'error',
        text: 'Network error toggling website status.',
      });
    }
  }

  async function handleConnectAllDentalSites() {
    setRefreshing(true);
    try {
      const res = await fetch('/api/webhooks/websites', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'connect_all_dental' }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        setBanner({
          type: 'error',
          text:
            json?.error?.message ||
            'Failed to connect dental clinic websites.',
        });
        return;
      }
      setBanner({
        type: 'success',
        text: json.message || 'All dental clinic websites are connected.',
      });
      await refreshAll(false);
    } catch {
      setBanner({
        type: 'error',
        text: 'Network error connecting dental clinic websites.',
      });
    } finally {
      setRefreshing(false);
    }
  }

  async function handleRevealApiKey(site: RegisteredWebsitePublic) {
    try {
      const res = await fetch(`/api/webhooks/websites/${site.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'reveal_key' }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        setBanner({
          type: 'error',
          text: json?.error?.message || 'Unable to retrieve API key.',
        });
        return;
      }
      if (json.issuedCredentials) {
        setIssuedCreds({
          websiteName: site.websiteName,
          websiteId: json.issuedCredentials.websiteId,
          apiKey: json.issuedCredentials.apiKey,
          webhookUrl: json.issuedCredentials.webhookUrl,
        });
      }
    } catch {
      setBanner({
        type: 'error',
        text: 'Network error retrieving website API key.',
      });
    }
  }

  async function handleRegenerateApiKey(site: RegisteredWebsitePublic) {
    const confirmed = window.confirm(
      `Regenerate API key for "${site.websiteName}" (${site.websiteId})?\n\nThe previous key will stop working immediately until you update WEBHOOK_API_KEY in the dental website's Next.js .env.local file.`
    );
    if (!confirmed) return;

    try {
      const res = await fetch(`/api/webhooks/websites/${site.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'regenerate_key' }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        setBanner({
          type: 'error',
          text: json?.error?.message || 'Failed to regenerate API key.',
        });
        return;
      }

      await refreshAll(false);
      if (json.issuedCredentials) {
        setIssuedCreds({
          websiteName: site.websiteName,
          websiteId: json.issuedCredentials.websiteId,
          apiKey: json.issuedCredentials.apiKey,
          webhookUrl: json.issuedCredentials.webhookUrl,
        });
      }
    } catch {
      setBanner({
        type: 'error',
        text: 'Network error regenerating API key.',
      });
    }
  }

  async function openWebsiteDetailsModal(site: RegisteredWebsitePublic) {
    setDetailModalOpen(true);
    setDetailLoading(true);
    setSelectedWebsiteDetail(null);
    try {
      const res = await fetch(`/api/webhooks/websites/${site.id}`, {
        cache: 'no-store',
      });
      const json = await res.json();
      if (res.ok && json.success) {
        setSelectedWebsiteDetail({
          website: json.website,
          recentLogs: json.recentLogs || [],
          recentLeads: json.recentLeads || [],
        });
      }
    } finally {
      setDetailLoading(false);
    }
  }

  async function handleManualRetry(logItem: WebhookLogItem) {
    setRetryingLogId(logItem.id);
    try {
      const res = await fetch('/api/webhooks/retry', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          logId: logItem.id,
          eventRowId: logItem.eventRowId || undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        setBanner({
          type: 'error',
          text: json?.error?.message || 'Manual retry failed.',
        });
        return;
      }
      setBanner({
        type: 'success',
        text: json.message || 'Webhook event retried successfully.',
      });
      await refreshAll(false);
    } catch {
      setBanner({
        type: 'error',
        text: 'Network error during manual webhook retry.',
      });
    } finally {
      setRetryingLogId(null);
    }
  }

  if (!isDentalPortalUser) {
    return (
      <div className="rounded-2xl border border-amber-200 bg-amber-50 p-6 text-sm text-amber-900">
        <div className="flex items-center gap-2 font-bold">
          <IconLock className="h-4 w-4 text-amber-600" />
          Dental Clinic Account Required
        </div>
        <p className="mt-1 text-xs text-amber-800">
          Central Website Webhook Integration is enabled exclusively for dental clinic accounts.
        </p>
      </div>
    );
  }

  // Client view: hide Dental Websites & Webhook Logs administration, show only Website Form Reports
  if (!isSuperAdmin) {
    return <WebsiteFormReportsView />;
  }

  const effectiveEndpoint =
    webhookEndpointUrl ||
    'https://google-leads-ak4z.vercel.app/api/webhooks/receive';

  return (
    <div className="space-y-6 animate-fade-in">
      {/* Page Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-start gap-3.5">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-blue-600 to-indigo-600 text-white shadow-md">
            <IconKey className="h-5 w-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl font-extrabold tracking-tight text-slate-900 sm:text-2xl">
                Central Dental Webhook Integration
              </h1>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-[11px] font-bold text-emerald-700">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                Dental Sites Only
              </span>
              <span className="inline-flex items-center gap-1 rounded-full border border-blue-200 bg-blue-50 px-2.5 py-0.5 text-[11px] font-semibold text-blue-700">
                <IconClock className="h-3 w-3" />
                Asia/Kolkata (IST)
              </span>
            </div>
            <p className="mt-1 text-xs text-slate-500 sm:text-sm">
              Receive real-time patient leads from external Next.js dental clinic websites through one authenticated Next.js webhook endpoint, and sync them automatically to linked clinic portals.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => void refreshAll(true)}
            disabled={refreshing}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-xs font-semibold text-slate-700 shadow-sm transition hover:bg-slate-50 disabled:opacity-50"
          >
            <IconRefresh
              className={`h-3.5 w-3.5 text-blue-600 ${refreshing ? 'animate-spin' : ''}`}
            />
            <span>Refresh</span>
          </button>

          {isSuperAdmin && (
            <>
              <button
                type="button"
                onClick={() => void handleConnectAllDentalSites()}
                disabled={refreshing}
                className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-bold text-emerald-800 shadow-sm transition hover:bg-emerald-100 disabled:opacity-50"
              >
                <IconCheckCircle className="h-3.5 w-3.5 text-emerald-600" />
                <span>Connect All Dental Sites</span>
              </button>

              <button
                type="button"
                onClick={openCreateWebsiteModal}
                className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 px-4 py-2.5 text-xs font-bold text-white shadow-glow-blue transition hover:from-blue-500 hover:to-indigo-500"
              >
                <IconPlus className="h-3.5 w-3.5" />
                <span>Register Dental Website</span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* Central Webhook Endpoint Strip */}
      <div className="flex flex-col gap-3 rounded-2xl border border-slate-200/90 bg-[#0B1120] p-4 text-white shadow-elevated sm:flex-row sm:items-center sm:justify-between sm:px-5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2 text-[11px] font-bold uppercase tracking-wider text-blue-300">
            <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300 ring-1 ring-emerald-400/30">
              POST
            </span>
            <span>Central Webhook Receiver Endpoint</span>
          </div>
          <div className="mt-1 truncate font-mono text-xs text-slate-100 sm:text-sm">
            {effectiveEndpoint}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={() => copyToClipboard(effectiveEndpoint, 'endpoint')}
            className="rounded-xl border border-white/15 bg-white/10 px-3.5 py-2 text-xs font-bold text-white transition hover:bg-white/20"
          >
            {copiedLabel === 'endpoint' ? '✓ Copied URL' : 'Copy Webhook URL'}
          </button>
        </div>
      </div>

      {/* Feedback Banner */}
      {banner && (
        <div
          className={`flex items-center justify-between gap-3 rounded-2xl border px-4 py-3 text-xs font-medium ${banner.type === 'success'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
              : 'border-rose-200 bg-rose-50 text-rose-900'
            }`}
        >
          <div className="flex items-center gap-2">
            {banner.type === 'success' ? (
              <IconCheckCircle className="h-4 w-4 shrink-0 text-emerald-600" />
            ) : (
              <IconAlertTriangle className="h-4 w-4 shrink-0 text-rose-600" />
            )}
            <span>{banner.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="rounded-lg px-2 py-0.5 font-bold hover:bg-black/5"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Section 9: Dashboard Statistics Grid */}
      <div className="grid grid-cols-2 gap-3.5 sm:grid-cols-4 lg:grid-cols-7">
        <StatCard
          label="Registered Sites"
          value={formatNumber(stats?.totalWebsites ?? websites.length)}
          sub="Dental websites"
          tone="blue"
        />
        <StatCard
          label="Active Websites"
          value={formatNumber(
            stats?.activeWebsites ??
            websites.filter((w) => w.status === 'active').length
          )}
          sub="Accepting webhooks"
          tone="emerald"
        />
        <StatCard
          label="Total Webhooks"
          value={formatNumber(stats?.totalWebhooksReceived ?? 0)}
          sub="All deliveries"
          tone="indigo"
        />
        <StatCard
          label="Successful"
          value={formatNumber(stats?.successfulWebhooks ?? 0)}
          sub="201 & idempotent 200"
          tone="emerald"
        />
        <StatCard
          label="Failed / Rejected"
          value={formatNumber(stats?.failedWebhooks ?? 0)}
          sub="4xx / 5xx errors"
          tone="rose"
        />
        <StatCard
          label="Pending Queue"
          value={formatNumber(stats?.pendingWebhooks ?? 0)}
          sub="Awaiting retry"
          tone="amber"
        />
        <div className="col-span-2 rounded-2xl border border-slate-200/80 bg-white p-3.5 shadow-card sm:col-span-2 lg:col-span-1">
          <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
            Last Received Event
          </div>
          {stats?.lastReceivedEvent ? (
            <div className="mt-1.5">
              <div className="truncate text-xs font-extrabold text-slate-900">
                {stats.lastReceivedEvent.websiteId}
              </div>
              <div className="mt-0.5 truncate text-[10px] font-medium text-slate-500">
                {stats.lastReceivedEvent.receivedAtIst}
              </div>
            </div>
          ) : (
            <div className="mt-2 text-xs font-semibold text-slate-400">
              No events yet
            </div>
          )}
        </div>
      </div>

      {/* Navigation Tabs */}
      <div className="flex flex-wrap items-center gap-1.5 rounded-2xl border border-slate-200/80 bg-white p-1.5 shadow-card sm:inline-flex">
        <button
          type="button"
          onClick={() => setActiveTab('websites')}
          className={`inline-flex flex-1 items-center justify-center gap-2 rounded-xl px-3.5 py-2 text-xs font-bold transition sm:flex-none ${activeTab === 'websites'
              ? 'bg-slate-900 text-white shadow-sm'
              : 'text-slate-600 hover:bg-slate-100/80 hover:text-slate-900'
            }`}
        >
          <span>Dental Websites</span>
          <span
            className={`rounded-full px-2 py-0.5 text-[10px] font-bold tabular-nums ${activeTab === 'websites'
                ? 'bg-white/20 text-white'
                : 'bg-slate-100 text-slate-600'
              }`}
          >
            {websites.length}
          </span>
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('logs')}
          className={`inline-flex flex-1 items-center justify-center gap-2 rounded-xl px-3.5 py-2 text-xs font-bold transition sm:flex-none ${activeTab === 'logs'
              ? 'bg-slate-900 text-white shadow-sm'
              : 'text-slate-600 hover:bg-slate-100/80 hover:text-slate-900'
            }`}
        >
          <span>Webhook Logs</span>
          <span
            className={`rounded-full px-2 py-0.5 text-[10px] font-bold tabular-nums ${activeTab === 'logs'
                ? 'bg-white/20 text-white'
                : 'bg-slate-100 text-slate-600'
              }`}
          >
            {formatNumber(logTotalCount)}
          </span>
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('leads')}
          className={`inline-flex flex-1 items-center justify-center gap-2 rounded-xl px-3.5 py-2 text-xs font-bold transition sm:flex-none ${activeTab === 'leads'
              ? 'bg-slate-900 text-white shadow-sm'
              : 'text-slate-600 hover:bg-slate-100/80 hover:text-slate-900'
            }`}
        >
          <span>All Form Reports</span>
          <span
            className={`rounded-full px-2 py-0.5 text-[10px] font-bold tabular-nums ${activeTab === 'leads'
                ? 'bg-white/20 text-white'
                : 'bg-emerald-50 text-emerald-700'
              }`}
          >
            {formatNumber(stats?.totalLeadsReceived ?? leadsTotalCount)}
          </span>
        </button>
      </div>

      {/* =================================================================== */}
      {/* TAB 1: REGISTERED DENTAL WEBSITES                                   */}
      {/* =================================================================== */}
      {activeTab === 'websites' && (
        <div className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-card">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200/80 bg-slate-50/90 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                  <th className="px-5 py-3.5">Dental Website</th>
                  <th className="px-4 py-3.5">Website ID</th>
                  <th className="px-4 py-3.5">Stack &amp; API Key</th>
                  <th className="px-4 py-3.5">Status</th>
                  <th className="px-4 py-3.5 text-right">Leads Received</th>
                  <th className="px-4 py-3.5">Last Sync (IST)</th>
                  <th className="px-5 py-3.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loading ? (
                  <tr>
                    <td colSpan={7} className="px-5 py-12 text-center text-slate-400">
                      Loading dental website integrations...
                    </td>
                  </tr>
                ) : websites.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-5 py-14 text-center">
                      <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-2xl bg-blue-50 text-blue-600">
                        <IconKey className="h-5 w-5" />
                      </div>
                      <div className="mt-3 text-sm font-bold text-slate-800">
                        No Dental Websites Registered Yet
                      </div>
                      <p className="mx-auto mt-1 max-w-md text-xs text-slate-500">
                        Click <strong>Register Dental Website</strong> above to generate a unique{' '}
                        <code className="font-mono">WEBSITE_ID</code> and{' '}
                        <code className="font-mono">WEBHOOK_API_KEY</code> for your first Next.js dental clinic website.
                      </p>
                    </td>
                  </tr>
                ) : (
                  websites.map((site) => (
                    <tr
                      key={site.id}
                      onClick={() => void openWebsiteDetailsModal(site)}
                      className="cursor-pointer transition-colors hover:bg-slate-50/80"
                    >
                      <td className="px-5 py-3.5">
                        <div className="font-bold text-slate-900">
                          {site.websiteName}
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
                          <span className="max-w-[220px] truncate text-blue-600">
                            {site.websiteUrl}
                          </span>
                          {site.dealerName && (
                            <>
                              <span>•</span>
                              <span className="inline-flex items-center gap-1 font-medium text-slate-600">
                                <IconBuilding className="h-3 w-3 text-slate-400" />
                                {site.dealerName}
                              </span>
                            </>
                          )}
                        </div>
                      </td>

                      <td className="whitespace-nowrap px-4 py-3.5">
                        <span className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 font-mono text-[11px] font-bold text-slate-800">
                          {site.websiteId}
                        </span>
                      </td>

                      <td className="whitespace-nowrap px-4 py-3.5">
                        <div className="font-semibold text-slate-700">
                          {site.framework} · {site.databaseType}
                        </div>
                        <div className="mt-0.5 font-mono text-[10px] text-slate-400">
                          Key: {site.apiKeyMasked}
                        </div>
                      </td>

                      <td className="whitespace-nowrap px-4 py-3.5">
                        <span
                          className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[10px] font-bold uppercase ${site.status === 'active'
                              ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                              : 'border-slate-200 bg-slate-100 text-slate-600'
                            }`}
                        >
                          <span
                            className={`h-1.5 w-1.5 rounded-full ${site.status === 'active'
                                ? 'bg-emerald-500'
                                : 'bg-slate-400'
                              }`}
                          />
                          {site.status}
                        </span>
                      </td>

                      <td className="whitespace-nowrap px-4 py-3.5 text-right tabular-nums">
                        <div className="text-sm font-extrabold text-slate-900">
                          {formatNumber(site.totalLeadsReceived)}
                        </div>
                        <div className="text-[10px] text-slate-400">
                          {site.successfulWebhooks} ok · {site.failedWebhooks} err
                        </div>
                      </td>

                      <td className="whitespace-nowrap px-4 py-3.5 text-[11px] text-slate-600 tabular-nums">
                        {site.lastWebhookReceivedIst || (
                          <span className="text-slate-400">Awaiting first lead</span>
                        )}
                      </td>

                      <td
                        className="whitespace-nowrap px-5 py-3.5 text-right"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                          {isSuperAdmin && (
                            <button
                              type="button"
                              onClick={() => void handleRevealApiKey(site)}
                              className="rounded-lg border border-emerald-200 bg-emerald-50/80 px-2.5 py-1 text-[11px] font-bold text-emerald-800 transition hover:bg-emerald-100"
                            >
                              Get Key / .env
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => void openWebsiteDetailsModal(site)}
                            className="rounded-lg border border-blue-200 bg-blue-50/70 px-2.5 py-1 text-[11px] font-bold text-blue-700 transition hover:bg-blue-100"
                          >
                            Setup &amp; Details
                          </button>
                          {isSuperAdmin && (
                            <>
                              <button
                                type="button"
                                onClick={() => openEditWebsiteModal(site)}
                                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 transition hover:bg-slate-50"
                              >
                                Edit
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleRegenerateApiKey(site)}
                                className="rounded-lg border border-amber-200 bg-amber-50/70 px-2.5 py-1 text-[11px] font-semibold text-amber-800 transition hover:bg-amber-100"
                              >
                                Rotate Key
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleToggleWebsiteStatus(site)}
                                className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition ${site.status === 'active'
                                    ? 'border-rose-200 bg-white text-rose-700 hover:bg-rose-50'
                                    : 'border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                                  }`}
                              >
                                {site.status === 'active'
                                  ? 'Deactivate'
                                  : 'Activate'}
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* =================================================================== */}
      {/* TAB 2: WEBHOOK LOGS & PAYLOAD MONITORING                            */}
      {/* =================================================================== */}
      {activeTab === 'logs' && (
        <div className="space-y-4">
          {/* Logs Filter Bar */}
          <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-slate-200/80 bg-white p-4 shadow-card">
            <select
              value={logWebsiteFilter}
              onChange={(e) => {
                setLogWebsiteFilter(e.target.value);
                setLogPage(1);
              }}
              aria-label="Filter logs by website"
              className="rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2 text-xs font-semibold text-slate-800 focus:border-blue-500 focus:bg-white focus:outline-none"
            >
              <option value="ALL">All Dental Websites</option>
              {websites.map((w) => (
                <option key={w.websiteId} value={w.websiteId}>
                  {w.websiteName} ({w.websiteId})
                </option>
              ))}
            </select>

            <select
              value={logEventFilter}
              onChange={(e) => {
                setLogEventFilter(e.target.value);
                setLogPage(1);
              }}
              aria-label="Filter logs by event type"
              className="rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2 text-xs font-semibold text-slate-800 focus:border-blue-500 focus:bg-white focus:outline-none"
            >
              <option value="all">All Event Types</option>
              {AVAILABLE_WEBHOOK_EVENTS.map((ev) => (
                <option key={ev.key} value={ev.key}>
                  {ev.key}
                </option>
              ))}
            </select>

            <select
              value={logStatusFilter}
              onChange={(e) => {
                setLogStatusFilter(e.target.value);
                setLogPage(1);
              }}
              aria-label="Filter logs by status"
              className="rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2 text-xs font-semibold text-slate-800 focus:border-blue-500 focus:bg-white focus:outline-none"
            >
              <option value="all">All Statuses</option>
              <option value="success">Successful (201 / 200)</option>
              <option value="failed">Failed &amp; Rejected</option>
              <option value="duplicate">Duplicates Only</option>
              <option value="retried">Manual Retries</option>
            </select>

            <div className="flex items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-1.5 text-xs">
              <IconCalendar className="h-3.5 w-3.5 text-slate-400" />
              <input
                type="date"
                value={logStartDate}
                onChange={(e) => {
                  setLogStartDate(e.target.value);
                  setLogPage(1);
                }}
                aria-label="Log start date (IST)"
                className="bg-transparent font-medium text-slate-700 focus:outline-none"
              />
              <span className="text-slate-400">→</span>
              <input
                type="date"
                value={logEndDate}
                onChange={(e) => {
                  setLogEndDate(e.target.value);
                  setLogPage(1);
                }}
                aria-label="Log end date (IST)"
                className="bg-transparent font-medium text-slate-700 focus:outline-none"
              />
            </div>

            {(logWebsiteFilter !== 'ALL' ||
              logEventFilter !== 'all' ||
              logStatusFilter !== 'all' ||
              logStartDate ||
              logEndDate) && (
                <button
                  type="button"
                  onClick={() => {
                    setLogWebsiteFilter('ALL');
                    setLogEventFilter('all');
                    setLogStatusFilter('all');
                    setLogStartDate('');
                    setLogEndDate('');
                    setLogPage(1);
                  }}
                  className="rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50"
                >
                  Reset Filters
                </button>
              )}
          </div>

          <div className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-card">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200/80 bg-slate-50/90 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    <th className="px-5 py-3.5">Received (IST)</th>
                    <th className="px-4 py-3.5">Website</th>
                    <th className="px-4 py-3.5">Event ID &amp; Type</th>
                    <th className="px-4 py-3.5">Delivery Status</th>
                    <th className="px-4 py-3.5">HTTP / Latency</th>
                    <th className="px-4 py-3.5">Error / Notes</th>
                    <th className="px-5 py-3.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {logs.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-5 py-14 text-center text-slate-400">
                        No webhook delivery logs match the selected filters.
                      </td>
                    </tr>
                  ) : (
                    logs.map((lg) => (
                      <tr key={lg.id} className="hover:bg-slate-50/80">
                        <td className="whitespace-nowrap px-5 py-3.5 text-[11px] font-medium text-slate-700 tabular-nums">
                          {lg.createdAtIst}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3.5">
                          <div className="font-bold text-slate-900">
                            {lg.websiteName || lg.websiteId}
                          </div>
                          <div className="font-mono text-[10px] text-slate-400">
                            {lg.websiteId}
                          </div>
                        </td>
                        <td className="px-4 py-3.5">
                          <div className="max-w-[200px] truncate font-mono text-[11px] font-semibold text-slate-800">
                            {lg.eventId || '—'}
                          </div>
                          <div className="text-[10px] font-semibold uppercase text-blue-600">
                            {lg.eventType || 'new_lead'}
                          </div>
                        </td>
                        <td className="whitespace-nowrap px-4 py-3.5">
                          <LogStatusBadge status={lg.requestStatus} />
                        </td>
                        <td className="whitespace-nowrap px-4 py-3.5 font-mono text-[11px] tabular-nums">
                          <span className="font-bold text-slate-800">
                            HTTP {lg.responseCode}
                          </span>
                          {lg.processingTimeMs !== null && (
                            <span className="ml-1.5 text-slate-400">
                              ({lg.processingTimeMs}ms)
                            </span>
                          )}
                        </td>
                        <td className="max-w-[260px] truncate px-4 py-3.5 text-[11px] text-rose-600">
                          {lg.errorMessage || (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>
                        <td className="whitespace-nowrap px-5 py-3.5 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => setInspectedLog(lg)}
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                            >
                              <IconEye className="h-3.5 w-3.5" />
                              Payload
                            </button>
                            {lg.canRetry && (
                              <button
                                type="button"
                                disabled={retryingLogId === lg.id}
                                onClick={() => void handleManualRetry(lg)}
                                className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1 text-[11px] font-bold text-blue-700 hover:bg-blue-100 disabled:opacity-50"
                              >
                                <IconRefresh
                                  className={`h-3 w-3 ${retryingLogId === lg.id ? 'animate-spin' : ''}`}
                                />
                                Retry
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            <div className="flex items-center justify-between border-t border-slate-100 bg-slate-50/70 px-5 py-3 text-xs text-slate-600">
              <span>
                Page <strong>{logPage}</strong> of{' '}
                <strong>{logTotalPages}</strong> • {formatNumber(logTotalCount)}{' '}
                logs
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={logPage <= 1}
                  onClick={() => setLogPage((p) => Math.max(1, p - 1))}
                  className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-3 py-1.5 font-semibold disabled:opacity-40"
                >
                  <IconChevronLeft className="h-3.5 w-3.5" />
                  Prev
                </button>
                <button
                  type="button"
                  disabled={logPage >= logTotalPages}
                  onClick={() =>
                    setLogPage((p) => Math.min(logTotalPages, p + 1))
                  }
                  className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-3 py-1.5 font-semibold disabled:opacity-40"
                >
                  Next
                  <IconChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* =================================================================== */}
      {/* TAB 3: ALL WEBSITE FORM REPORTS & COMPLETE FORM DETAILS             */}
      {/* =================================================================== */}
      {activeTab === 'leads' && (
        <WebsiteFormReportsView embedded initialWebsiteId={leadsWebsiteFilter} />
      )}

      {/* =================================================================== */}
      {/* POPUP 1: REGISTER / EDIT DENTAL WEBSITE                             */}
      {/* =================================================================== */}
      <PopupModal
        open={showWebsiteFormModal}
        onClose={() => setShowWebsiteFormModal(false)}
        disableClose={formSaving}
        maxWidthClass="max-w-xl"
        title={
          editingWebsite
            ? `Edit Dental Website — ${editingWebsite.websiteName}`
            : 'Register External Dental Website'
        }
        subtitle="Only dental-based Next.js clinic websites are eligible for central webhook ingestion. Linking a clinic workspace also syncs website leads directly into that clinic's Leads CRM."
      >
        <form onSubmit={(e) => void handleSaveWebsite(e)} className="space-y-4">
          {formError && (
            <div className="flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-700">
              <IconAlertTriangle className="h-4 w-4 shrink-0" />
              <span>{formError}</span>
            </div>
          )}

          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            <div>
              <label className="mb-1 block font-semibold text-slate-700">
                Dental Website Name *
              </label>
              <input
                required
                value={formWebsiteName}
                onChange={(e) => {
                  const val = e.target.value;
                  setFormWebsiteName(val);
                  if (!editingWebsite && !formWebsiteId) {
                    // Leave ID placeholder dynamic until user types or clicks generate
                  }
                }}
                placeholder="e.g. Care Dental Clinic"
                className="w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2 text-slate-900 focus:border-blue-500 focus:bg-white focus:outline-none"
              />
            </div>

            <div>
              <div className="mb-1 flex items-center justify-between">
                <label className="font-semibold text-slate-700">
                  Unique Website ID *
                </label>
                {!editingWebsite && (
                  <button
                    type="button"
                    onClick={() =>
                      setFormWebsiteId(
                        suggestWebsiteIdFromName(
                          formWebsiteName || 'DENTAL_CLINIC'
                        )
                      )
                    }
                    className="text-[11px] font-bold text-blue-600 hover:underline"
                  >
                    Auto-Generate
                  </button>
                )}
              </div>
              <input
                required
                disabled={Boolean(editingWebsite)}
                value={formWebsiteId}
                onChange={(e) =>
                  setFormWebsiteId(
                    e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, '_')
                  )
                }
                placeholder="e.g. CARE_DENTAL"
                className="w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2 font-mono text-slate-900 focus:border-blue-500 focus:bg-white focus:outline-none disabled:opacity-60"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            <div>
              <label className="mb-1 block font-semibold text-slate-700">
                Website URL *
              </label>
              <input
                required
                value={formWebsiteUrl}
                onChange={(e) => setFormWebsiteUrl(e.target.value)}
                placeholder="https://caredentalclinic.com"
                className="w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2 text-slate-900 focus:border-blue-500 focus:bg-white focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block font-semibold text-slate-700">
                Link to Dental Clinic Workspace (Optional)
              </label>
              <select
                value={formDealerId}
                onChange={(e) => setFormDealerId(e.target.value)}
                className="w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2 font-medium text-slate-900 focus:border-blue-500 focus:bg-white focus:outline-none"
              >
                <option value="">Standalone Dental Website</option>
                {dentalClinics.map((c) => (
                  <option key={c.id} value={String(c.id)}>
                    {c.dealerName}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-3">
            <div>
              <label className="mb-1 block font-semibold text-slate-700">
                Framework
              </label>
              <input
                value={formFramework}
                onChange={(e) => setFormFramework(e.target.value)}
                className="w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2 text-slate-900 focus:border-blue-500 focus:bg-white focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block font-semibold text-slate-700">
                Database Type
              </label>
              <input
                value={formDatabaseType}
                onChange={(e) => setFormDatabaseType(e.target.value)}
                className="w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2 text-slate-900 focus:border-blue-500 focus:bg-white focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block font-semibold text-slate-700">
                Integration Status
              </label>
              <select
                value={formStatus}
                onChange={(e) =>
                  setFormStatus(e.target.value as 'active' | 'inactive')
                }
                className="w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2 font-semibold text-slate-900 focus:border-blue-500 focus:bg-white focus:outline-none"
              >
                <option value="active">Active</option>
                <option value="inactive">Inactive</option>
              </select>
            </div>
          </div>

          {/* Supported Events */}
          <div>
            <label className="mb-1.5 block font-semibold text-slate-700">
              Supported Webhook Events
            </label>
            <div className="grid grid-cols-1 gap-2 rounded-xl border border-slate-200 bg-slate-50/60 p-3 sm:grid-cols-2">
              {AVAILABLE_WEBHOOK_EVENTS.map((ev) => {
                const checked = formEvents.includes(ev.key);
                return (
                  <label
                    key={ev.key}
                    className="flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-800"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) => {
                        if (e.target.checked) {
                          setFormEvents((prev) => [...prev, ev.key]);
                        } else {
                          setFormEvents((prev) =>
                            prev.filter((k) => k !== ev.key)
                          );
                        }
                      }}
                      className="h-4 w-4 rounded border-slate-300 text-blue-600"
                    />
                    <span>{ev.label}</span>
                  </label>
                );
              })}
            </div>
          </div>

          {/* Custom Database Column Field Mapping */}
          <div className="rounded-xl border border-slate-200/80 bg-slate-50/50 p-3.5">
            <div className="flex items-center justify-between">
              <div>
                <div className="font-bold text-slate-800">
                  Custom Database Column Mapping (Optional)
                </div>
                <p className="text-[11px] text-slate-500">
                  Built-in mapper automatically recognizes <code className="font-mono">patient_name</code>,{' '}
                  <code className="font-mono">mobile</code>, <code className="font-mono">treatment</code>,{' '}
                  <code className="font-mono">branch</code>, etc. Override only if your website table uses custom names.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowMappingEditor((v) => !v)}
                className="shrink-0 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-bold text-blue-600 hover:bg-blue-50"
              >
                {showMappingEditor ? 'Hide Mapping' : 'Customize'}
              </button>
            </div>

            {showMappingEditor && (
              <div className="mt-3 grid grid-cols-2 gap-2.5 border-t border-slate-200/70 pt-3 sm:grid-cols-3">
                {(
                  [
                    ['local_lead_id', 'e.g. enquiry_id'],
                    ['name', 'e.g. patient_name'],
                    ['phone', 'e.g. mobile_no'],
                    ['email', 'e.g. patient_email'],
                    ['model', 'e.g. treatment_name'],
                    ['location', 'e.g. clinic_branch'],
                    ['source', 'e.g. utm_source'],
                  ] as const
                ).map(([stdKey, ph]) => (
                  <div key={stdKey}>
                    <label className="mb-0.5 block font-mono text-[10px] font-bold text-slate-600">
                      data.{stdKey}
                    </label>
                    <input
                      value={formMapping[stdKey] || ''}
                      onChange={(e) =>
                        setFormMapping((prev) => ({
                          ...prev,
                          [stdKey]: e.target.value,
                        }))
                      }
                      placeholder={ph}
                      className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-[11px] focus:border-blue-500 focus:outline-none"
                    />
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="flex justify-end gap-2.5 border-t border-slate-100 pt-4">
            <button
              type="button"
              onClick={() => setShowWebsiteFormModal(false)}
              className="rounded-xl border border-slate-200 bg-white px-4 py-2 font-semibold text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={formSaving}
              className="rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 px-5 py-2 font-bold text-white shadow-glow-blue transition hover:from-blue-500 hover:to-indigo-500 disabled:opacity-50"
            >
              {formSaving
                ? 'Saving...'
                : editingWebsite
                  ? 'Save Changes'
                  : 'Register & Generate API Key'}
            </button>
          </div>
        </form>
      </PopupModal>

      {/* =================================================================== */}
      {/* POPUP 2: ONE-TIME SECRET API KEY REVEAL                             */}
      {/* =================================================================== */}
      <PopupModal
        open={issuedCreds !== null}
        onClose={() => setIssuedCreds(null)}
        maxWidthClass="max-w-lg"
        title="Dental Website Webhook Credentials Issued"
        subtitle="Copy and store this API key securely now. Only its SHA-256 hash is stored in MySQL — it will never be displayed again."
      >
        {issuedCreds && (
          <div className="space-y-4">
            <div className="rounded-2xl border border-emerald-200 bg-emerald-50/90 p-4 text-emerald-950">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-800">
                  Secret Webhook API Key ({issuedCreds.websiteId})
                </span>
                <button
                  type="button"
                  onClick={() =>
                    copyToClipboard(issuedCreds.apiKey, 'issued-key')
                  }
                  className="rounded-lg bg-emerald-700 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-emerald-800"
                >
                  {copiedLabel === 'issued-key' ? '✓ Copied Key' : 'Copy Key'}
                </button>
              </div>
              <div className="mt-2 select-all break-all rounded-xl border border-emerald-200 bg-white p-3 font-mono text-xs font-bold text-slate-900">
                {issuedCreds.apiKey}
              </div>
            </div>

            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <span className="font-bold text-slate-800">
                  Paste into Dental Website Next.js <code className="font-mono">.env.local</code>:
                </span>
                <button
                  type="button"
                  onClick={() =>
                    copyToClipboard(
                      `WEBHOOK_URL="${issuedCreds.webhookUrl}"\nWEBHOOK_WEBSITE_ID="${issuedCreds.websiteId}"\nWEBHOOK_API_KEY="${issuedCreds.apiKey}"`,
                      'issued-env'
                    )
                  }
                  className="text-[11px] font-bold text-blue-600 hover:underline"
                >
                  {copiedLabel === 'issued-env'
                    ? '✓ Copied .env Block'
                    : 'Copy .env Block'}
                </button>
              </div>
              <pre className="overflow-x-auto rounded-xl bg-slate-950 p-3.5 font-mono text-[11px] leading-relaxed text-slate-100">
                {`WEBHOOK_URL="${issuedCreds.webhookUrl}"
WEBHOOK_WEBSITE_ID="${issuedCreds.websiteId}"
WEBHOOK_API_KEY="${issuedCreds.apiKey}"`}
              </pre>
            </div>

            <button
              type="button"
              onClick={() => setIssuedCreds(null)}
              className="w-full rounded-xl bg-slate-900 py-2.5 font-bold text-white transition hover:bg-slate-800"
            >
              I Have Saved This API Key
            </button>
          </div>
        )}
      </PopupModal>

      {/* =================================================================== */}
      {/* POPUP 3: WEBSITE DETAILS & NEXT.JS WEBSITE INTEGRATION GUIDE        */}
      {/* =================================================================== */}
      <PopupModal
        open={detailModalOpen}
        onClose={() => setDetailModalOpen(false)}
        maxWidthClass="max-w-3xl"
        title={
          selectedWebsiteDetail
            ? `${selectedWebsiteDetail.website.websiteName} (${selectedWebsiteDetail.website.websiteId})`
            : 'Loading Dental Website Integration...'
        }
        subtitle={
          selectedWebsiteDetail
            ? `${selectedWebsiteDetail.website.websiteUrl} • ${selectedWebsiteDetail.website.framework} (${selectedWebsiteDetail.website.databaseType})`
            : 'Retrieving webhook delivery metrics and recent history.'
        }
        footer={
          <button
            type="button"
            onClick={() => setDetailModalOpen(false)}
            className="ml-auto rounded-xl border border-slate-200 bg-white px-4 py-2 font-semibold text-slate-700 hover:bg-slate-100"
          >
            Close
          </button>
        }
      >
        {detailLoading || !selectedWebsiteDetail ? (
          <div className="py-12 text-center text-slate-500">
            Loading integration telemetry...
          </div>
        ) : (
          <div className="space-y-5">
            {/* Summary Metrics */}
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                <div className="text-[10px] font-bold uppercase text-slate-400">
                  Total Received Leads
                </div>
                <div className="mt-1 text-lg font-extrabold text-slate-900 tabular-nums">
                  {formatNumber(
                    selectedWebsiteDetail.website.totalLeadsReceived
                  )}
                </div>
              </div>
              <div className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-3">
                <div className="text-[10px] font-bold uppercase text-emerald-700">
                  Successful Deliveries
                </div>
                <div className="mt-1 text-lg font-extrabold text-emerald-800 tabular-nums">
                  {formatNumber(
                    selectedWebsiteDetail.website.successfulWebhooks
                  )}
                </div>
              </div>
              <div className="rounded-xl border border-rose-200 bg-rose-50/50 p-3">
                <div className="text-[10px] font-bold uppercase text-rose-700">
                  Failed / Rejected
                </div>
                <div className="mt-1 text-lg font-extrabold text-rose-800 tabular-nums">
                  {formatNumber(selectedWebsiteDetail.website.failedWebhooks)}
                </div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                <div className="text-[10px] font-bold uppercase text-slate-400">
                  Last Received (IST)
                </div>
                <div className="mt-1 text-[11px] font-bold text-slate-800">
                  {selectedWebsiteDetail.website.lastWebhookReceivedIst ||
                    'None yet'}
                </div>
              </div>
            </div>

            {/* Option A: 1-Line Universal Website / Google Tag Manager Auto-Capture */}
            <div className="space-y-2 rounded-2xl border border-emerald-200 bg-emerald-50/40 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-extrabold uppercase tracking-wider text-emerald-900">
                  Option A — 1-Line Universal Website / Google Tag Manager Tag (All Form Pages)
                </h3>
                <button
                  type="button"
                  onClick={() =>
                    copyToClipboard(
                      `<script src="${effectiveEndpoint.replace('/api/webhooks/receive', '')}/api/webhooks/embed/${selectedWebsiteDetail.website.websiteId}" defer></script>`,
                      'embed-tag'
                    )
                  }
                  className="rounded-lg bg-emerald-700 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-emerald-800"
                >
                  {copiedLabel === 'embed-tag' ? '✓ Copied Tag' : 'Copy <script> Tag'}
                </button>
              </div>
              <p className="text-xs text-slate-600">
                Paste this single line into <strong>Google Tag Manager</strong> or the website&apos;s{' '}
                <code className="font-mono font-semibold">&lt;head&gt;</code> on{' '}
                <strong>{selectedWebsiteDetail.website.websiteUrl}</strong>. It automatically captures enquiries across every appointment/contact form page (domain-verified, zero API key exposed):
              </p>
              <pre className="overflow-x-auto rounded-xl bg-slate-950 p-3 font-mono text-[11px] text-emerald-300">
                {`<script src="${effectiveEndpoint.replace('/api/webhooks/receive', '')}/api/webhooks/embed/${selectedWebsiteDetail.website.websiteId}" defer></script>`}
              </pre>
            </div>

            {/* Option B: Backend Next.js Server Webhook */}
            <div className="space-y-2 rounded-2xl border border-slate-200 bg-slate-50/60 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-800">
                  Option B — Next.js Server-to-Server Webhook Snippet
                </h3>
                <span className="font-mono text-[11px] text-slate-500">
                  Stored Key: {selectedWebsiteDetail.website.apiKeyMasked}
                </span>
              </div>
              <p className="text-xs text-slate-600">
                1. Copy <code className="font-mono font-semibold">src/lib/webhooks/external-nextjs-website-client.ts</code>{' '}
                (or <code className="font-mono font-semibold">src/lib/webhooks/nextjs-sender.ts</code> for MySQL outbox queueing) into your dental website&apos;s Next.js project.
                <br />
                2. Add these variables to your dental website&apos;s Next.js <code className="font-mono font-semibold">.env.local</code>:
              </p>
              <pre className="overflow-x-auto rounded-xl bg-slate-950 p-3.5 font-mono text-[11px] leading-relaxed text-slate-100">
                {`WEBHOOK_URL="${effectiveEndpoint}"
WEBHOOK_WEBSITE_ID="${selectedWebsiteDetail.website.websiteId}"
WEBHOOK_API_KEY="<YOUR_ISSUED_WEBSITE_API_KEY>"`}
              </pre>
              <p className="text-xs text-slate-600">
                3. In your dental website&apos;s Next.js Route Handler (<code className="font-mono font-semibold">app/api/leads/route.ts</code>) or Server Action, call after local DB insert:
              </p>
              <pre className="overflow-x-auto rounded-xl bg-slate-950 p-3.5 font-mono text-[11px] leading-relaxed text-slate-100">
                {`const insertedLeadId = await saveDentalLeadToDatabase(leadData);

// Fault-isolated Next.js webhook push with automatic exponential-backoff retry
await pushLeadToCentralDentalWebhook({
  local_lead_id: insertedLeadId,
  name: leadData.name,
  phone: leadData.phone,
  email: leadData.email,
  model: leadData.treatment,
  location: leadData.branch,
  source: 'Website',
});`}
              </pre>
            </div>

            {/* Recent Webhook History */}
            <div>
              <h3 className="mb-2 text-xs font-extrabold uppercase tracking-wider text-slate-700">
                Recent Webhook Deliveries ({selectedWebsiteDetail.recentLogs.length})
              </h3>
              {selectedWebsiteDetail.recentLogs.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-200 p-5 text-center text-xs text-slate-400">
                  No webhook requests received from this dental site yet.
                </div>
              ) : (
                <div className="max-h-56 overflow-y-auto rounded-xl border border-slate-200">
                  <table className="w-full text-left text-[11px]">
                    <thead className="bg-slate-50 font-bold uppercase text-slate-500">
                      <tr>
                        <th className="px-3 py-2">Time (IST)</th>
                        <th className="px-3 py-2">Event ID</th>
                        <th className="px-3 py-2">Status</th>
                        <th className="px-3 py-2">HTTP</th>
                        <th className="px-3 py-2">Error</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {selectedWebsiteDetail.recentLogs.map((rl) => (
                        <tr key={rl.id}>
                          <td className="whitespace-nowrap px-3 py-2 tabular-nums">
                            {rl.createdAtIst}
                          </td>
                          <td className="max-w-[160px] truncate px-3 py-2 font-mono">
                            {rl.eventId || '—'}
                          </td>
                          <td className="px-3 py-2">
                            <LogStatusBadge status={rl.requestStatus} />
                          </td>
                          <td className="px-3 py-2 font-mono font-bold">
                            {rl.responseCode}
                          </td>
                          <td className="max-w-[180px] truncate px-3 py-2 text-rose-600">
                            {rl.errorMessage || '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}
      </PopupModal>

      {/* =================================================================== */}
      {/* POPUP 4: PAYLOAD & ERROR INSPECTOR                                  */}
      {/* =================================================================== */}
      <PopupModal
        open={inspectedLog !== null}
        onClose={() => setInspectedLog(null)}
        maxWidthClass="max-w-2xl"
        title="Webhook Delivery Payload & Diagnostics"
        subtitle={
          inspectedLog
            ? `${inspectedLog.websiteId} • HTTP ${inspectedLog.responseCode} • ${inspectedLog.createdAtIst}`
            : ''
        }
        footer={
          <div className="flex w-full items-center justify-between">
            {inspectedLog?.canRetry ? (
              <button
                type="button"
                disabled={retryingLogId === inspectedLog.id}
                onClick={() => {
                  const target = inspectedLog;
                  setInspectedLog(null);
                  void handleManualRetry(target);
                }}
                className="rounded-xl bg-blue-600 px-4 py-2 font-bold text-white hover:bg-blue-700"
              >
                Retry This Event Now
              </button>
            ) : (
              <span />
            )}
            <button
              type="button"
              onClick={() => setInspectedLog(null)}
              className="rounded-xl border border-slate-200 bg-white px-4 py-2 font-semibold text-slate-700 hover:bg-slate-100"
            >
              Close
            </button>
          </div>
        }
      >
        {inspectedLog && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <LogStatusBadge status={inspectedLog.requestStatus} />
              <span className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-0.5 font-mono text-[11px] font-bold">
                Event: {inspectedLog.eventId || 'N/A'}
              </span>
              {inspectedLog.retryCount > 0 && (
                <span className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-[11px] font-bold text-amber-800">
                  Retries: {inspectedLog.retryCount}
                </span>
              )}
            </div>

            {inspectedLog.errorMessage && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 p-3.5 text-xs font-medium text-rose-800">
                <strong>Error Detail:</strong> {inspectedLog.errorMessage}
              </div>
            )}

            <div>
              <div className="mb-1.5 font-bold text-slate-700">
                Sanitized JSON Payload Snapshot (Secrets Redacted):
              </div>
              <pre className="max-h-80 overflow-auto rounded-xl bg-slate-950 p-4 font-mono text-[11px] leading-relaxed text-slate-100">
                {inspectedLog.payload
                  ? JSON.stringify(inspectedLog.payload, null, 2)
                  : '// No JSON payload captured'}
              </pre>
            </div>
          </div>
        )}
      </PopupModal>

      {/* =================================================================== */}
      {/* POPUP 5: COMPLETE WEBSITE FORM SUBMISSION DETAILS                   */}
      {/* =================================================================== */}
      <PopupModal
        open={inspectedLead !== null}
        onClose={() => setInspectedLead(null)}
        maxWidthClass="max-w-2xl"
        title={
          inspectedLead
            ? `Complete Form Submission — ${inspectedLead.customerName}`
            : 'Complete Form Submission Details'
        }
        subtitle={
          inspectedLead
            ? `${inspectedLead.websiteName || inspectedLead.websiteId} • Received ${inspectedLead.receivedAtIst}`
            : ''
        }
        footer={
          <div className="flex w-full items-center justify-between">
            {inspectedLead?.phone ? (
              <a
                href={`tel:${inspectedLead.phone}`}
                className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2 text-xs font-bold text-white hover:bg-blue-700"
              >
                <IconPhoneCall className="h-3.5 w-3.5" />
                Call {inspectedLead.phone}
              </a>
            ) : (
              <span />
            )}
            <button
              type="button"
              onClick={() => setInspectedLead(null)}
              className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100"
            >
              Close
            </button>
          </div>
        }
      >
        {inspectedLead && (() => {
          const info = extractCompleteWebhookLeadDetails(inspectedLead);
          return (
            <div className="space-y-5 text-xs">
              {/* Header Context Badges */}
              <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-slate-50/80 p-3">
                <span className="rounded-lg bg-blue-600 px-2.5 py-1 text-[11px] font-bold text-white">
                  {info.formName}
                </span>
                {info.formType && (
                  <span className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-mono text-[11px] font-semibold text-slate-700">
                    Type: {info.formType}
                  </span>
                )}
                <span className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-mono text-[11px] text-slate-600">
                  Site: {inspectedLead.websiteId}
                </span>
                <span className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-mono text-[11px] text-slate-600">
                  Lead #{inspectedLead.localLeadId}
                </span>
              </div>

              {/* All Captured Form Fields */}
              <div>
                <h4 className="mb-2.5 text-[11px] font-extrabold uppercase tracking-wider text-slate-600">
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

              {/* Submission Source & Page Metadata */}
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
                <h4 className="mb-2 text-[11px] font-extrabold uppercase tracking-wider text-slate-600">
                  Page &amp; Delivery Context
                </h4>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <div>
                    <span className="text-[11px] text-slate-500">Website: </span>
                    <strong className="text-slate-800">
                      {inspectedLead.websiteName || inspectedLead.websiteId}
                    </strong>
                  </div>
                  <div>
                    <span className="text-[11px] text-slate-500">
                      Received (IST):{' '}
                    </span>
                    <strong className="text-slate-800">
                      {inspectedLead.receivedAtIst}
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
                  {info.formAction && (
                    <div className="sm:col-span-2">
                      <span className="text-[11px] text-slate-500">
                        Form Endpoint:{' '}
                      </span>
                      <span className="break-all font-mono text-[11px] text-slate-700">
                        {info.formAction}
                      </span>
                    </div>
                  )}
                  {(info.gclid || info.utmSource || info.utmCampaign) && (
                    <div className="sm:col-span-2">
                      <span className="text-[11px] text-slate-500">
                        Ad Attribution:{' '}
                      </span>
                      <span className="font-mono text-[11px] text-emerald-700">
                        {[
                          info.utmSource && `utm_source=${info.utmSource}`,
                          info.utmMedium && `utm_medium=${info.utmMedium}`,
                          info.utmCampaign && `utm_campaign=${info.utmCampaign}`,
                          info.gclid && `gclid=${info.gclid}`,
                        ]
                          .filter(Boolean)
                          .join(' • ')}
                      </span>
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

function formatFieldLabel(key: string): string {
  return key
    .replace(/^field:/i, '')
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function extractCompleteWebhookLeadDetails(ld: CentralWebhookLeadItem) {
  const raw = (ld.rawData || {}) as Record<string, unknown>;
  const str = (k: string): string | null => {
    const v = raw[k];
    return v !== undefined && v !== null && String(v).trim() !== ''
      ? String(v).trim()
      : null;
  };

  const formName = str('form_name') || 'Website Enquiry Form';
  const formType = str('form_type');
  const formAction = str('form_action');
  const pageUrl = str('page_url');
  const pagePath = str('page_path');
  const pageTitle = str('page_title');
  const rawPhone = str('raw_phone');
  const subject = str('subject');
  const service = str('service');
  const preferredDate = str('preferred_date');
  const preferredTime = str('preferred_time');
  const message = str('message');
  const gclid = str('gclid');
  const utmSource = str('utm_source');
  const utmMedium = str('utm_medium');
  const utmCampaign = str('utm_campaign');

  const fields: Array<{ label: string; name: string; value: string }> = [];
  const seenNames = new Set<string>();

  if (Array.isArray(raw.form_fields) && raw.form_fields.length > 0) {
    for (const item of raw.form_fields) {
      if (item && typeof item === 'object') {
        const obj = item as Record<string, unknown>;
        const name = String(obj.name || '').trim();
        const label = String(obj.label || formatFieldLabel(name || 'Field')).trim();
        const value = String(obj.value ?? '').trim();
        if (value) {
          fields.push({ label, name: name || label, value });
          if (name) seenNames.add(name.toLowerCase());
        }
      }
    }
  }

  // Ensure standard core fields & any extra custom fields are always included even for server-to-server or earlier leads
  const ensureField = (label: string, name: string, val: string | null) => {
    if (!val || seenNames.has(name.toLowerCase())) return;
    seenNames.add(name.toLowerCase());
    fields.push({ label, name, value: val });
  };

  if (fields.length === 0) {
    ensureField('Patient Name', 'name', ld.customerName);
    ensureField('Phone Number', 'phone', rawPhone || ld.phone);
    ensureField('Email Address', 'email', ld.email);
    ensureField('Subject', 'subject', subject);
    ensureField('Treatment / Service', 'service', service || (ld.model !== message ? ld.model : null));
    ensureField('Preferred Date', 'preferred_date', preferredDate);
    ensureField('Preferred Time', 'preferred_time', preferredTime);
    ensureField('Clinic Location', 'location', ld.location);
    ensureField('Message', 'message', message);
  }

  const metaSkipKeys = new Set([
    'form_fields',
    'submitted_fields',
    'form_name',
    'form_id',
    'form_type',
    'form_action',
    'page_url',
    'page_path',
    'page_title',
    'raw_phone',
    'gclid',
    'gbraid',
    'wbraid',
    'utm_source',
    'utm_medium',
    'utm_campaign',
    'utm_term',
  ]);

  for (const [k, v] of Object.entries(raw)) {
    const low = k.toLowerCase();
    if (metaSkipKeys.has(low) || seenNames.has(low)) continue;
    if (v !== null && v !== undefined && typeof v !== 'object') {
      const sv = String(v).trim();
      if (sv) {
        seenNames.add(low);
        fields.push({ label: formatFieldLabel(k), name: k, value: sv });
      }
    }
  }

  return {
    formName,
    formType,
    formAction,
    pageUrl,
    pagePath,
    pageTitle,
    rawPhone,
    subject,
    service,
    preferredDate,
    preferredTime,
    message,
    gclid,
    utmSource,
    utmMedium,
    utmCampaign,
    fields,
  };
}

function StatCard({
  label,
  value,
  sub,
  tone,
}: {
  label: string;
  value: string;
  sub: string;
  tone: 'blue' | 'emerald' | 'indigo' | 'rose' | 'amber';
}) {
  const barColors: Record<typeof tone, string> = {
    blue: 'from-blue-600 to-indigo-500',
    emerald: 'from-emerald-500 to-teal-500',
    indigo: 'from-indigo-500 to-violet-500',
    rose: 'from-rose-500 to-pink-500',
    amber: 'from-amber-500 to-orange-500',
  };

  return (
    <div className="relative overflow-hidden rounded-2xl border border-slate-200/80 bg-white p-3.5 shadow-card">
      <div
        className={`absolute inset-x-0 top-0 h-1 bg-gradient-to-r ${barColors[tone]}`}
      />
      <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
        {label}
      </div>
      <div className="mt-1.5 text-xl font-extrabold text-slate-900 tabular-nums">
        {value}
      </div>
      <div className="mt-0.5 text-[10px] font-medium text-slate-400">{sub}</div>
    </div>
  );
}

function LogStatusBadge({
  status,
}: {
  status: WebhookLogItem['requestStatus'];
}) {
  const styles =
    status === 'success' || status === 'retried'
      ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
      : status === 'duplicate'
        ? 'border-blue-200 bg-blue-50 text-blue-700'
        : status === 'rejected'
          ? 'border-amber-200 bg-amber-50 text-amber-800'
          : 'border-rose-200 bg-rose-50 text-rose-700';

  return (
    <span
      className={`inline-flex rounded-full border px-2.5 py-0.5 text-[10px] font-bold uppercase ${styles}`}
    >
      {status}
    </span>
  );
}
