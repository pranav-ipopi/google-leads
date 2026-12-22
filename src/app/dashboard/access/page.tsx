'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useRouter } from 'next/navigation';
import { useDashboard } from '@/components/layout/DashboardContext';
import {
  IconAlertTriangle,
  IconBuilding,
  IconCheckCircle,
  IconClock,
  IconClose,
  IconEye,
  IconEyeOff,
  IconLock,
  IconPlus,
  IconShieldUsers,
  IconUser,
} from '@/components/ui/Icons';
import type { UserRole } from '@/types/ads';

interface ManagedUserRow {
  id: number;
  email: string;
  fullName: string;
  role: UserRole;
  isActive: boolean;
  lastLoginAt: string | null;
  createdAt: string;
  dealerIds: number[];
  dealers: Array<{
    id: number;
    dealerName: string;
    dealerCode: string;
  }>;
}

const ROLE_LABELS: Record<UserRole, string> = {
  super_admin: 'Super Admin (All Accounts)',
  dealer_admin: 'Dealership Admin (Manage Own Leads & Reports)',
  analyst: 'Dealership Analyst (Update Leads & Reports)',
  viewer: 'Dealership Viewer (Read-Only Reports)',
};

const ROLE_BADGE_STYLES: Record<UserRole, string> = {
  super_admin: 'border-indigo-200 bg-indigo-50 text-indigo-700',
  dealer_admin: 'border-blue-200 bg-blue-50 text-blue-700',
  analyst: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  viewer: 'border-slate-200 bg-slate-100 text-slate-700',
};

