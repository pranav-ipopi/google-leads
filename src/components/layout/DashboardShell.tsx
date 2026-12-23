'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useDashboard } from '@/components/layout/DashboardContext';
import { NotificationCenter } from '@/components/layout/NotificationCenter';
import {
  IconAccounts,
  IconAlertTriangle,
  IconBuilding,
  IconCalendar,
  IconCampaigns,
  IconCheckCircle,
  IconClose,
  IconDashboard,
  IconGoogle,
  IconKey,
  IconLeads,
  IconLogout,
  IconMenu,
  IconRefresh,
  IconShieldUsers,
} from '@/components/ui/Icons';
import { IpopiLogo } from '@/components/ui/IpopiLogo';
import type { DateRangePreset } from '@/types/ads';

type HeaderDateOption = DateRangePreset | 'single_date';

const DATE_FILTER_OPTIONS: Array<{ value: HeaderDateOption; label: string }> = [
  { value: 'today', label: 'Today' },
  { value: 'yesterday', label: 'Yesterday' },
  { value: 'this_week', label: 'This Week' },
  { value: 'last_7_days', label: 'Last 7 Days' },
  { value: 'this_month', label: 'This Month' },
  { value: 'last_month', label: 'Last Month' },
  { value: 'last_30_days', label: 'Last 30 Days' },
  { value: 'single_date', label: 'Specific Date' },
  { value: 'custom', label: 'Custom Range' },
];

const NAV_ITEMS = [
  {
    href: '/dashboard',
    label: 'Overview & Analytics',
    group: 'analytics',
    superAdminOnly: false,
    icon: IconDashboard,
  },
  {
    href: '/dashboard/campaigns',
    label: 'Campaigns',
    group: 'analytics',
    superAdminOnly: false,
    icon: IconCampaigns,
  },
  {
    href: '/dashboard/leads',
    label: 'Leads CRM',
    group: 'analytics',
    superAdminOnly: false,
    icon: IconLeads,
  },
  {
    href: '/dashboard/form-reports',
    label: 'Website Form Reports',
    group: 'analytics',
    superAdminOnly: true,
    icon: IconLeads,
  },
  {
    href: '/dashboard/accounts',
    label: 'Accounts & Sync',
    group: 'admin',
    superAdminOnly: true,
    icon: IconAccounts,
  },
  {
    href: '/dashboard/access',
    label: 'Dealership Access',
    group: 'admin',
    superAdminOnly: true,
    icon: IconShieldUsers,
  },
  {
    href: '/dashboard/webhooks',
    label: 'Dental Webhooks',
    group: 'admin',
    superAdminOnly: true,
    icon: IconKey,
  },
] as const;

function getInitials(name: string): string {
  const parts = (name || 'U').trim().split(/\s+/);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return (parts[0]?.slice(0, 2) || 'AD').toUpperCase();
}

