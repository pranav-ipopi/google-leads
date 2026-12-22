'use client';

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import dayjs from 'dayjs';
import type {
  AuthenticatedUser,
  DateRangePreset,
  DealerRecord,
  GoogleAdsAccountPublic,
} from '@/types/ads';

interface DashboardContextValue {
  user: AuthenticatedUser;
  dealers: DealerRecord[];
  accounts: GoogleAdsAccountPublic[];
  clientAccounts: GoogleAdsAccountPublic[];
  selectedDealerId: string;
  setSelectedDealerId: (id: string) => void;
  selectedAccountId: string;
  setSelectedAccountId: (id: string) => void;
  selectClientAccount: (accountIdOrAll: string) => void;
  formatAccountOptionLabel: (
    acct: GoogleAdsAccountPublic,
    index?: number
  ) => string;
  datePreset: DateRangePreset;
  setDatePreset: (preset: DateRangePreset) => void;
  customStartDate: string;
  setCustomStartDate: (d: string) => void;
  customEndDate: string;
  setCustomEndDate: (d: string) => void;
  refreshVersion: number;
  reloadMetadata: () => Promise<void>;
  syncing: boolean;
  syncNotice: { type: 'success' | 'error'; text: string } | null;
  clearSyncNotice: () => void;
  triggerSync: (options?: {
    accountId?: number;
    syncType?: 'incremental' | 'historical' | 'lead_forms' | 'full';
    startDate?: string;
    endDate?: string;
    silent?: boolean;
  }) => Promise<boolean>;
  buildFilterQueryString: (
    extra?: Record<string, string | number | undefined>
  ) => string;
}

const DashboardContext = createContext<DashboardContextValue | null>(null);

