'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useDashboard } from '@/components/layout/DashboardContext';
import {
  IconBell,
  IconCheckCircle,
  IconClock,
  IconClose,
  IconLeads,
  IconPhoneCall,
} from '@/components/ui/Icons';

export interface NotificationRecord {
  id: number;
  dealerId: number | null;
  dealerName: string | null;
  websiteId: string | null;
  sourceType: 'website_form' | 'google_lead';
  title: string;
  message: string;
  customerName: string | null;
  phone: string | null;
  actionUrl: string;
  isRead: boolean;
  createdAt: string;
  createdAtIst: string;
}

const POLL_INTERVAL_MS = 15000;
const SOUND_PREF_KEY = 'ipopi_notif_sound_enabled';
const TOAST_AUTO_DISMISS_MS = 12000;
const MAX_VISIBLE_TOASTS = 3;

function playNotificationChime() {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) return;

    const ctx = new AudioCtx();
    const now = ctx.currentTime;

    const osc1 = ctx.createOscillator();
    const gain1 = ctx.createGain();
    osc1.type = 'sine';
    osc1.frequency.setValueAtTime(659.25, now); // E5
    gain1.gain.setValueAtTime(0.0001, now);
    gain1.gain.exponentialRampToValueAtTime(0.08, now + 0.02);
    gain1.gain.exponentialRampToValueAtTime(0.0001, now + 0.28);
    osc1.connect(gain1);
    gain1.connect(ctx.destination);
    osc1.start(now);
    osc1.stop(now + 0.3);

    const osc2 = ctx.createOscillator();
    const gain2 = ctx.createGain();
    osc2.type = 'sine';
    osc2.frequency.setValueAtTime(880, now + 0.14); // A5
    gain2.gain.setValueAtTime(0.0001, now + 0.14);
    gain2.gain.exponentialRampToValueAtTime(0.08, now + 0.16);
    gain2.gain.exponentialRampToValueAtTime(0.0001, now + 0.45);
    osc2.connect(gain2);
    gain2.connect(ctx.destination);
    osc2.start(now + 0.14);
    osc2.stop(now + 0.48);

    window.setTimeout(() => {
      ctx.close().catch(() => {});
    }, 600);
  } catch {
    // Browser autoplay policies may block sound before user interaction
  }
}

function showBrowserDesktopNotification(item: NotificationRecord) {
  if (typeof window === 'undefined' || !('Notification' in window)) return;
  if (Notification.permission !== 'granted') return;
  try {
    const notif = new Notification(item.title, {
      body: item.message,
      tag: `ipopi-lead-${item.id}`,
    });
    notif.onclick = () => {
      window.focus();
      window.location.href = item.actionUrl || '/dashboard/form-reports';
      notif.close();
    };
  } catch {
    // Desktop notifications may be restricted in some contexts
  }
}

