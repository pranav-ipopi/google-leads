'use client';

import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { IconClose } from '@/components/ui/Icons';

export interface PopupModalProps {
  open: boolean;
  onClose: () => void;
  title?: React.ReactNode;
  subtitle?: React.ReactNode;
  headerBadges?: React.ReactNode;
  maxWidthClass?: string;
  footer?: React.ReactNode;
  disableClose?: boolean;
  children: React.ReactNode;
}

/**
 * Clean centered modal popup portaled directly to `document.body`
 * (no slide-over drawer, no backdrop blur, never clipped by page containers).
 */
export function PopupModal({
  open,
  onClose,
  title,
  subtitle,
  headerBadges,
  maxWidthClass = 'max-w-xl',
  footer,
  disableClose = false,
  children,
}: PopupModalProps) {
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !disableClose) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, onClose, disableClose]);

  if (!open || !mounted || typeof document === 'undefined') {
    return null;
  }

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-900/45 p-4"
      onClick={() => {
        if (!disableClose) onClose();
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className={`flex max-h-[88vh] w-full ${maxWidthClass} flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white text-xs shadow-2xl animate-scale-in`}
      >
        {(title || subtitle || headerBadges) && (
          <div className="flex shrink-0 items-start justify-between gap-4 border-b border-slate-200 bg-white px-6 py-4">
            <div className="min-w-0">
              {headerBadges && (
                <div className="mb-1.5 flex flex-wrap items-center gap-2">
                  {headerBadges}
                </div>
              )}
              {title && (
                <h2 className="truncate text-base font-extrabold tracking-tight text-slate-900">
                  {title}
                </h2>
              )}
              {subtitle && (
                <div className="mt-0.5 text-xs text-slate-500">{subtitle}</div>
              )}
            </div>

            <button
              type="button"
              disabled={disableClose}
              onClick={onClose}
              aria-label="Close popup"
              className="shrink-0 rounded-xl border border-slate-200 bg-white p-1.5 text-slate-500 transition hover:bg-slate-100 hover:text-slate-700 disabled:opacity-40"
            >
              <IconClose className="h-4 w-4" />
            </button>
          </div>
        )}

        <div className="flex-1 overflow-y-auto px-6 py-5">{children}</div>

        {footer && (
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2.5 border-t border-slate-200 bg-slate-50 px-6 py-3.5">
            {footer}
          </div>
        )}
      </div>
    </div>,
    document.body
  );
}