export function DashboardProvider({
  initialUser,
  children,
}: {
  initialUser: AuthenticatedUser;
  children: React.ReactNode;
}) {
  const [dealers, setDealers] = useState<DealerRecord[]>([]);
  const [accounts, setAccounts] = useState<GoogleAdsAccountPublic[]>([]);
  const [selectedDealerId, setSelectedDealerIdState] = useState<string>('all');
  const [selectedAccountId, setSelectedAccountId] = useState<string>('all');
  const [datePreset, setDatePreset] = useState<DateRangePreset>('this_month');
  const [customStartDate, setCustomStartDate] = useState<string>(
    dayjs().subtract(29, 'day').format('YYYY-MM-DD')
  );
  const [customEndDate, setCustomEndDate] = useState<string>(
    dayjs().format('YYYY-MM-DD')
  );
  const [refreshVersion, setRefreshVersion] = useState<number>(0);
  const [syncing, setSyncing] = useState<boolean>(false);
  const [syncNotice, setSyncNotice] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const syncingRef = useRef<boolean>(false);
  const initialStaleCheckedRef = useRef<boolean>(false);
  const clientInitialSelectRef = useRef<boolean>(false);

  const clientAccounts = useMemo(
    () => accounts.filter((a) => !a.isManagerAccount),
    [accounts]
  );

  const formatAccountOptionLabel = useCallback(
    (acct: GoogleAdsAccountPublic, index?: number): string => {
      const prefix = index !== undefined ? `Account ${index + 1}: ` : '';
      const dName = (acct.dealerName || '').trim();
      const aName = (acct.accountName || '').trim();
      const displayTitle =
        dName && aName && dName.toLowerCase() !== aName.toLowerCase()
          ? `${dName} — ${aName}`
          : aName || dName || 'Google Ads Account';
      return `${prefix}${displayTitle} (${acct.formattedCustomerId})`;
    },
    []
  );

  const setSelectedDealerId = useCallback((dealerId: string) => {
    setSelectedDealerIdState(dealerId);
    setSelectedAccountId('all');
  }, []);

  const selectClientAccount = useCallback(
    (accountIdOrAll: string) => {
      if (!accountIdOrAll || accountIdOrAll === 'all') {
        if (initialUser.role !== 'super_admin' && dealers.length === 1) {
          setSelectedDealerIdState(String(dealers[0].id));
        } else if (initialUser.role !== 'super_admin') {
          setSelectedDealerIdState('all');
        }
        setSelectedAccountId('all');
        return;
      }

      const target = accounts.find((a) => String(a.id) === accountIdOrAll);
      if (target) {
        setSelectedDealerIdState(String(target.dealerId));
        setSelectedAccountId(String(target.id));
      } else {
        setSelectedAccountId(accountIdOrAll);
      }
    },
    [accounts, dealers, initialUser.role]
  );

  const fetchMetadata = useCallback(
    async (bumpRefresh: boolean): Promise<GoogleAdsAccountPublic[]> => {
      try {
        const [dealersRes, accountsRes] = await Promise.all([
          fetch('/api/dealers', { cache: 'no-store' }),
          fetch('/api/google-ads/accounts', { cache: 'no-store' }),
        ]);
        const dealersData = await dealersRes.json();
        const accountsData = await accountsRes.json();

        const loadedDealers: DealerRecord[] =
          dealersData.success && Array.isArray(dealersData.dealers)
            ? dealersData.dealers
            : [];
        if (dealersData.success && Array.isArray(dealersData.dealers)) {
          setDealers(loadedDealers);
        }

        let loadedAccounts: GoogleAdsAccountPublic[] = [];
        if (accountsData.success && Array.isArray(accountsData.accounts)) {
          loadedAccounts = accountsData.accounts;
          setAccounts(loadedAccounts);
          const nonMcc = loadedAccounts.filter(
            (a: GoogleAdsAccountPublic) => !a.isManagerAccount
          );
          // For client portal logins: default directly to Account #1 so even when a client owns 2+ accounts,
          // Account #1's clean details display first and switching the dropdown shows Account #2's details.
          if (
            initialUser.role !== 'super_admin' &&
            !clientInitialSelectRef.current
          ) {
            if (nonMcc.length >= 1) {
              clientInitialSelectRef.current = true;
              setSelectedDealerIdState(String(nonMcc[0].dealerId));
              setSelectedAccountId(String(nonMcc[0].id));
            } else if (loadedDealers.length === 1) {
              clientInitialSelectRef.current = true;
              setSelectedDealerIdState(String(loadedDealers[0].id));
            }
          }
        }

        if (bumpRefresh) {
          setRefreshVersion((v) => v + 1);
        }
        return loadedAccounts;
      } catch {
        return [];
      }
    },
    [initialUser.role]
  );

  const reloadMetadata = useCallback(async () => {
    await fetchMetadata(true);
  }, [fetchMetadata]);

  const buildFilterQueryString = useCallback(
    (extra?: Record<string, string | number | undefined>) => {
      const sp = new URLSearchParams();
      if (selectedDealerId !== 'all') {
        sp.set('dealerId', selectedDealerId);
      }
      if (selectedAccountId !== 'all') {
        sp.set('accountId', selectedAccountId);
      }
      sp.set('preset', datePreset);
      if (datePreset === 'custom') {
        sp.set('startDate', customStartDate);
        sp.set('endDate', customEndDate);
      }
      if (extra) {
        for (const [k, v] of Object.entries(extra)) {
          if (v !== undefined && v !== '') {
            sp.set(k, String(v));
          }
        }
      }
      return sp.toString();
    },
    [
      selectedDealerId,
      selectedAccountId,
      datePreset,
      customStartDate,
      customEndDate,
    ]
  );

  const triggerSync = useCallback(
    async (options?: {
      accountId?: number;
      syncType?: 'incremental' | 'historical' | 'lead_forms' | 'full';
      startDate?: string;
      endDate?: string;
      silent?: boolean;
    }) => {
      if (syncingRef.current) return false;
      const isSilent = Boolean(options?.silent);
      syncingRef.current = true;
      setSyncing(true);
      if (!isSilent) {
        setSyncNotice(null);
      }
      try {
        const payloadBody: Record<string, unknown> = {
          syncType: options?.syncType || 'incremental',
        };
        if (options?.accountId) {
          payloadBody.accountId = options.accountId;
        } else if (selectedAccountId !== 'all') {
          payloadBody.accountId = Number(selectedAccountId);
        } else if (selectedDealerId !== 'all') {
          payloadBody.dealerId = Number(selectedDealerId);
        }
        if (options?.startDate) payloadBody.startDate = options.startDate;
        if (options?.endDate) payloadBody.endDate = options.endDate;

        const res = await fetch('/api/google-ads/sync', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payloadBody),
        });

        const data = await res.json();
        if (!res.ok || !data.success) {
          if (!isSilent) {
            setSyncNotice({
              type: 'error',
              text:
                data?.error?.message ||
                'Google Ads synchronization encountered an error.',
            });
          }
          return false;
        }

        if (data.accountsFailed > 0) {
          if (!isSilent) {
            setSyncNotice({
              type: 'error',
              text: `Google Ads sync failed for ${data.accountsFailed} account(s): ${data.failures?.[0]?.error || 'Check Accounts & Sync logs.'}`,
            });
          }
        } else if (!isSilent) {
          if (data.result) {
            setSyncNotice({
              type: 'success',
              text: `Synced "${data.result.accountName}": ${data.result.campaignsSynced} campaigns, ${data.result.dailyReportsSynced} daily rows, ${data.result.leadsSynced} lead records.`,
            });
          } else {
            setSyncNotice({
              type: 'success',
              text: `Synchronized ${data.accountsSynced} account(s) successfully.`,
            });
          }
        }

        await fetchMetadata(true);
        return true;
      } catch {
        if (!isSilent) {
          setSyncNotice({
            type: 'error',
            text: 'Network error while communicating with synchronization API.',
          });
        }
        return false;
      } finally {
        syncingRef.current = false;
        setSyncing(false);
      }
    },
    [selectedAccountId, selectedDealerId, fetchMetadata]
  );

  // Initial metadata load + single one-time staleness check + calm 15-minute background refresh
  useEffect(() => {
    let active = true;
    const canTriggerLiveApi =
      initialUser.role === 'super_admin' || initialUser.role === 'dealer_admin';

    const isListStale = (list: GoogleAdsAccountPublic[]) => {
      const sixtyMinutesAgo = Date.now() - 60 * 60 * 1000;
      return list.some((a) => {
        if (a.isManagerAccount || a.connectionStatus === 'disconnected') {
          return false;
        }
        if (!a.lastSyncedAt) return true;
        const parsed = Date.parse(
          a.lastSyncedAt.endsWith('Z')
            ? a.lastSyncedAt
            : `${a.lastSyncedAt.replace(' ', 'T')}Z`
        );
        return Number.isNaN(parsed) || parsed < sixtyMinutesAgo;
      });
    };

    void (async () => {
      // Load metadata once without forcing a duplicate refreshVersion bump
      const loaded = await fetchMetadata(false);
      if (!active || initialStaleCheckedRef.current) return;
      initialStaleCheckedRef.current = true;

      if (canTriggerLiveApi && loaded.length > 0 && isListStale(loaded)) {
        void triggerSync({ syncType: 'incremental', silent: true });
      }
    })();

    // Calm 60-minute background check to stay safely inside Google Ads Explorer daily quota
    const interval = setInterval(async () => {
      if (!active || syncingRef.current) return;
      const latest = await fetchMetadata(false);
      if (!active) return;
      if (canTriggerLiveApi && latest.length > 0 && isListStale(latest)) {
        await triggerSync({ syncType: 'incremental', silent: true });
      } else {
        setRefreshVersion((v) => v + 1);
      }
    }, 60 * 60 * 1000);

    return () => {
      active = false;
      clearInterval(interval);
    };
  }, [fetchMetadata, initialUser.role, triggerSync]);

  return (
    <DashboardContext.Provider
      value={{
        user: initialUser,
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
        refreshVersion,
        reloadMetadata,
        syncing,
        syncNotice,
        clearSyncNotice: () => setSyncNotice(null),
        triggerSync,
        buildFilterQueryString,
      }}
    >
      {children}
    </DashboardContext.Provider>
  );
}

export function useDashboard() {
  const ctx = useContext(DashboardContext);
  if (!ctx) {
    throw new Error('useDashboard must be used within DashboardProvider.');
  }
  return ctx;
}
