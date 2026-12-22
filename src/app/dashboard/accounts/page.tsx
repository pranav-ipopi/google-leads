'use client';

import React, { Suspense, useCallback, useEffect, useState } from 'react';
import dayjs from 'dayjs';
import { useRouter, useSearchParams } from 'next/navigation';
import { useDashboard } from '@/components/layout/DashboardContext';
import {
  IconAccounts,
  IconAlertTriangle,
  IconBuilding,
  IconCalendar,
  IconCheckCircle,
  IconClock,
  IconClose,
  IconGoogle,
  IconKey,
  IconLock,
  IconPlus,
  IconRefresh,
} from '@/components/ui/Icons';
import { PopupModal } from '@/components/ui/PopupModal';
import { formatCustomerId, formatNumber } from '@/lib/format';
import type { SyncLogRow } from '@/types/ads';

interface DiscoveredAccountItem {
  customerId: string;
  accountName: string;
  currencyCode: string;
  timezone: string;
  isManager: boolean;
  managerCustomerId: string | null;
  status: string;
}

export default function GoogleAdsAccountsPage() {
  return (
    <Suspense
      fallback={
        <div className="flex flex-col items-center justify-center py-20 text-center">
          <div className="h-8 w-8 animate-spin rounded-full border-2 border-slate-200 border-t-blue-600" />
          <p className="mt-3 text-xs font-semibold text-slate-500">
            Loading Google Ads connections &amp; synchronization center...
          </p>
        </div>
      }
    >
      <AccountsAndSyncContent />
    </Suspense>
  );
}

function AccountsAndSyncContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const {
    user,
    dealers,
    accounts,
    reloadMetadata,
    triggerSync,
    syncing,
  } = useDashboard();

  const isAdmin =
    user.role === 'super_admin' || user.role === 'dealer_admin';
  const isSuperAdmin = user.role === 'super_admin';

  const [banner, setBanner] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  // OAuth Connect form (collapsed by default when accounts already exist)
  const [showConnectPanel, setShowConnectPanel] = useState<boolean>(false);
  const [connectDealerId, setConnectDealerId] = useState<string>('');
  const [optionalMccId, setOptionalMccId] = useState<string>('');

  // Manual / Direct Refresh Token or Customer ID Connect modal
  const [showManualModal, setShowManualModal] = useState(false);
  const [manualCustomerId, setManualCustomerId] = useState('');
  const [manualMccId, setManualMccId] = useState('');
  const [manualRefreshToken, setManualRefreshToken] = useState('');
  const [manualWebhookSecret, setManualWebhookSecret] = useState('');
  const [manualAutoProvision, setManualAutoProvision] = useState(true);
  const [manualSaving, setManualSaving] = useState(false);

  // Live MCC sub-account auto-discovery trigger
  const [discoveringMcc, setDiscoveringMcc] = useState(false);

  // OAuth MCC Multi-Account Discovery Session Modal
  const [discoveryKey, setDiscoveryKey] = useState<string | null>(null);
  const [discoveryDealerId, setDiscoveryDealerId] = useState<number | null>(
    null
  );
  const [discoveryEmail, setDiscoveryEmail] = useState<string | null>(null);
  const [discoveredAccounts, setDiscoveredAccounts] = useState<
    DiscoveredAccountItem[]
  >([]);
  const [alreadyLinkedIds, setAlreadyLinkedIds] = useState<string[]>([]);
  const [selectedDiscoveredIds, setSelectedDiscoveredIds] = useState<string[]>(
    []
  );
  const [linkingDiscovery, setLinkingDiscovery] = useState(false);

  // Dealership creation & API key display (super_admin)
  const [showDealerModal, setShowDealerModal] = useState(false);
  const [newDealerName, setNewDealerName] = useState('');
  const [newDealerCode, setNewDealerCode] = useState('');
  const [newDealerBrand, setNewDealerBrand] = useState('');
  const [newDealerCity, setNewDealerCity] = useState('');
  const [newDealerCurrency, setNewDealerCurrency] = useState('USD');
  const [newDealerTimezone, setNewDealerTimezone] = useState('UTC');
  const [issuedApiKey, setIssuedApiKey] = useState<string | null>(null);

  // Historical backfill modal
  const [backfillAccountId, setBackfillAccountId] = useState<number | null>(
    null
  );
  const [backfillStart, setBackfillStart] = useState(
    dayjs().subtract(89, 'day').format('YYYY-MM-DD')
  );
  const [backfillEnd, setBackfillEnd] = useState(dayjs().format('YYYY-MM-DD'));

  // Webhook secret modal
  const [webhookModalAccountId, setWebhookModalAccountId] = useState<
    number | null
  >(null);
  const [webhookSecretInput, setWebhookSecretInput] = useState('');

  // Sync logs & scheduler status
  const [syncLogs, setSyncLogs] = useState<SyncLogRow[]>([]);
  const [schedulerInfo, setSchedulerInfo] = useState<{
    enabled: boolean;
    started: boolean;
    campaignSyncIntervalMinutes: number;
    leadSyncIntervalMinutes: number;
  } | null>(null);

  useEffect(() => {
    if (user.role !== 'super_admin') {
      router.replace('/dashboard');
    }
  }, [user.role, router]);

  useEffect(() => {
    if (!connectDealerId && dealers.length > 0) {
      setConnectDealerId(String(dealers[0].id));
    }
  }, [dealers, connectDealerId]);

  const loadSyncStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/google-ads/sync/status?limit=25', {
        cache: 'no-store',
      });
      const json = await res.json();
      if (res.ok && json.success) {
        setSyncLogs(json.logs || []);
        setSchedulerInfo(json.scheduler || null);
      }
    } catch {
      // Non-fatal
    }
  }, []);

  useEffect(() => {
    void loadSyncStatus();
  }, [loadSyncStatus, accounts.length]);

  // Handle OAuth callback query parameters
  useEffect(() => {
    const oauthErr = searchParams.get('oauth_error');
    const oauthOk = searchParams.get('oauth_success');
    const discSession = searchParams.get('discovery_session');

    if (oauthErr) {
      setBanner({ type: 'error', text: oauthErr });
    } else if (oauthOk) {
      setBanner({
        type: 'success',
        text:
          oauthOk === 'reconnected'
            ? 'Google Ads OAuth refresh token updated and account reconnected.'
            : 'Google Ads account connected via OAuth 2.0.',
      });
      void reloadMetadata();
    }

    if (discSession) {
      setDiscoveryKey(discSession);
      fetch(
        `/api/google-ads/accounts?discoverySession=${encodeURIComponent(discSession)}`,
        { cache: 'no-store' }
      )
        .then((r) => r.json())
        .then((data) => {
          if (data.success && data.discovery) {
            setDiscoveryDealerId(data.discovery.dealerId);
            setDiscoveryEmail(data.discovery.oauthEmail);
            const list: DiscoveredAccountItem[] =
              data.discovery.accounts || [];
            const linkedList: string[] = Array.isArray(
              data.discovery.alreadyLinkedCustomerIds
            )
              ? data.discovery.alreadyLinkedCustomerIds
              : [];
            const linkedSet = new Set(linkedList);
            setAlreadyLinkedIds(linkedList);
            setDiscoveredAccounts(list);

            const unlinkedClients = list
              .filter((a) => !a.isManager && !linkedSet.has(a.customerId))
              .map((a) => a.customerId);
            setSelectedDiscoveredIds(
              unlinkedClients.length > 0
                ? unlinkedClients
                : list.filter((a) => !a.isManager).map((a) => a.customerId)
            );
          } else if (data?.error?.message) {
            setBanner({ type: 'error', text: data.error.message });
          }
        })
        .catch(() => {
          setBanner({
            type: 'error',
            text: 'Unable to load discovered Google Ads accounts.',
          });
        });
    }
  }, [searchParams, reloadMetadata]);

  function handleStartOAuth(
    reconnectAccountId?: number,
    dealerOverride?: number
  ) {
    const targetDealer = dealerOverride || Number(connectDealerId);
    if (!targetDealer) {
      setBanner({
        type: 'error',
        text: 'Create or select a dealership first before connecting a Google Ads account.',
      });
      return;
    }
    const sp = new URLSearchParams({ dealerId: String(targetDealer) });
    if (reconnectAccountId) {
      sp.set('reconnectAccountId', String(reconnectAccountId));
    }
    if (optionalMccId.trim()) {
      sp.set('managerCustomerId', optionalMccId.trim());
    }
    window.location.href = `/api/google-ads/auth?${sp.toString()}`;
  }

  async function handleCompleteDiscovery() {
    if (!discoveryKey || selectedDiscoveredIds.length === 0) return;
    setLinkingDiscovery(true);
    try {
      const res = await fetch('/api/google-ads/accounts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          discoverySession: discoveryKey,
          dealerId: discoveryDealerId,
          selectedCustomerIds: selectedDiscoveredIds,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        setBanner({
          type: 'error',
          text: json?.error?.message || 'Failed to connect selected accounts.',
        });
        return;
      }

      setBanner({ type: 'success', text: json.message });
      setDiscoveryKey(null);
      setDiscoveredAccounts([]);
      router.replace('/dashboard/accounts');
      await reloadMetadata();
      void triggerSync({ syncType: 'incremental', silent: true });
    } finally {
      setLinkingDiscovery(false);
    }
  }

  async function handleDiscoverMccAccounts() {
    setDiscoveringMcc(true);
    setBanner(null);
    try {
      const res = await fetch('/api/google-ads/discover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ syncNew: true }),
      });
      const json = await res.json();
      await reloadMetadata();
      await loadSyncStatus();

      if (!res.ok || !json.success) {
        setBanner({
          type: 'error',
          text:
            json?.message ||
            json?.error?.message ||
            'Unable to discover new MCC sub-accounts. Reconnect Google OAuth 2.0 to refresh permissions.',
        });
        return;
      }

      setBanner({
        type: 'success',
        text: json.message || 'MCC account scan completed.',
      });
    } catch {
      setBanner({
        type: 'error',
        text: 'Network error while scanning Google Ads MCC accounts.',
      });
    } finally {
      setDiscoveringMcc(false);
    }
  }

  async function handleManualConnect(e: React.FormEvent) {
    e.preventDefault();
    setManualSaving(true);
    setBanner(null);
    try {
      const res = await fetch('/api/google-ads/accounts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          dealerId: connectDealerId ? Number(connectDealerId) : undefined,
          autoProvisionTenant: isSuperAdmin ? manualAutoProvision : false,
          customerId: manualCustomerId,
          managerCustomerId: manualMccId || null,
          refreshToken: manualRefreshToken || undefined,
          webhookSecret: manualWebhookSecret || null,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        setBanner({
          type: 'error',
          text:
            json?.error?.message ||
            'Failed live Google Ads API verification.',
        });
        return;
      }

      setBanner({ type: 'success', text: json.message });
      setShowManualModal(false);
      setManualCustomerId('');
      setManualMccId('');
      setManualRefreshToken('');
      setManualWebhookSecret('');
      await reloadMetadata();
      if (json.accountId) {
        await triggerSync({
          accountId: Number(json.accountId),
          syncType: 'incremental',
          silent: true,
        });
        await loadSyncStatus();
      }
    } finally {
      setManualSaving(false);
    }
  }

  async function handleDisconnect(accountId: number, accountName: string) {
    if (
      !window.confirm(
        `Disconnect Google Ads account "${accountName}"? Stored refresh token will be wiped, while historical reports and leads remain preserved.`
      )
    ) {
      return;
    }

    const res = await fetch('/api/google-ads/disconnect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountId }),
    });
    const json = await res.json();
    if (res.ok && json.success) {
      setBanner({ type: 'success', text: json.message });
      await reloadMetadata();
    } else {
      setBanner({
        type: 'error',
        text: json?.error?.message || 'Failed to disconnect account.',
      });
    }
  }

  async function handleSaveWebhookSecret(e: React.FormEvent) {
    e.preventDefault();
    if (!webhookModalAccountId) return;
    const res = await fetch('/api/google-ads/accounts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        accountId: webhookModalAccountId,
        webhookSecret: webhookSecretInput,
      }),
    });
    const json = await res.json();
    if (res.ok && json.success) {
      setBanner({ type: 'success', text: json.message });
      setWebhookModalAccountId(null);
      setWebhookSecretInput('');
      await reloadMetadata();
    } else {
      setBanner({
        type: 'error',
        text: json?.error?.message || 'Failed to save webhook key.',
      });
    }
  }

  async function handleCreateDealer(e: React.FormEvent) {
    e.preventDefault();
    const res = await fetch('/api/dealers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        dealerName: newDealerName,
        dealerCode: newDealerCode,
        brand: newDealerBrand,
        city: newDealerCity,
        currencyCode: newDealerCurrency,
        timezone: newDealerTimezone,
      }),
    });
    const json = await res.json();
    if (res.ok && json.success) {
      setIssuedApiKey(json.websiteApiKey);
      setNewDealerName('');
      setNewDealerCode('');
      setNewDealerBrand('');
      setNewDealerCity('');
      await reloadMetadata();
    } else {
      setBanner({
        type: 'error',
        text: json?.error?.message || 'Failed to create dealership.',
      });
    }
  }

  const connectedCount = accounts.filter(
    (a) => a.connectionStatus === 'connected'
  ).length;

  return (
    <div className="space-y-6 animate-fade-in">
      {/* Executive Page Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-start gap-3.5">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-blue-600 to-indigo-600 text-white shadow-glow-blue">
            <IconAccounts className="h-5 w-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-xl font-extrabold tracking-tight text-slate-900 sm:text-2xl">
                Google Ads Connections &amp; Sync Center
              </h1>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-2.5 py-0.5 text-[11px] font-semibold text-slate-700 shadow-sm">
                <IconLock className="h-3 w-3 text-emerald-600" />
                AES-256-GCM Encrypted
              </span>
            </div>
            <p className="mt-1 text-xs text-slate-500 sm:text-sm">
              OAuth 2.0 multi-account &amp; MCC manager integration. Refresh tokens stay strictly server-side and never reach client JavaScript.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {isAdmin && (
            <button
              type="button"
              disabled={discoveringMcc || syncing}
              onClick={() => void handleDiscoverMccAccounts()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 px-4 py-2.5 text-xs font-bold text-white shadow-glow-blue transition hover:from-blue-500 hover:to-indigo-500 active:scale-[0.99] disabled:opacity-60"
            >
              <IconRefresh
                className={`h-3.5 w-3.5 ${discoveringMcc ? 'animate-spin' : ''}`}
              />
              {discoveringMcc
                ? 'Scanning MCC...'
                : 'Discover New MCC Accounts'}
            </button>
          )}
          {isAdmin && (
            <button
              type="button"
              onClick={() => setShowConnectPanel((prev) => !prev)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200/90 bg-white px-4 py-2.5 text-xs font-semibold text-slate-700 shadow-sm transition hover:border-slate-300 hover:bg-slate-50"
            >
              <IconGoogle className="h-3.5 w-3.5" />
              {showConnectPanel ? 'Hide OAuth Form' : 'Link New Ads Account'}
            </button>
          )}
          {isSuperAdmin && (
            <button
              type="button"
              onClick={() => {
                setIssuedApiKey(null);
                setShowDealerModal(true);
              }}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200/90 bg-white px-4 py-2.5 text-xs font-semibold text-slate-800 shadow-sm transition hover:border-slate-300 hover:bg-slate-50"
            >
              <IconPlus className="h-3.5 w-3.5 text-slate-600" />
              Add Dealership
            </button>
          )}
        </div>
      </div>

      {/* Status Banner */}
      {banner && (
        <div
          className={`flex items-center justify-between gap-3 rounded-2xl border px-4 py-3 text-xs font-medium shadow-sm ${
            banner.type === 'success'
              ? 'border-emerald-200 bg-emerald-50/90 text-emerald-800'
              : 'border-rose-200 bg-rose-50/90 text-rose-800'
          }`}
        >
          <div className="flex items-center gap-2.5">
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
            className="rounded-lg p-1 text-current opacity-70 transition hover:opacity-100"
            aria-label="Dismiss banner"
          >
            <IconClose className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Telemetry Summary Strip */}
      <div className="grid grid-cols-2 gap-3.5 lg:grid-cols-4">
        <div className="rounded-2xl border border-slate-200/80 bg-white px-4 py-3.5 shadow-card">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Connected Accounts
          </div>
          <div className="mt-1 flex items-baseline justify-between gap-2">
            <span className="text-xl font-extrabold text-slate-900 tabular-nums">
              {connectedCount}{' '}
              <span className="text-xs font-semibold text-slate-400">
                / {accounts.length}
              </span>
            </span>
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
              Active
            </span>
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200/80 bg-white px-4 py-3.5 shadow-card">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Active Locations
          </div>
          <div className="mt-1 flex items-baseline justify-between gap-2">
            <span className="text-xl font-extrabold text-slate-900 tabular-nums">
              {dealers.length}
            </span>
            <span className="text-[11px] font-medium text-slate-500">
              Isolated portals
            </span>
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200/80 bg-white px-4 py-3.5 shadow-card">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Server Scheduler
          </div>
          <div className="mt-1 flex items-center justify-between gap-2">
            <span className="text-sm font-extrabold text-slate-900">
              {schedulerInfo?.enabled ? 'Daemon Active' : 'Cron Mode'}
            </span>
            <span className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-2 py-0.5 text-[10px] font-semibold text-blue-700">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-blue-500" />
              v26 REST
            </span>
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200/80 bg-white px-4 py-3.5 shadow-card">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Sync Cadence
          </div>
          <div className="mt-1 flex items-baseline justify-between gap-2">
            <span className="text-sm font-extrabold text-slate-900 tabular-nums">
              {schedulerInfo?.campaignSyncIntervalMinutes ?? 30}m Spend •{' '}
              {schedulerInfo?.leadSyncIntervalMinutes ?? 15}m Leads
            </span>
          </div>
        </div>
      </div>

      {/* OAuth 2.0 Connection Studio Card (Shown only when adding a new account or if 0 accounts exist) */}
      {isAdmin && (showConnectPanel || accounts.length === 0) && (
        <div className="relative overflow-hidden rounded-2xl border border-slate-200/80 bg-white p-6 shadow-card">
          <div className="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-blue-600 via-indigo-500 to-emerald-500" />
          <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-center">
            <div className="flex items-start gap-3.5">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-slate-200/80 bg-slate-50 shadow-sm">
                <IconGoogle className="h-5 w-5" />
              </div>
              <div>
                <h2 className="text-sm font-extrabold text-slate-900 sm:text-base">
                  Authorize Google Ads Account or MCC Manager
                </h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  Uses your Google Cloud Project&apos;s approved Google Ads API access tier (Sept 2026 developer-token-free standard).
                </p>
              </div>
            </div>
          </div>

          <div className="mt-5 grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:flex lg:flex-wrap lg:items-end">
            <div className="min-w-[230px] flex-1">
              <label className="mb-1.5 block text-[11px] font-bold uppercase tracking-wider text-slate-500">
                Target Dealership / Location
              </label>
              <select
                value={connectDealerId}
                onChange={(e) => setConnectDealerId(e.target.value)}
                className="w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 text-xs font-semibold text-slate-900 transition focus:border-blue-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/15"
              >
                {dealers.length === 0 && (
                  <option value="">Create a dealership first</option>
                )}
                {dealers.map((d) => (
                  <option key={d.id} value={String(d.id)}>
                    {d.dealerName} ({d.dealerCode})
                  </option>
                ))}
              </select>
            </div>

            <div className="min-w-[200px]">
              <label className="mb-1.5 block text-[11px] font-bold uppercase tracking-wider text-slate-500">
                Optional MCC Manager ID
              </label>
              <input
                type="text"
                value={optionalMccId}
                onChange={(e) => setOptionalMccId(e.target.value)}
                placeholder="217-464-8007 (optional)"
                className="w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 font-mono text-xs text-slate-900 placeholder:font-sans placeholder:text-slate-400 transition focus:border-blue-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/15"
              />
            </div>

            <button
              type="button"
              disabled={!connectDealerId}
              onClick={() => handleStartOAuth()}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 px-5 py-2.5 text-xs font-bold text-white shadow-glow-blue transition hover:from-blue-500 hover:to-indigo-500 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-50"
            >
              <IconGoogle className="h-4 w-4 rounded-full bg-white p-0.5" />
              Connect with Google OAuth 2.0
            </button>

            <button
              type="button"
              onClick={() => setShowManualModal(true)}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-200/90 bg-white px-4 py-2.5 text-xs font-semibold text-slate-700 shadow-sm transition hover:border-slate-300 hover:bg-slate-50"
            >
              <IconKey className="h-3.5 w-3.5 text-slate-500" />
              Connect by Customer ID
            </button>
          </div>
        </div>
      )}

      {/* Connected Google Ads Accounts Table */}
      <div className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-card">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-5 py-4">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-extrabold text-slate-900">
              Linked Google Ads Accounts
            </h2>
            <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-bold text-slate-700 tabular-nums">
              {accounts.length}
            </span>
          </div>
          <span className="text-[11px] text-slate-400">
            Click <strong>Reconnect</strong> on any row to refresh OAuth 2.0 authorization
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200/80 bg-slate-50/80 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                <th className="px-5 py-3.5">Dealership</th>
                <th className="px-3 py-3.5">Google Ads Account</th>
                <th className="px-3 py-3.5">Customer ID / MCC</th>
                <th className="px-3 py-3.5">Locale</th>
                <th className="px-3 py-3.5">Status</th>
                <th className="px-3 py-3.5">Last Synced</th>
                <th className="px-5 py-3.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {accounts.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-5 py-14 text-center">
                    <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-2xl bg-slate-100 text-slate-400">
                      <IconAccounts className="h-5 w-5" />
                    </div>
                    <div className="mt-3 text-sm font-semibold text-slate-700">
                      No Google Ads accounts linked yet
                    </div>
                    <p className="mt-1 text-xs text-slate-400">
                      Use the OAuth 2.0 connection studio above to link your MCC or child accounts.
                    </p>
                  </td>
                </tr>
              ) : (
                accounts.map((acct) => (
                  <tr
                    key={acct.id}
                    className="transition-colors hover:bg-slate-50/80"
                  >
                    <td className="px-5 py-3.5">
                      <div className="inline-flex items-center gap-1.5 font-semibold text-slate-800">
                        <IconBuilding className="h-3.5 w-3.5 text-slate-400" />
                        <span>{acct.dealerName}</span>
                      </div>
                    </td>

                    <td className="px-3 py-3.5">
                      <div className="font-bold text-slate-900">
                        {acct.accountName}
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400">
                        {acct.oauthEmail ? (
                          <span>{acct.oauthEmail}</span>
                        ) : acct.hasOAuthToken ? (
                          <span className="font-medium text-emerald-600">
                            Encrypted OAuth Token Active
                          </span>
                        ) : (
                          <span className="font-medium text-emerald-600">
                            Active · MySQL Synced
                          </span>
                        )}
                      </div>
                    </td>

                    <td className="px-3 py-3.5">
                      <div className="font-mono font-semibold text-slate-800 tabular-nums">
                        {acct.formattedCustomerId}
                      </div>
                      {acct.managerCustomerId && (
                        <div className="mt-0.5 font-mono text-[10px] text-slate-500">
                          MCC {formatCustomerId(acct.managerCustomerId)}
                        </div>
                      )}
                      {acct.isManagerAccount && (
                        <span className="mt-1 inline-flex rounded-md border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 text-[10px] font-bold text-indigo-700">
                          Manager (MCC)
                        </span>
                      )}
                    </td>

                    <td className="px-3 py-3.5 text-slate-700">
                      <div className="font-bold">{acct.currencyCode}</div>
                      <div className="text-[11px] text-slate-400">
                        {acct.timezone}
                      </div>
                    </td>

                    <td className="px-3 py-3.5">
                      <ConnectionBadge status={acct.connectionStatus} />
                      {acct.lastErrorMessage && (
                        <div
                          title={acct.lastErrorMessage}
                          className="mt-1 max-w-[210px] truncate text-[10px] font-medium text-rose-600"
                        >
                          {acct.lastErrorMessage}
                        </div>
                      )}
                    </td>

                    <td className="px-3 py-3.5 text-slate-600 tabular-nums">
                      {acct.lastSyncedAt ? (
                        <div>
                          <div className="inline-flex items-center gap-1 font-medium text-slate-700">
                            <IconClock className="h-3 w-3 text-slate-400" />
                            {acct.lastSyncedAt.slice(0, 10)}
                          </div>
                          <div className="text-[11px] text-slate-400">
                            {acct.lastSyncedAt.slice(11, 16)} UTC
                          </div>
                        </div>
                      ) : (
                        <span className="text-slate-400">Never</span>
                      )}
                    </td>

                    <td className="px-5 py-3.5 text-right">
                      {isAdmin && (
                        <div className="flex flex-wrap justify-end gap-1.5">
                          {acct.connectionStatus === 'connected' &&
                            !acct.isManagerAccount && (
                              <>
                                <button
                                  type="button"
                                  disabled={syncing}
                                  onClick={async () => {
                                    await triggerSync({
                                      accountId: acct.id,
                                      syncType: 'incremental',
                                    });
                                    await loadSyncStatus();
                                  }}
                                  className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1 text-[11px] font-bold text-blue-700 transition hover:bg-blue-100 disabled:opacity-50"
                                >
                                  <IconRefresh
                                    className={`h-3 w-3 ${
                                      syncing ? 'animate-spin' : ''
                                    }`}
                                  />
                                  Sync
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setBackfillAccountId(acct.id)}
                                  className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 transition hover:bg-slate-50"
                                >
                                  Backfill
                                </button>
                              </>
                            )}
                          <button
                            type="button"
                            onClick={() => setWebhookModalAccountId(acct.id)}
                            className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition ${
                              acct.hasWebhookSecret
                                ? 'border-emerald-200 bg-emerald-50/70 text-emerald-700 hover:bg-emerald-100/70'
                                : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                            }`}
                          >
                            {acct.hasWebhookSecret
                              ? 'Webhook Key ✓'
                              : 'Webhook Key'}
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              handleStartOAuth(acct.id, acct.dealerId)
                            }
                            className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1 text-[11px] font-bold text-amber-800 transition hover:bg-amber-100"
                          >
                            Reconnect
                          </button>
                          {acct.connectionStatus !== 'disconnected' && (
                            <button
                              type="button"
                              onClick={() =>
                                void handleDisconnect(acct.id, acct.accountName)
                              }
                              className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-[11px] font-bold text-rose-700 transition hover:bg-rose-100"
                            >
                              Disconnect
                            </button>
                          )}
                        </div>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Automatic Server-Side Synchronization Audit Logs */}
      <div className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-card">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-4">
          <div>
            <h2 className="text-sm font-extrabold text-slate-900">
              Synchronization Audit Ledger
            </h2>
            {schedulerInfo && (
              <p className="mt-0.5 text-xs text-slate-500">
                Server-Side Scheduler:{' '}
                <strong className="text-slate-700">
                  {schedulerInfo.enabled ? 'Active' : 'External Cron Mode'}
                </strong>{' '}
                — Campaigns &amp; Daily Spend every{' '}
                <span className="font-semibold text-slate-700 tabular-nums">
                  {schedulerInfo.campaignSyncIntervalMinutes}m
                </span>{' '}
                • Call &amp; Form Leads every{' '}
                <span className="font-semibold text-slate-700 tabular-nums">
                  {schedulerInfo.leadSyncIntervalMinutes}m
                </span>
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={() => void loadSyncStatus()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 shadow-sm transition hover:bg-slate-50"
          >
            <IconRefresh className="h-3.5 w-3.5 text-slate-500" />
            Refresh Logs
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200/80 bg-slate-50/80 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                <th className="px-5 py-3">Job ID</th>
                <th className="px-3 py-3">Account</th>
                <th className="px-3 py-3">Sync Type</th>
                <th className="px-3 py-3">Status</th>
                <th className="px-3 py-3 text-right">Records</th>
                <th className="px-3 py-3">Started (UTC)</th>
                <th className="px-5 py-3">Outcome / Diagnostic</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {syncLogs.length === 0 ? (
                <tr>
                  <td
                    colSpan={7}
                    className="px-5 py-12 text-center text-xs text-slate-400"
                  >
                    No synchronization jobs recorded yet.
                  </td>
                </tr>
              ) : (
                syncLogs.map((log) => (
                  <tr
                    key={log.id}
                    className="transition-colors hover:bg-slate-50/70"
                  >
                    <td className="px-5 py-3 font-mono text-[11px] text-slate-500 tabular-nums">
                      #{log.id}
                    </td>
                    <td className="px-3 py-3 font-semibold text-slate-900">
                      {log.accountName || '—'}{' '}
                      {log.customerId && (
                        <span className="font-mono text-[11px] font-normal text-slate-400">
                          ({formatCustomerId(log.customerId)})
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-3">
                      <span className="rounded-md border border-slate-200 bg-slate-100/80 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-slate-700">
                        {log.syncType.replace(/_/g, ' ')}
                      </span>
                    </td>
                    <td className="px-3 py-3">
                      <SyncStatusBadge status={log.syncStatus} />
                    </td>
                    <td className="px-3 py-3 text-right font-bold text-slate-900 tabular-nums">
                      {formatNumber(log.recordsProcessed)}
                    </td>
                    <td className="px-3 py-3 font-mono text-[11px] text-slate-600 tabular-nums">
                      {log.startedAt.slice(0, 19)}
                    </td>
                    <td className="max-w-xs truncate px-5 py-3 text-slate-500">
                      {log.errorMessage ? (
                        <span
                          title={log.errorMessage}
                          className="font-medium text-rose-600"
                        >
                          {log.errorMessage}
                        </span>
                      ) : (
                        <span className="text-emerald-700 font-medium">
                          Completed cleanly
                        </span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* MCC Account Discovery Popup */}
      <PopupModal
        open={Boolean(discoveryKey && discoveredAccounts.length > 0)}
        onClose={() => {
          setDiscoveryKey(null);
          router.replace('/dashboard/accounts');
        }}
        disableClose={linkingDiscovery}
        maxWidthClass="max-w-xl"
        title="Select Google Ads Accounts to Link"
        subtitle={
          <>
            Authorized as{' '}
            <strong className="text-slate-800">
              {discoveryEmail || 'Google User'}
            </strong>
            . Select the accounts or MCC child accounts to synchronize:
          </>
        }
        footer={
          <div className="flex w-full justify-end gap-2.5">
            <button
              type="button"
              onClick={() => {
                setDiscoveryKey(null);
                router.replace('/dashboard/accounts');
              }}
              className="rounded-xl border border-slate-200 bg-white px-4 py-2 font-semibold text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={
                linkingDiscovery || selectedDiscoveredIds.length === 0
              }
              onClick={() => void handleCompleteDiscovery()}
              className="rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 px-5 py-2 font-semibold text-white shadow-glow-blue transition hover:from-blue-500 hover:to-indigo-500 disabled:opacity-50"
            >
              {linkingDiscovery
                ? 'Connecting...'
                : `Connect ${selectedDiscoveredIds.length} Account(s)`}
            </button>
          </div>
        }
      >
        <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
          {discoveredAccounts.map((item) => {
            const checked = selectedDiscoveredIds.includes(item.customerId);
            const isAlreadyLinked = alreadyLinkedIds.includes(item.customerId);
            return (
              <label
                key={item.customerId}
                className={`flex cursor-pointer items-center justify-between rounded-xl border p-3.5 transition ${
                  checked
                    ? 'border-blue-300 bg-blue-50/40'
                    : 'border-slate-200 hover:bg-slate-50'
                }`}
              >
                <div className="flex items-center gap-3">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={(e) => {
                      if (e.target.checked) {
                        setSelectedDiscoveredIds((prev) => [
                          ...prev,
                          item.customerId,
                        ]);
                      } else {
                        setSelectedDiscoveredIds((prev) =>
                          prev.filter((id) => id !== item.customerId)
                        );
                      }
                    }}
                    className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                  />
                  <div>
                    <div className="flex flex-wrap items-center gap-2 font-bold text-slate-900">
                      <span>{item.accountName}</span>
                      {!item.isManager && !isAlreadyLinked && (
                        <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-emerald-700">
                          New
                        </span>
                      )}
                      {!item.isManager && isAlreadyLinked && (
                        <span className="rounded-full border border-slate-200 bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-500">
                          Linked
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 text-[11px] text-slate-500">
                      <span className="font-mono">
                        {formatCustomerId(item.customerId)}
                      </span>{' '}
                      • {item.currencyCode} • {item.timezone}
                      {item.managerCustomerId
                        ? ` • MCC ${formatCustomerId(item.managerCustomerId)}`
                        : ''}
                    </div>
                  </div>
                </div>
                {item.isManager && (
                  <span className="rounded-md border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[10px] font-bold text-indigo-700">
                    MCC Manager
                  </span>
                )}
              </label>
            );
          })}
        </div>
      </PopupModal>

      {/* Manual Refresh Token + Customer ID Popup */}
      <PopupModal
        open={showManualModal}
        onClose={() => setShowManualModal(false)}
        disableClose={manualSaving}
        maxWidthClass="max-w-md"
        title="Connect Google Ads by Customer ID"
        subtitle="Verifies live Google Ads REST v26 access using your connected MCC OAuth token, Service Account, or a custom Refresh Token."
      >
        <form onSubmit={handleManualConnect} className="space-y-3.5">
          <div>
            <label className="mb-1 block font-semibold text-slate-700">
              Google Ads Customer ID (10 digits) *
            </label>
            <input
              required
              value={manualCustomerId}
              onChange={(e) => setManualCustomerId(e.target.value)}
              placeholder="733-733-1905"
              className="w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2.5 font-mono focus:border-blue-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/15"
            />
          </div>
          <div>
            <label className="mb-1 block font-semibold text-slate-700">
              Manager Customer ID (MCC, defaults to 217-464-8007)
            </label>
            <input
              value={manualMccId}
              onChange={(e) => setManualMccId(e.target.value)}
              placeholder="217-464-8007 (auto-detected if blank)"
              className="w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2.5 font-mono focus:border-blue-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/15"
            />
          </div>
          {isSuperAdmin && (
            <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-blue-200/80 bg-blue-50/50 p-3">
              <input
                type="checkbox"
                checked={manualAutoProvision}
                onChange={(e) => setManualAutoProvision(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
              />
              <div>
                <div className="font-bold text-slate-900">
                  Auto-create dedicated Dealership &amp; Portal Login
                </div>
                <div className="mt-0.5 text-[11px] text-slate-500">
                  Creates an isolated clinic workspace so this new account appears separately in the Dealership filter and Access table.
                </div>
              </div>
            </label>
          )}
          <div>
            <label className="mb-1 block font-semibold text-slate-700">
              OAuth 2.0 Refresh Token (Optional if MCC / Service Account active)
            </label>
            <input
              type="password"
              value={manualRefreshToken}
              onChange={(e) => setManualRefreshToken(e.target.value)}
              placeholder="Leave blank to reuse connected MCC credential"
              className="w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2.5 font-mono focus:border-blue-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/15"
            />
          </div>
          <div>
            <label className="mb-1 block font-semibold text-slate-700">
              Google Lead Form Webhook Key (Optional)
            </label>
            <input
              type="password"
              value={manualWebhookSecret}
              onChange={(e) => setManualWebhookSecret(e.target.value)}
              placeholder="Optional google_key for Lead Form Webhooks"
              className="w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2.5 focus:border-blue-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/15"
            />
          </div>

          <div className="flex justify-end gap-2.5 border-t border-slate-100 pt-4">
            <button
              type="button"
              onClick={() => setShowManualModal(false)}
              className="rounded-xl border border-slate-200 bg-white px-4 py-2 font-semibold text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={manualSaving}
              className="rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 px-5 py-2 font-semibold text-white shadow-glow-blue transition hover:from-blue-500 hover:to-indigo-500 disabled:opacity-50"
            >
              {manualSaving
                ? 'Verifying with Google Ads...'
                : 'Verify & Connect'}
            </button>
          </div>
        </form>
      </PopupModal>

      {/* Historical Backfill Popup */}
      <PopupModal
        open={backfillAccountId !== null}
        onClose={() => setBackfillAccountId(null)}
        maxWidthClass="max-w-md"
        title="Historical GAQL Backfill"
        subtitle="Idempotently backfill daily campaign spend, performance, and available leads."
        footer={
          <div className="flex w-full justify-end gap-2.5">
            <button
              type="button"
              onClick={() => setBackfillAccountId(null)}
              className="rounded-xl border border-slate-200 bg-white px-4 py-2 font-semibold text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={syncing || backfillAccountId === null}
              onClick={async () => {
                if (backfillAccountId === null) return;
                const id = backfillAccountId;
                setBackfillAccountId(null);
                await triggerSync({
                  accountId: id,
                  syncType: 'historical',
                  startDate: backfillStart,
                  endDate: backfillEnd,
                });
                await loadSyncStatus();
              }}
              className="rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 px-5 py-2 font-semibold text-white shadow-glow-blue transition hover:from-blue-500 hover:to-indigo-500 disabled:opacity-50"
            >
              Start Historical Sync
            </button>
          </div>
        }
      >
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="mb-1 flex items-center gap-1 font-semibold text-slate-700">
              <IconCalendar className="h-3.5 w-3.5 text-slate-400" />
              Start Date
            </label>
            <input
              type="date"
              value={backfillStart}
              onChange={(e) => setBackfillStart(e.target.value)}
              className="w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2 font-medium focus:border-blue-500 focus:bg-white focus:outline-none"
            />
          </div>
          <div>
            <label className="mb-1 flex items-center gap-1 font-semibold text-slate-700">
              <IconCalendar className="h-3.5 w-3.5 text-slate-400" />
              End Date
            </label>
            <input
              type="date"
              value={backfillEnd}
              onChange={(e) => setBackfillEnd(e.target.value)}
              className="w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2 font-medium focus:border-blue-500 focus:bg-white focus:outline-none"
            />
          </div>
        </div>
      </PopupModal>

      {/* Webhook Secret Popup */}
      <PopupModal
        open={webhookModalAccountId !== null}
        onClose={() => setWebhookModalAccountId(null)}
        maxWidthClass="max-w-md"
        title="Lead Form Webhook Secret (google_key)"
        subtitle="Validates incoming Google Ads Lead Form webhook payloads. Encrypted with AES-256-GCM."
      >
        <form onSubmit={handleSaveWebhookSecret} className="space-y-4">
          <input
            type="password"
            value={webhookSecretInput}
            onChange={(e) => setWebhookSecretInput(e.target.value)}
            placeholder="Enter google_key secret (leave blank to clear)"
            className="w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 font-mono focus:border-blue-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/15"
          />

          <div className="flex justify-end gap-2.5 border-t border-slate-100 pt-3">
            <button
              type="button"
              onClick={() => setWebhookModalAccountId(null)}
              className="rounded-xl border border-slate-200 bg-white px-4 py-2 font-semibold text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 px-5 py-2 font-semibold text-white shadow-glow-blue hover:from-blue-500 hover:to-indigo-500"
            >
              Save Secret
            </button>
          </div>
        </form>
      </PopupModal>

      {/* Add Dealership Popup (Super Admin) */}
      <PopupModal
        open={showDealerModal}
        onClose={() => {
          setIssuedApiKey(null);
          setShowDealerModal(false);
        }}
        maxWidthClass="max-w-md"
        title="Add Dealership / Clinic Location"
        subtitle="Provisions a dedicated tenant workspace and website API key."
      >
        {issuedApiKey ? (
          <div className="space-y-4">
            <div className="rounded-2xl border border-emerald-200 bg-emerald-50/90 p-4 text-emerald-950">
              <div className="flex items-center gap-2 font-bold text-emerald-800">
                <IconCheckCircle className="h-4 w-4 text-emerald-600" />
                Dealership Workspace Created
              </div>
              <p className="mt-1.5 text-emerald-800/90">
                Copy this Website Lead Intake API Key (
                <code className="font-mono font-semibold">
                  X-Dealer-Api-Key
                </code>
                ) now. Only its SHA-256 hash is stored in MySQL:
              </p>
              <div className="mt-2.5 select-all break-all rounded-xl border border-emerald-200 bg-white p-3 font-mono text-[11px] font-bold text-slate-900">
                {issuedApiKey}
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setIssuedApiKey(null);
                setShowDealerModal(false);
              }}
              className="w-full rounded-xl bg-slate-900 py-2.5 font-semibold text-white transition hover:bg-slate-800"
            >
              Done
            </button>
          </div>
        ) : (
          <form onSubmit={handleCreateDealer} className="space-y-3.5">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block font-semibold text-slate-700">
                  Dealership Name *
                </label>
                <input
                  required
                  value={newDealerName}
                  onChange={(e) => setNewDealerName(e.target.value)}
                  placeholder="Main Street Dental"
                  className="w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2 focus:border-blue-500 focus:bg-white focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block font-semibold text-slate-700">
                  Dealer Code *
                </label>
                <input
                  required
                  value={newDealerCode}
                  onChange={(e) => setNewDealerCode(e.target.value)}
                  placeholder="MAIN-ST"
                  className="w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2 font-mono focus:border-blue-500 focus:bg-white focus:outline-none"
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block font-semibold text-slate-700">
                  Brand / Specialty
                </label>
                <input
                  value={newDealerBrand}
                  onChange={(e) => setNewDealerBrand(e.target.value)}
                  placeholder="Dental / Automotive"
                  className="w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2 focus:border-blue-500 focus:bg-white focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block font-semibold text-slate-700">
                  City
                </label>
                <input
                  value={newDealerCity}
                  onChange={(e) => setNewDealerCity(e.target.value)}
                  placeholder="Weatherford, TX"
                  className="w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2 focus:border-blue-500 focus:bg-white focus:outline-none"
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block font-semibold text-slate-700">
                  Default Currency (ISO)
                </label>
                <input
                  required
                  maxLength={3}
                  value={newDealerCurrency}
                  onChange={(e) =>
                    setNewDealerCurrency(e.target.value.toUpperCase())
                  }
                  placeholder="USD"
                  className="w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2 font-mono focus:border-blue-500 focus:bg-white focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block font-semibold text-slate-700">
                  IANA Timezone
                </label>
                <input
                  required
                  value={newDealerTimezone}
                  onChange={(e) => setNewDealerTimezone(e.target.value)}
                  placeholder="America/Chicago"
                  className="w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2 focus:border-blue-500 focus:bg-white focus:outline-none"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2.5 border-t border-slate-100 pt-4">
              <button
                type="button"
                onClick={() => setShowDealerModal(false)}
                className="rounded-xl border border-slate-200 bg-white px-4 py-2 font-semibold text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 px-5 py-2 font-semibold text-white shadow-glow-blue hover:from-blue-500 hover:to-indigo-500"
              >
                Create Dealership
              </button>
            </div>
          </form>
        )}
      </PopupModal>
    </div>
  );
}

function ConnectionBadge({ status }: { status: string }) {
  const styles =
    status === 'connected'
      ? {
          pill: 'border-emerald-200 bg-emerald-50 text-emerald-700',
          dot: 'bg-emerald-500',
        }
      : status === 'expired'
        ? {
            pill: 'border-amber-200 bg-amber-50 text-amber-700',
            dot: 'bg-amber-500',
          }
        : status === 'error'
          ? {
              pill: 'border-rose-200 bg-rose-50 text-rose-700',
              dot: 'bg-rose-500',
            }
          : {
              pill: 'border-slate-200 bg-slate-100 text-slate-600',
              dot: 'bg-slate-400',
            };

  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wide ${styles.pill}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${styles.dot}`} />
      {status}
    </span>
  );
}

function SyncStatusBadge({ status }: { status: string }) {
  const styles =
    status === 'completed'
      ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
      : status === 'running'
        ? 'border-blue-200 bg-blue-50 text-blue-700'
        : status === 'partial'
          ? 'border-amber-200 bg-amber-50 text-amber-700'
          : 'border-rose-200 bg-rose-50 text-rose-700';

  return (
    <span
      className={`inline-flex rounded-full border px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wide ${styles}`}
    >
      {status}
    </span>
  );
}