function getUserInitials(name: string): string {
  const clean = (name || '').trim();
  if (!clean) return 'U';
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0] || ''}${parts[1][0] || ''}`.toUpperCase();
  }
  return clean.slice(0, 2).toUpperCase();
}

export default function DealershipAccessPage() {
  const router = useRouter();
  const { user, dealers } = useDashboard();

  const [usersList, setUsersList] = useState<ManagedUserRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  // Create / Edit Modal State
  const [modalOpen, setModalOpen] = useState(false);
  const [editingUser, setEditingUser] = useState<ManagedUserRow | null>(null);
  const [emailInput, setEmailInput] = useState('');
  const [nameInput, setNameInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [roleInput, setRoleInput] = useState<UserRole>('dealer_admin');
  const [selectedDealerIds, setSelectedDealerIds] = useState<number[]>([]);
  const [activeInput, setActiveInput] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!modalOpen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setModalOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [modalOpen]);

  useEffect(() => {
    if (user.role !== 'super_admin') {
      router.replace('/dashboard');
    }
  }, [user.role, router]);

  const loadUsers = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/users', { cache: 'no-store' });
      const json = await res.json();
      if (res.ok && json.success) {
        setUsersList(json.users || []);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (user.role === 'super_admin') {
      void loadUsers();
    }
  }, [user.role, loadUsers]);

  function openCreateModal() {
    setEditingUser(null);
    setEmailInput('');
    setNameInput('');
    setPasswordInput('');
    setShowPassword(false);
    setRoleInput('dealer_admin');
    setSelectedDealerIds(dealers[0] ? [dealers[0].id] : []);
    setActiveInput(true);
    setModalOpen(true);
  }

  function openEditModal(target: ManagedUserRow) {
    setEditingUser(target);
    setEmailInput(target.email);
    setNameInput(target.fullName);
    setPasswordInput('');
    setShowPassword(false);
    setRoleInput(target.role);
    setSelectedDealerIds(target.dealerIds);
    setActiveInput(target.isActive);
    setModalOpen(true);
  }

  function toggleDealerSelection(dealerId: number) {
    setSelectedDealerIds((prev) =>
      prev.includes(dealerId)
        ? prev.filter((id) => id !== dealerId)
        : [...prev, dealerId]
    );
  }

  async function handleSaveUser(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setNotice(null);

    try {
      if (editingUser) {
        const res = await fetch(`/api/users/${editingUser.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            username: emailInput,
            fullName: nameInput,
            role: roleInput,
            isActive: activeInput,
            dealerIds: roleInput === 'super_admin' ? [] : selectedDealerIds,
            ...(passwordInput.trim() ? { password: passwordInput } : {}),
          }),
        });
        const json = await res.json();
        if (!res.ok || !json.success) {
          setNotice({
            type: 'error',
            text: json?.error?.message || 'Failed to update user access.',
          });
          return;
        }
        setNotice({ type: 'success', text: json.message });
      } else {
        const res = await fetch('/api/users', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            username: emailInput,
            fullName: nameInput,
            password: passwordInput,
            role: roleInput,
            dealerIds: roleInput === 'super_admin' ? [] : selectedDealerIds,
          }),
        });
        const json = await res.json();
        if (!res.ok || !json.success) {
          setNotice({
            type: 'error',
            text: json?.error?.message || 'Failed to create dealership login.',
          });
          return;
        }
        setNotice({ type: 'success', text: json.message });
      }

      setModalOpen(false);
      await loadUsers();
    } finally {
      setSaving(false);
    }
  }

  async function handleDeleteUser(target: ManagedUserRow) {
    if (
      !window.confirm(
        `Delete login "${target.email}" (${target.fullName})? They will immediately lose access.`
      )
    ) {
      return;
    }
    const res = await fetch(`/api/users/${target.id}`, { method: 'DELETE' });
    const json = await res.json();
    if (res.ok && json.success) {
      setNotice({ type: 'success', text: `Deleted ${target.email}.` });
      await loadUsers();
    } else {
      setNotice({
        type: 'error',
        text: json?.error?.message || 'Failed to delete user.',
      });
    }
  }

  if (user.role !== 'super_admin') {
    return null;
  }

  const superAdminCount = usersList.filter(
    (u) => u.role === 'super_admin'
  ).length;
  const dealerPortalCount = usersList.filter(
    (u) => u.role !== 'super_admin'
  ).length;

  return (
    <div className="space-y-6 animate-fade-in">
      {/* Executive Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-start gap-3.5">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-indigo-600 to-violet-600 text-white shadow-md">
            <IconShieldUsers className="h-5 w-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-xl font-extrabold tracking-tight text-slate-900 sm:text-2xl">
                Dealership Access &amp; User Logins
              </h1>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-indigo-200 bg-indigo-50 px-2.5 py-0.5 text-[11px] font-semibold text-indigo-700">
                <IconLock className="h-3 w-3" />
                Tenant RBAC Isolation
              </span>
            </div>
            <p className="mt-1 text-xs text-slate-500 sm:text-sm">
              Provision isolated portal logins per clinic or dealership. Assigned users strictly view only their own campaigns, expenditure, charts, and CRM leads.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={openCreateModal}
          className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 px-4 py-2.5 text-xs font-bold text-white shadow-glow-blue transition hover:from-blue-500 hover:to-indigo-500 active:scale-[0.99]"
        >
          <IconPlus className="h-3.5 w-3.5" />
          Create Dealership Login
        </button>
      </div>

      {/* Summary Strip */}
      <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-3">
        <div className="rounded-2xl border border-slate-200/80 bg-white px-4 py-3.5 shadow-card">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Total Portal Logins
          </div>
          <div className="mt-1 flex items-baseline justify-between">
            <span className="text-xl font-extrabold text-slate-900 tabular-nums">
              {usersList.length}
            </span>
            <span className="text-[11px] font-medium text-emerald-600">
              {usersList.filter((u) => u.isActive).length} active
            </span>
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200/80 bg-white px-4 py-3.5 shadow-card">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Super Administrators
          </div>
          <div className="mt-1 flex items-baseline justify-between">
            <span className="text-xl font-extrabold text-indigo-600 tabular-nums">
              {superAdminCount}
            </span>
            <span className="text-[11px] font-medium text-slate-400">
              Global MCC visibility
            </span>
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200/80 bg-white px-4 py-3.5 shadow-card">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Scoped Dealership Logins
          </div>
          <div className="mt-1 flex items-baseline justify-between">
            <span className="text-xl font-extrabold text-slate-900 tabular-nums">
              {dealerPortalCount}
            </span>
            <span className="text-[11px] font-medium text-slate-400">
              Across {dealers.length} locations
            </span>
          </div>
        </div>
      </div>

      {/* Feedback Notice */}
      {notice && (
        <div
          className={`flex items-center justify-between gap-3 rounded-2xl border px-4 py-3 text-xs font-medium shadow-sm ${
            notice.type === 'success'
              ? 'border-emerald-200 bg-emerald-50/90 text-emerald-800'
              : 'border-rose-200 bg-rose-50/90 text-rose-800'
          }`}
        >
          <div className="flex items-center gap-2.5">
            {notice.type === 'success' ? (
              <IconCheckCircle className="h-4 w-4 shrink-0 text-emerald-600" />
            ) : (
              <IconAlertTriangle className="h-4 w-4 shrink-0 text-rose-600" />
            )}
            <span>{notice.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="rounded-lg p-1 text-current opacity-70 transition hover:opacity-100"
            aria-label="Dismiss notice"
          >
            <IconClose className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* User Directory Table */}
      <div className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-card">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200/80 bg-slate-50/80 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                <th className="px-5 py-3.5">User / Portal Identity</th>
                <th className="px-3 py-3.5">Login Username</th>
                <th className="px-3 py-3.5">Role</th>
                <th className="px-3 py-3.5">Assigned Dealership Scope</th>
                <th className="px-3 py-3.5">Status</th>
                <th className="px-3 py-3.5">Last Login</th>
                <th className="px-5 py-3.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                Array.from({ length: 5 }).map((_, idx) => (
                  <tr key={idx} className="animate-pulse">
                    <td className="px-5 py-4">
                      <div className="flex items-center gap-3">
                        <div className="h-9 w-9 rounded-full bg-slate-200/80" />
                        <div className="h-3.5 w-36 rounded bg-slate-200/80" />
                      </div>
                    </td>
                    <td className="px-3 py-4">
                      <div className="h-3.5 w-40 rounded bg-slate-100" />
                    </td>
                    <td className="px-3 py-4">
                      <div className="h-5 w-24 rounded-full bg-slate-100" />
                    </td>
                    <td className="px-3 py-4">
                      <div className="h-5 w-44 rounded-lg bg-slate-100" />
                    </td>
                    <td className="px-3 py-4">
                      <div className="h-5 w-16 rounded-full bg-slate-100" />
                    </td>
                    <td className="px-3 py-4">
                      <div className="h-3.5 w-24 rounded bg-slate-100" />
                    </td>
                    <td className="px-5 py-4 text-right">
                      <div className="ml-auto h-7 w-24 rounded-lg bg-slate-100" />
                    </td>
                  </tr>
                ))
              ) : usersList.length === 0 ? (
                <tr>
                  <td
                    colSpan={7}
                    className="px-5 py-14 text-center text-slate-400"
                  >
                    No user accounts found.
                  </td>
                </tr>
              ) : (
                usersList.map((u) => {
                  const isSelf = u.id === user.id;
                  const isSuper = u.role === 'super_admin';

                  return (
                    <tr
                      key={u.id}
                      className="transition-colors hover:bg-slate-50/80"
                    >
                      <td className="px-5 py-3.5">
                        <div className="flex items-center gap-3">
                          <div
                            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-xs font-extrabold ${
                              isSuper
                                ? 'bg-gradient-to-br from-indigo-600 to-violet-600 text-white shadow-sm'
                                : 'bg-blue-50 text-blue-700 ring-1 ring-blue-200/80'
                            }`}
                          >
                            {getUserInitials(u.fullName)}
                          </div>
                          <div>
                            <div className="flex items-center gap-2 font-bold text-slate-900">
                              <span>{u.fullName}</span>
                              {isSelf && (
                                <span className="rounded-md bg-slate-900 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-white">
                                  You
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-slate-400">
                              Created {u.createdAt.slice(0, 10)}
                            </div>
                          </div>
                        </div>
                      </td>

                      <td className="px-3 py-3.5">
                        <span className="inline-flex items-center gap-1.5 font-mono text-xs font-semibold text-slate-800">
                          <IconUser className="h-3.5 w-3.5 text-slate-400" />
                          {u.email}
                        </span>
                      </td>

                      <td className="px-3 py-3.5">
                        <span
                          className={`inline-flex rounded-full border px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wide ${
                            ROLE_BADGE_STYLES[u.role]
                          }`}
                        >
                          {u.role.replace('_', ' ')}
                        </span>
                      </td>

                      <td className="px-3 py-3.5">
                        {isSuper ? (
                          <span className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200/80 bg-indigo-50/70 px-2.5 py-1 text-[11px] font-bold text-indigo-700">
                            <IconShieldUsers className="h-3.5 w-3.5" />
                            All Dealerships &amp; MCC Accounts
                          </span>
                        ) : u.dealers.length === 0 ? (
                          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-rose-600">
                            <IconAlertTriangle className="h-3.5 w-3.5" />
                            None Assigned
                          </span>
                        ) : (
                          <div className="flex flex-wrap gap-1.5">
                            {u.dealers.map((d) => (
                              <span
                                key={d.id}
                                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-semibold text-slate-800"
                              >
                                <IconBuilding className="h-3 w-3 text-slate-400" />
                                {d.dealerName}
                              </span>
                            ))}
                          </div>
                        )}
                      </td>

                      <td className="px-3 py-3.5">
                        <span
                          className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[10px] font-bold ${
                            u.isActive
                              ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                              : 'border-slate-200 bg-slate-100 text-slate-500'
                          }`}
                        >
                          <span
                            className={`h-1.5 w-1.5 rounded-full ${
                              u.isActive ? 'bg-emerald-500' : 'bg-slate-400'
                            }`}
                          />
                          {u.isActive ? 'ACTIVE' : 'DISABLED'}
                        </span>
                      </td>

                      <td className="px-3 py-3.5 text-slate-500 tabular-nums">
                        {u.lastLoginAt ? (
                          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-700">
                            <IconClock className="h-3 w-3 text-slate-400" />
                            {u.lastLoginAt.slice(0, 16)} UTC
                          </span>
                        ) : (
                          <span className="text-[11px] text-slate-400">
                            Never signed in
                          </span>
                        )}
                      </td>

                      <td className="px-5 py-3.5 text-right">
                        <div className="flex justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => openEditModal(u)}
                            className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-[11px] font-semibold text-slate-700 shadow-sm transition hover:bg-slate-50"
                          >
                            Edit / Password
                          </button>
                          {!isSelf && (
                            <button
                              type="button"
                              onClick={() => void handleDeleteUser(u)}
                              className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[11px] font-bold text-rose-700 transition hover:bg-rose-100"
                            >
                              Delete
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Create / Edit Dealership Login Popup (Portal to document.body, no blur) */}
      {modalOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="access-modal-title"
            className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-900/45 p-4"
            onClick={() => setModalOpen(false)}
          >
            <form
              onSubmit={handleSaveUser}
              onClick={(e) => e.stopPropagation()}
              className="flex max-h-[88vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white text-xs shadow-2xl"
            >
              {/* Fixed Popup Header */}
              <div className="flex shrink-0 items-start justify-between gap-4 border-b border-slate-200 px-6 py-4">
                <div>
                  <h2
                    id="access-modal-title"
                    className="text-base font-extrabold text-slate-900"
                  >
                    {editingUser
                      ? `Edit Login & Password — ${editingUser.email}`
                      : 'Create Dealership Portal Login'}
                  </h2>
                  <p className="mt-0.5 text-slate-500">
                    Update username, password, role permissions, and dealership access scope.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  aria-label="Close popup"
                  className="rounded-xl border border-slate-200 p-1.5 text-slate-500 transition hover:bg-slate-100 hover:text-slate-700"
                >
                  <IconClose className="h-4 w-4" />
                </button>
              </div>

              {/* Scrollable Form Content */}
              <div className="flex-1 space-y-4 overflow-y-auto px-6 py-5">
                <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                  <div>
                    <label className="mb-1.5 block font-semibold text-slate-700">
                      Display Name *
                    </label>
                    <input
                      required
                      value={nameInput}
                      onChange={(e) => setNameInput(e.target.value)}
                      placeholder="Main Street Dental"
                      className="w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2.5 text-slate-900 focus:border-blue-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/15"
                    />
                  </div>
                  <div>
                    <label className="mb-1.5 block font-semibold text-slate-700">
                      Login Username *
                    </label>
                    <input
                      type="text"
                      required
                      autoComplete="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      value={emailInput}
                      onChange={(e) => setEmailInput(e.target.value)}
                      placeholder="mainstreet"
                      className="w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2.5 font-mono text-slate-900 focus:border-blue-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/15"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                  <div>
                    <label className="mb-1.5 block font-semibold text-slate-700">
                      {editingUser
                        ? 'New Password (optional)'
                        : 'Password (min 6 chars) *'}
                    </label>
                    <div className="relative">
                      <input
                        type={showPassword ? 'text' : 'password'}
                        required={!editingUser}
                        minLength={passwordInput.length > 0 ? 6 : undefined}
                        autoComplete="new-password"
                        value={passwordInput}
                        onChange={(e) => setPasswordInput(e.target.value)}
                        placeholder={
                          editingUser
                            ? 'Leave blank to keep current'
                            : 'Enter password'
                        }
                        className="w-full rounded-xl border border-slate-200 bg-slate-50/70 py-2.5 pl-3 pr-10 text-slate-900 focus:border-blue-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/15"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((prev) => !prev)}
                        aria-label={
                          showPassword ? 'Hide password' : 'Show password'
                        }
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-lg p-1 text-slate-400 transition hover:text-slate-700"
                      >
                        {showPassword ? (
                          <IconEyeOff className="h-4 w-4" />
                        ) : (
                          <IconEye className="h-4 w-4" />
                        )}
                      </button>
                    </div>
                  </div>
                  <div>
                    <label className="mb-1.5 block font-semibold text-slate-700">
                      Access Role *
                    </label>
                    <select
                      value={roleInput}
                      onChange={(e) => setRoleInput(e.target.value as UserRole)}
                      className="w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2.5 font-medium text-slate-900 focus:border-blue-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/15"
                    >
                      {(Object.keys(ROLE_LABELS) as UserRole[]).map((r) => (
                        <option key={r} value={r}>
                          {ROLE_LABELS[r]}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {roleInput !== 'super_admin' && (
                  <div>
                    <div className="mb-1.5 flex items-center justify-between">
                      <label className="font-semibold text-slate-700">
                        Allowed Dealership / Clinic Scope *
                      </label>
                      <span className="text-[11px] font-semibold text-blue-600">
                        {selectedDealerIds.length} selected
                      </span>
                    </div>
                    <div className="max-h-48 space-y-1.5 overflow-y-auto rounded-xl border border-slate-200 bg-slate-50/60 p-2">
                      {dealers.map((d) => {
                        const checked = selectedDealerIds.includes(d.id);
                        return (
                          <label
                            key={d.id}
                            className={`flex cursor-pointer items-center justify-between rounded-lg border px-3 py-2 transition ${
                              checked
                                ? 'border-blue-300 bg-white shadow-sm'
                                : 'border-transparent hover:bg-white/90'
                            }`}
                          >
                            <div className="flex items-center gap-2.5">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => toggleDealerSelection(d.id)}
                                className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                              />
                              <span className="font-semibold text-slate-900">
                                {d.dealerName}
                              </span>
                            </div>
                            <span className="text-[11px] text-slate-400">
                              {d.currencyCode} • {d.timezone}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                )}

                {editingUser && editingUser.id !== user.id && (
                  <label className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-3">
                    <input
                      type="checkbox"
                      checked={activeInput}
                      onChange={(e) => setActiveInput(e.target.checked)}
                      className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                    />
                    <span className="font-semibold text-slate-800">
                      Login Active (uncheck to suspend portal access immediately)
                    </span>
                  </label>
                )}
              </div>

              {/* Fixed Popup Footer (Always Visible) */}
              <div className="flex shrink-0 items-center justify-end gap-2.5 border-t border-slate-200 bg-slate-50 px-6 py-3.5">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="rounded-xl border border-slate-200 bg-white px-4 py-2 font-semibold text-slate-700 transition hover:bg-slate-100"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 px-5 py-2 font-semibold text-white shadow-glow-blue transition hover:from-blue-500 hover:to-indigo-500 disabled:opacity-50"
                >
                  {saving
                    ? 'Saving...'
                    : editingUser
                      ? 'Save Access Changes'
                      : 'Create Login'}
                </button>
              </div>
            </form>
          </div>,
          document.body
        )}
    </div>
  );
}