export function NotificationCenter() {
  const router = useRouter();
  const { user, selectedDealerId } = useDashboard();
  const isSuperAdmin = user.role === 'super_admin';

  const [open, setOpen] = useState(false);
  const [notifications, setNotifications] = useState<NotificationRecord[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [markingAll, setMarkingAll] = useState(false);
  const [toasts, setToasts] = useState<NotificationRecord[]>([]);
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [desktopPermission, setDesktopPermission] = useState<
    NotificationPermission | 'unsupported'
  >('unsupported');

  const containerRef = useRef<HTMLDivElement | null>(null);
  const lastSeenIdRef = useRef<number | null>(null);
  const scopeKeyRef = useRef<string>('');
  const soundEnabledRef = useRef<boolean>(true);
  const toastTimersRef = useRef<Map<number, number>>(new Map());

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(SOUND_PREF_KEY);
      if (saved === 'false') {
        setSoundEnabled(false);
        soundEnabledRef.current = false;
      }
    } catch {
      // Ignore storage errors
    }

    if (typeof window !== 'undefined' && 'Notification' in window) {
      setDesktopPermission(Notification.permission);
    } else {
      setDesktopPermission('unsupported');
    }
  }, []);

  useEffect(() => {
    soundEnabledRef.current = soundEnabled;
  }, [soundEnabled]);

  // Clear timers on unmount
  useEffect(() => {
    const timers = toastTimersRef.current;
    return () => {
      timers.forEach((timerId) => window.clearTimeout(timerId));
      timers.clear();
    };
  }, []);

  // Close dropdown on outside click or Escape
  useEffect(() => {
    if (!open) return;

    function handleClickOutside(event: MouseEvent) {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setOpen(false);
      }
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    }

    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  const dismissToast = useCallback((id: number) => {
    const timer = toastTimersRef.current.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      toastTimersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const enqueueToasts = useCallback(
    (incoming: NotificationRecord[]) => {
      if (incoming.length === 0) return;
      setToasts((prev) => {
        const existingIds = new Set(prev.map((t) => t.id));
        const unique = incoming.filter((item) => !existingIds.has(item.id));
        if (unique.length === 0) return prev;
        return [...unique, ...prev].slice(0, MAX_VISIBLE_TOASTS);
      });

      for (const item of incoming) {
        if (!toastTimersRef.current.has(item.id)) {
          const timerId = window.setTimeout(() => {
            dismissToast(item.id);
          }, TOAST_AUTO_DISMISS_MS);
          toastTimersRef.current.set(item.id, timerId);
        }
      }
    },
    [dismissToast]
  );

  const fetchNotifications = useCallback(
    async (isInitialForScope: boolean) => {
      try {
        const params = new URLSearchParams({ limit: '25' });
        if (isSuperAdmin && selectedDealerId !== 'all') {
          params.set('dealerId', selectedDealerId);
        }

        const res = await fetch(`/api/notifications?${params.toString()}`, {
          cache: 'no-store',
        });
        if (!res.ok) return;

        const data = (await res.json()) as {
          success: boolean;
          unreadCount?: number;
          latestId?: number;
          notifications?: NotificationRecord[];
        };
        if (!data.success) return;

        const items = Array.isArray(data.notifications)
          ? data.notifications
          : [];
        const latestId = Number(data.latestId || 0);

        setNotifications(items);
        setUnreadCount(Number(data.unreadCount || 0));

        if (isInitialForScope || lastSeenIdRef.current === null) {
          lastSeenIdRef.current = latestId;
          return;
        }

        const prevSeen = lastSeenIdRef.current;
        if (latestId > prevSeen) {
          const newlyArrived = items
            .filter((item) => item.id > prevSeen && !item.isRead)
            .sort((a, b) => a.id - b.id);

          lastSeenIdRef.current = latestId;

          if (newlyArrived.length > 0) {
            enqueueToasts(newlyArrived);
            if (soundEnabledRef.current) {
              playNotificationChime();
            }
            // Show native desktop notification for the latest new lead (max 2 at once)
            newlyArrived.slice(-2).forEach((item) => {
              showBrowserDesktopNotification(item);
            });
          }
        }
      } catch {
        // Silent retry on next poll
      } finally {
        setLoading(false);
      }
    },
    [enqueueToasts, isSuperAdmin, selectedDealerId]
  );

  useEffect(() => {
    const scopeKey = isSuperAdmin ? selectedDealerId : 'client';
    const scopeChanged = scopeKeyRef.current !== scopeKey;
    if (scopeChanged) {
      scopeKeyRef.current = scopeKey;
      lastSeenIdRef.current = null;
      setLoading(true);
    }

    void fetchNotifications(scopeChanged);

    const intervalId = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void fetchNotifications(false);
      }
    }, POLL_INTERVAL_MS);

    function handleVisibilityOrFocus() {
      if (document.visibilityState === 'visible') {
        void fetchNotifications(false);
      }
    }

    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    window.addEventListener('focus', handleVisibilityOrFocus);

    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      window.removeEventListener('focus', handleVisibilityOrFocus);
    };
  }, [fetchNotifications, isSuperAdmin, selectedDealerId]);

  async function markNotificationRead(item: NotificationRecord) {
    dismissToast(item.id);
    if (!item.isRead) {
      setNotifications((prev) =>
        prev.map((n) => (n.id === item.id ? { ...n, isRead: true } : n))
      );
      setUnreadCount((prev) => Math.max(0, prev - 1));
      try {
        await fetch('/api/notifications', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: item.id }),
        });
      } catch {
        // Ignore network error; next poll reconciles
      }
    }
  }

  async function handleNotificationClick(item: NotificationRecord) {
    setOpen(false);
    await markNotificationRead(item);
    router.push(item.actionUrl || '/dashboard/form-reports');
  }

  async function handleMarkAllRead() {
    if (markingAll || unreadCount === 0) return;
    setMarkingAll(true);
    try {
      const payload: { markAll: boolean; dealerId?: number } = {
        markAll: true,
      };
      if (isSuperAdmin && selectedDealerId !== 'all') {
        payload.dealerId = Number(selectedDealerId);
      }
      const res = await fetch('/api/notifications', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (res.ok) {
        setNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
        setUnreadCount(0);
      }
    } finally {
      setMarkingAll(false);
    }
  }

  function handleToggleSound() {
    const next = !soundEnabled;
    setSoundEnabled(next);
    soundEnabledRef.current = next;
    try {
      window.localStorage.setItem(SOUND_PREF_KEY, String(next));
    } catch {
      // Ignore storage errors
    }
    if (next) {
      playNotificationChime();
    }
  }

  async function handleEnableDesktopAlerts() {
    if (typeof window === 'undefined' || !('Notification' in window)) return;
    try {
      const permission = await Notification.requestPermission();
      setDesktopPermission(permission);
    } catch {
      // Ignore permission request failure
    }
  }

  const badgeText = unreadCount > 99 ? '99+' : String(unreadCount);

  return (
    <>
      <div ref={containerRef} className="relative">
        <button
          type="button"
          onClick={() => {
            const nextOpen = !open;
            setOpen(nextOpen);
            if (nextOpen) {
              void fetchNotifications(false);
            }
          }}
          aria-label={
            unreadCount > 0
              ? `Notifications (${unreadCount} unread)`
              : 'Notifications'
          }
          title="Live client lead notifications"
          className={`relative inline-flex h-9 w-9 items-center justify-center rounded-xl border transition ${
            open
              ? 'border-blue-300 bg-blue-50 text-blue-700 shadow-sm'
              : unreadCount > 0
                ? 'border-blue-200 bg-white text-slate-800 shadow-sm hover:border-blue-300 hover:bg-blue-50/50'
                : 'border-slate-200/90 bg-white text-slate-600 shadow-sm hover:border-slate-300 hover:bg-slate-50 hover:text-slate-900'
          }`}
        >
          <IconBell
            className={`h-4 w-4 ${unreadCount > 0 ? 'text-blue-600' : ''}`}
          />
          {unreadCount > 0 && (
            <span className="absolute -right-1.5 -top-1.5 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-rose-600 px-1 text-[10px] font-bold leading-none text-white ring-2 ring-white">
              {badgeText}
            </span>
          )}
        </button>

        {open && (
          <div className="fixed inset-x-3 top-[68px] z-50 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl sm:absolute sm:inset-x-auto sm:right-0 sm:top-full sm:mt-2 sm:w-[390px]">
            {/* Dropdown Header */}
            <div className="flex items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/80 px-4 py-3">
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-bold text-slate-900">
                  Notifications
                </h3>
                {unreadCount > 0 && (
                  <span className="rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-bold text-rose-700">
                    {unreadCount} new
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleToggleSound}
                  className={`rounded-lg border px-2 py-1 text-[10px] font-semibold transition ${
                    soundEnabled
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                      : 'border-slate-200 bg-white text-slate-500 hover:bg-slate-100'
                  }`}
                  title={
                    soundEnabled
                      ? 'Mute notification chime'
                      : 'Enable notification chime'
                  }
                >
                  {soundEnabled ? 'Sound On' : 'Muted'}
                </button>
                {unreadCount > 0 && (
                  <button
                    type="button"
                    disabled={markingAll}
                    onClick={() => void handleMarkAllRead()}
                    className="rounded-lg px-2 py-1 text-[11px] font-semibold text-blue-600 transition hover:bg-blue-50 disabled:opacity-50"
                  >
                    Mark all read
                  </button>
                )}
              </div>
            </div>

            {/* Optional Browser Desktop Alert Prompt */}
            {desktopPermission === 'default' && (
              <div className="flex items-center justify-between gap-2 border-b border-blue-100 bg-blue-50/70 px-4 py-2.5">
                <span className="text-[11px] font-medium text-blue-900">
                  Get instant browser popups when a new client lead arrives.
                </span>
                <button
                  type="button"
                  onClick={() => void handleEnableDesktopAlerts()}
                  className="shrink-0 rounded-lg bg-blue-600 px-2.5 py-1 text-[10px] font-bold text-white transition hover:bg-blue-700"
                >
                  Enable
                </button>
              </div>
            )}

            {/* Notification List */}
            <div className="max-h-[420px] overflow-y-auto divide-y divide-slate-100">
              {loading && notifications.length === 0 ? (
                <div className="px-4 py-10 text-center text-xs font-medium text-slate-500">
                  Checking for client notifications...
                </div>
              ) : notifications.length === 0 ? (
                <div className="px-4 py-10 text-center">
                  <div className="mx-auto mb-2.5 flex h-10 w-10 items-center justify-center rounded-full bg-slate-100 text-slate-400">
                    <IconCheckCircle className="h-5 w-5" />
                  </div>
                  <p className="text-xs font-semibold text-slate-700">
                    All caught up
                  </p>
                  <p className="mt-0.5 text-[11px] text-slate-500">
                    New website form and Google Ads leads will alert you here
                    automatically.
                  </p>
                </div>
              ) : (
                notifications.map((item) => {
                  const isGoogleLead = item.sourceType === 'google_lead';
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => void handleNotificationClick(item)}
                      className={`flex w-full items-start gap-3 px-4 py-3 text-left transition ${
                        item.isRead
                          ? 'bg-white hover:bg-slate-50'
                          : 'bg-blue-50/45 hover:bg-blue-50/80'
                      }`}
                    >
                      <div
                        className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${
                          isGoogleLead
                            ? 'bg-indigo-100 text-indigo-700'
                            : 'bg-emerald-100 text-emerald-700'
                        }`}
                      >
                        {isGoogleLead ? (
                          <IconPhoneCall className="h-4 w-4" />
                        ) : (
                          <IconLeads className="h-4 w-4" />
                        )}
                      </div>

                      <div className="min-w-0 flex-1">
                        <div className="flex items-start justify-between gap-2">
                          <p
                            className={`truncate text-xs ${
                              item.isRead
                                ? 'font-semibold text-slate-800'
                                : 'font-bold text-slate-950'
                            }`}
                          >
                            {item.title}
                          </p>
                          {!item.isRead && (
                            <span className="mt-1 h-2 w-2 shrink-0 rounded-full bg-blue-600" />
                          )}
                        </div>
                        <p className="mt-0.5 line-clamp-2 text-[11px] leading-relaxed text-slate-600">
                          {item.message}
                        </p>
                        <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[10px]">
                          <span
                            className={`rounded-md px-1.5 py-0.5 font-semibold ${
                              isGoogleLead
                                ? 'bg-indigo-50 text-indigo-700 ring-1 ring-indigo-200/70'
                                : 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/70'
                            }`}
                          >
                            {isGoogleLead ? 'Google Ads' : 'Website Form'}
                          </span>
                          {isSuperAdmin && item.dealerName && (
                            <span className="max-w-[140px] truncate rounded-md bg-slate-100 px-1.5 py-0.5 font-semibold text-slate-700">
                              {item.dealerName}
                            </span>
                          )}
                          <span className="inline-flex items-center gap-1 text-slate-400">
                            <IconClock className="h-3 w-3" />
                            {item.createdAtIst}
                          </span>
                        </div>
                      </div>
                    </button>
                  );
                })
              )}
            </div>

            {/* Footer */}
            <div className="flex items-center justify-between border-t border-slate-100 bg-slate-50/70 px-4 py-2 text-[10px] font-medium text-slate-500">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                Live checks every 15s
              </span>
              <span>
                {desktopPermission === 'granted'
                  ? 'Desktop alerts on'
                  : desktopPermission === 'denied'
                    ? 'Desktop alerts blocked'
                    : 'In-app alerts active'}
              </span>
            </div>
          </div>
        )}
      </div>

      {/* Floating Real-Time Toast Popups */}
      {toasts.length > 0 && (
        <div
          aria-live="polite"
          className="fixed bottom-5 right-5 z-[60] flex w-[calc(100vw-2.5rem)] max-w-[360px] flex-col gap-2.5"
        >
          {toasts.map((item) => {
            const isGoogleLead = item.sourceType === 'google_lead';
            return (
              <div
                key={item.id}
                className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl ring-1 ring-black/5"
              >
                <div
                  className={`h-1 w-full ${
                    isGoogleLead ? 'bg-indigo-600' : 'bg-emerald-500'
                  }`}
                />
                <div className="flex items-start gap-3 p-3.5">
                  <div
                    className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                      isGoogleLead
                        ? 'bg-indigo-100 text-indigo-700'
                        : 'bg-emerald-100 text-emerald-700'
                    }`}
                  >
                    {isGoogleLead ? (
                      <IconPhoneCall className="h-4 w-4" />
                    ) : (
                      <IconLeads className="h-4 w-4" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-start justify-between gap-2">
                      <p className="text-xs font-bold text-slate-900">
                        {item.title}
                      </p>
                      <button
                        type="button"
                        onClick={() => dismissToast(item.id)}
                        aria-label="Dismiss notification"
                        className="rounded-lg p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                      >
                        <IconClose className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <p className="mt-0.5 text-[11px] leading-relaxed text-slate-600">
                      {item.message}
                    </p>
                    <div className="mt-2.5 flex items-center justify-between gap-2">
                      <span className="text-[10px] font-medium text-slate-400">
                        {item.createdAtIst}
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleNotificationClick(item)}
                        className="rounded-lg bg-slate-900 px-2.5 py-1 text-[10px] font-bold text-white transition hover:bg-blue-600"
                      >
                        View Lead
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}