export function DashboardShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [customDateMode, setCustomDateMode] = useState<'single' | 'range'>(
    'range'
  );

  const {
    user,
    dealers,
    accounts,
    clientAccounts,
    selectedDealerId,
    setSelectedDealerId,
    selectedAccountId,
    setSelectedAccountId,
    selectClientAccount,
    formatAccountOptionLabel,
    datePreset,
    setDatePreset,
    customStartDate,
    setCustomStartDate,
    customEndDate,
    setCustomEndDate,
    syncing,
    syncNotice,
    clearSyncNotice,
  } = useDashboard();

  const selectedDateOption: HeaderDateOption =
    datePreset === 'custom'
      ? customDateMode === 'single'
        ? 'single_date'
        : 'custom'
      : datePreset;

  function handleDateOptionChange(value: HeaderDateOption) {
    if (value === 'single_date') {
      setCustomDateMode('single');
      const targetDate = customEndDate || customStartDate;
      if (targetDate) {
        setCustomStartDate(targetDate);
        setCustomEndDate(targetDate);
      }
      setDatePreset('custom');
      return;
    }

    if (value === 'custom') {
      setCustomDateMode('range');
      if (customStartDate && customEndDate && customStartDate > customEndDate) {
        setCustomStartDate(customEndDate);
      }
      setDatePreset('custom');
      return;
    }

    setDatePreset(value);
  }

  function handleSingleDateChange(val: string) {
    if (!val) return;
    setCustomStartDate(val);
    setCustomEndDate(val);
  }

  function handleCustomStartChange(val: string) {
    if (!val) return;
    setCustomStartDate(val);
    if (customEndDate && val > customEndDate) {
      setCustomEndDate(val);
    }
  }

  function handleCustomEndChange(val: string) {
    if (!val) return;
    setCustomEndDate(val);
    if (customStartDate && val < customStartDate) {
      setCustomStartDate(val);
    }
  }

  const isSuperAdmin = user.role === 'super_admin';
  const nonDentalPattern =
    /\b(lamborghini|toyota|hyundai|maruti|maruthi|mahindra|volkswagen|honda|chevrolet|nissan|kia|bmw|mercedes|audi|auto\s+transport|able\s+auto|automotive|motors|car\s+dealer|car\s+dealership|prepaid\s+ads|trucking|logistics)\b/i;
  const dentalPattern =
    /\b(dental|dentist|dentistry|dentists|smile|smiles|orthodont\w*|implant\w*|invisalign|bryan-navasota|brownfiled|brownfield)\b/i;
  const isDentalClientUser =
    !isSuperAdmin &&
    dealers.some((d) => {
      const combined = `${d.dealerName || ''} ${d.brand || ''} ${d.websiteDomain || ''}`;
      return !nonDentalPattern.test(combined) && dentalPattern.test(combined);
    });

  const analyticsNav = NAV_ITEMS.filter(
    (item) =>
      item.group === 'analytics' &&
      (!item.superAdminOnly ||
        isSuperAdmin ||
        ((item.href as string) === '/dashboard/form-reports' &&
          isDentalClientUser))
  );
  const adminNav = NAV_ITEMS.filter(
    (item) => item.group === 'admin' && (!item.superAdminOnly || isSuperAdmin)
  );

  const filteredAccounts = accounts.filter(
    (a) =>
      !a.isManagerAccount &&
      (selectedDealerId === 'all' || String(a.dealerId) === selectedDealerId)
  );

  const isSingleDealershipUser = !isSuperAdmin && dealers.length === 1;
  const singleDealer = isSingleDealershipUser ? dealers[0] : null;

  async function handleLogout() {
    await fetch('/api/auth/logout', { method: 'POST' });
    router.push('/login');
    router.refresh();
  }

  const sidebarContent = (
    <div className="flex h-full flex-col justify-between bg-[#0B1120] text-slate-300">
      <div>
        {/* Brand Header */}
        <div className="flex items-center justify-between gap-2 border-b border-white/[0.07] bg-[#0B1120] px-5 py-4">
          <Link
            href="/dashboard"
            onClick={() => setMobileOpen(false)}
            className="flex flex-1 items-center justify-center"
            aria-label="ipopi Google Ads Leads home"
          >
            <IpopiLogo
              variant="dark"
              className="h-11 w-auto max-w-full object-contain"
            />
          </Link>

          <button
            type="button"
            onClick={() => setMobileOpen(false)}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-white/10 hover:text-white lg:hidden"
            aria-label="Close navigation"
          >
            <IconClose className="h-4 w-4" />
          </button>
        </div>

        {/* Navigation Sections */}
        <div className="space-y-6 px-3.5 py-6">
          <div>
            <div className="mb-2 px-3 text-[10px] font-bold uppercase tracking-[0.14em] text-slate-500">
              Analytics &amp; CRM
            </div>
            <nav className="space-y-1">
              {analyticsNav.map((item) => {
                const Icon = item.icon;
                const isActive =
                  item.href === '/dashboard'
                    ? pathname === '/dashboard'
                    : pathname.startsWith(item.href);
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    onClick={() => setMobileOpen(false)}
                    className={`group relative flex items-center gap-3 rounded-xl px-3.5 py-2.5 text-[13px] font-semibold transition ${isActive
                        ? 'bg-gradient-to-r from-blue-600/20 to-indigo-600/10 text-white ring-1 ring-blue-500/30'
                        : 'text-slate-400 hover:bg-white/[0.05] hover:text-slate-100'
                      }`}
                  >
                    {isActive && (
                      <span className="absolute left-0 top-1/2 h-5 w-1 -translate-y-1/2 rounded-r-full bg-blue-400 shadow-[0_0_8px_#60a5fa]" />
                    )}
                    <Icon
                      className={`h-4 w-4 shrink-0 transition ${isActive
                          ? 'text-blue-400'
                          : 'text-slate-400 group-hover:text-slate-200'
                        }`}
                    />
                    <span>{item.label}</span>
                  </Link>
                );
              })}
            </nav>
          </div>

          {adminNav.length > 0 && (
            <div>
              <div className="mb-2 px-3 text-[10px] font-bold uppercase tracking-[0.14em] text-slate-500">
                {isSuperAdmin ? 'Administration' : 'Website Integration'}
              </div>
              <nav className="space-y-1">
                {adminNav.map((item) => {
                  const Icon = item.icon;
                  const isActive = pathname.startsWith(item.href);
                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                      onClick={() => setMobileOpen(false)}
                      className={`group relative flex items-center gap-3 rounded-xl px-3.5 py-2.5 text-[13px] font-semibold transition ${isActive
                          ? 'bg-gradient-to-r from-blue-600/20 to-indigo-600/10 text-white ring-1 ring-blue-500/30'
                          : 'text-slate-400 hover:bg-white/[0.05] hover:text-slate-100'
                        }`}
                    >
                      {isActive && (
                        <span className="absolute left-0 top-1/2 h-5 w-1 -translate-y-1/2 rounded-r-full bg-blue-400 shadow-[0_0_8px_#60a5fa]" />
                      )}
                      <Icon
                        className={`h-4 w-4 shrink-0 transition ${isActive
                            ? 'text-blue-400'
                            : 'text-slate-400 group-hover:text-slate-200'
                          }`}
                      />
                      <span>{item.label}</span>
                    </Link>
                  );
                })}
              </nav>
            </div>
          )}
        </div>
      </div>

      {/* Bottom User Identity Card */}
      <div className="border-t border-white/[0.07] p-4">
        <div className="rounded-xl border border-white/[0.07] bg-white/[0.03] p-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2.5">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-slate-700 to-slate-800 text-xs font-bold text-white ring-1 ring-white/10">
                {getInitials(user.fullName)}
              </div>
              <div className="min-w-0">
                <div className="truncate text-xs font-bold text-white">
                  {user.fullName}
                </div>
                <div className="truncate text-[10px] font-semibold uppercase tracking-wider text-blue-400">
                  {isSuperAdmin ? 'Super Admin' : 'Dealership Portal'}
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={handleLogout}
              title="Sign Out"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/10 bg-white/[0.04] text-slate-400 transition hover:border-rose-500/40 hover:bg-rose-500/15 hover:text-rose-300"
            >
              <IconLogout className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="mt-2.5 flex items-center justify-between px-1 text-[11px] text-slate-500">
          <span>&copy; {new Date().getFullYear()} ipopi</span>
          <Link
            href="/privacy-policy"
            onClick={() => setMobileOpen(false)}
            className="font-semibold text-slate-400 transition hover:text-white hover:underline"
          >
            Privacy Policy
          </Link>
        </div>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-screen">
      {/* Desktop Fixed Sidebar */}
      <aside className="fixed inset-y-0 left-0 z-40 hidden w-64 lg:block">
        {sidebarContent}
      </aside>

      {/* Mobile Slide-Over Sidebar */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div
            className="fixed inset-0 bg-slate-900/45"
            onClick={() => setMobileOpen(false)}
          />
          <aside className="relative z-10 w-72 max-w-[85vw] shadow-2xl">
            {sidebarContent}
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col lg:pl-64">
        {/* Sticky Frosted Glass Command Header */}
        <header className="sticky top-0 z-30 border-b border-slate-200/80 bg-white/85 backdrop-blur-md">
          <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6 lg:px-8">
            {/* Left: Mobile Menu + Account Scoping Controls */}
            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={() => setMobileOpen(true)}
                className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-700 shadow-sm hover:bg-slate-50 lg:hidden"
                aria-label="Open menu"
              >
                <IconMenu className="h-5 w-5" />
              </button>

              {isSuperAdmin ? (
                <>
                  <div className="relative flex items-center">
                    <IconBuilding className="pointer-events-none absolute left-3 h-3.5 w-3.5 text-slate-400" />
                    <select
                      value={selectedDealerId}
                      onChange={(e) => setSelectedDealerId(e.target.value)}
                      aria-label="Filter by dealership"
                      className="h-9 rounded-xl border border-slate-200/90 bg-white pl-8 pr-7 text-xs font-semibold text-slate-800 shadow-sm transition hover:border-slate-300 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/15"
                    >
                      <option value="all">
                        All Dealerships ({dealers.length})
                      </option>
                      {dealers.map((d) => (
                        <option key={d.id} value={String(d.id)}>
                          {d.dealerName} ({d.currencyCode})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="relative flex items-center">
                    <IconGoogle className="pointer-events-none absolute left-3 h-3.5 w-3.5" />
                    <select
                      value={selectedAccountId}
                      onChange={(e) => setSelectedAccountId(e.target.value)}
                      aria-label="Filter by Google Ads account"
                      className="h-9 max-w-[260px] truncate rounded-xl border border-slate-200/90 bg-white pl-8 pr-7 text-xs font-semibold text-slate-800 shadow-sm transition hover:border-slate-300 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/15"
                    >
                      <option value="all">
                        All Google Ads ({filteredAccounts.length})
                      </option>
                      {filteredAccounts.map((acct) => (
                        <option key={acct.id} value={String(acct.id)}>
                          {acct.accountName} · {acct.formattedCustomerId}
                        </option>
                      ))}
                    </select>
                  </div>
                </>
              ) : clientAccounts.length > 1 ? (
                <div className="relative flex items-center">
                  <IconGoogle className="pointer-events-none absolute left-3 h-3.5 w-3.5" />
                  <select
                    value={selectedAccountId}
                    onChange={(e) => selectClientAccount(e.target.value)}
                    aria-label="Select client Google Ads account"
                    className="h-9 max-w-[320px] truncate rounded-xl border border-blue-200 bg-gradient-to-r from-blue-50/80 to-white pl-8 pr-8 text-xs font-bold text-slate-900 shadow-sm transition hover:border-blue-300 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/15"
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
              ) : (
                <div className="inline-flex items-center gap-2 rounded-xl border border-blue-200/80 bg-gradient-to-r from-blue-50 to-indigo-50/70 px-3.5 py-2 text-xs font-bold text-slate-900 shadow-sm">
                  <IconBuilding className="h-3.5 w-3.5 text-blue-600" />
                  <span>
                    {clientAccounts[0]?.accountName ||
                      singleDealer?.dealerName ||
                      user.fullName}
                  </span>
                  <span className="rounded-md bg-white/90 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-blue-700 ring-1 ring-blue-200/60">
                    {clientAccounts[0]?.currencyCode ||
                      singleDealer?.currencyCode ||
                      'USD'}
                  </span>
                </div>
              )}
            </div>

            {/* Right: Date Filter + Live Sync Status */}
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="relative flex items-center">
                <IconCalendar className="pointer-events-none absolute left-3 h-3.5 w-3.5 text-blue-600" />
                <select
                  value={selectedDateOption}
                  onChange={(e) =>
                    handleDateOptionChange(e.target.value as HeaderDateOption)
                  }
                  aria-label="Filter by date"
                  className="h-9 rounded-xl border border-slate-200/90 bg-white pl-8 pr-7 text-xs font-semibold text-slate-800 shadow-sm transition hover:border-slate-300 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/15"
                >
                  {DATE_FILTER_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              {datePreset === 'custom' &&
                (customDateMode === 'single' ? (
                  <div className="flex h-9 items-center gap-1.5 rounded-xl border border-slate-200/90 bg-white px-3 shadow-sm transition focus-within:border-blue-600 focus-within:ring-2 focus-within:ring-blue-600/15">
                    <input
                      type="date"
                      aria-label="Select specific date"
                      value={customStartDate}
                      onChange={(e) => handleSingleDateChange(e.target.value)}
                      className="bg-transparent text-xs font-semibold text-slate-800 tabular-nums focus:outline-none"
                    />
                  </div>
                ) : (
                  <div className="flex h-9 items-center gap-1.5 rounded-xl border border-slate-200/90 bg-white px-3 shadow-sm transition focus-within:border-blue-600 focus-within:ring-2 focus-within:ring-blue-600/15">
                    <input
                      type="date"
                      aria-label="Start date"
                      value={customStartDate}
                      max={customEndDate}
                      onChange={(e) => handleCustomStartChange(e.target.value)}
                      className="bg-transparent text-xs font-semibold text-slate-800 tabular-nums focus:outline-none"
                    />
                    <span className="text-xs font-medium text-slate-400">→</span>
                    <input
                      type="date"
                      aria-label="End date"
                      value={customEndDate}
                      min={customStartDate}
                      onChange={(e) => handleCustomEndChange(e.target.value)}
                      className="bg-transparent text-xs font-semibold text-slate-800 tabular-nums focus:outline-none"
                    />
                  </div>
                ))}

              <NotificationCenter />

              <div
                title="Daily campaigns, spend, and leads update automatically in the background via Google Ads API v26"
                className="inline-flex h-9 items-center gap-2 rounded-xl border border-emerald-200/80 bg-emerald-50/70 px-3 text-xs font-bold text-emerald-800"
              >
                {syncing ? (
                  <>
                    <IconRefresh className="h-3.5 w-3.5 animate-spin text-emerald-600" />
                    <span>Updating...</span>
                  </>
                ) : (
                  <>
                    <span className="h-2 w-2 rounded-full bg-emerald-500" />
                    <span>Auto-Live</span>
                  </>
                )}
              </div>
            </div>
          </div>
        </header>

        {/* Sync Notification Toast */}
        {syncNotice && (
          <div className="mx-auto w-full max-w-[1440px] px-4 pt-4 sm:px-6 lg:px-8">
            <div
              className={`flex items-center justify-between gap-3 rounded-2xl border px-4 py-3 text-xs font-medium shadow-card animate-fade-in ${syncNotice.type === 'success'
                  ? 'border-emerald-200 bg-emerald-50/90 text-emerald-900'
                  : 'border-rose-200 bg-rose-50/90 text-rose-900'
                }`}
            >
              <div className="flex items-center gap-2.5">
                {syncNotice.type === 'success' ? (
                  <IconCheckCircle className="h-4 w-4 shrink-0 text-emerald-600" />
                ) : (
                  <IconAlertTriangle className="h-4 w-4 shrink-0 text-rose-600" />
                )}
                <span>{syncNotice.text}</span>
              </div>
              <button
                type="button"
                onClick={clearSyncNotice}
                className="rounded-lg px-2 py-1 font-bold hover:bg-black/5"
              >
                Dismiss
              </button>
            </div>
          </div>
        )}

        {/* Page Body */}
        <main className="mx-auto w-full max-w-[1440px] flex-1 px-4 py-6 sm:px-6 lg:px-8">
          {children}
        </main>

        {/* Subtle Portal Footer */}
        <footer className="border-t border-slate-200/70 bg-white/60">
          <div className="mx-auto flex w-full max-w-[1440px] flex-wrap items-center justify-between gap-2 px-4 py-3.5 text-xs text-slate-500 sm:px-6 lg:px-8">
            <span>
              &copy; {new Date().getFullYear()} ipopi — Google Ads &amp; Leads Portal
            </span>
            <Link
              href="/privacy-policy"
              className="font-semibold text-slate-600 transition hover:text-blue-600 hover:underline"
            >
              Privacy Policy
            </Link>
          </div>
        </footer>
      </div>
    </div>
  );
}
