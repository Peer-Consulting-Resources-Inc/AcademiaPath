'use client';

import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useLocale } from '@/components/i18n/LocaleProvider';

/**
 * AP-UI-05: a small "i" button that shows an explanation students may want but do not need on the page (how a tool
 * works). A disclosure: Enter or Space opens it, Escape or a click elsewhere closes it and returns focus. On phones the
 * panel sits at the bottom of the screen so it never overflows.
 */
export function InfoPopover({ label, children }: { label?: string; children: ReactNode }) {
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  const id = useId();
  const wrapper = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      button.current?.focus();
    };
    const onPointer = (event: PointerEvent) => {
      if (!wrapper.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointer);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointer);
    };
  }, [open]);
  return (
    <span ref={wrapper} className="relative inline-flex align-middle">
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        aria-controls={id}
        aria-label={label ?? t.common.moreInfo}
        onClick={() => setOpen((value) => !value)}
        className="inline-flex h-6 w-6 items-center justify-center rounded-full text-xs font-bold text-brand-700 ring-1 ring-brand-200 hover:bg-brand-50"
        data-info-popover
      >
        i
      </button>
      {open ? (
        <span
          id={id}
          role="note"
          className="fixed inset-x-4 bottom-4 z-40 block rounded-2xl bg-white p-4 text-left text-sm leading-relaxed font-normal text-slate-700 shadow-2xl ring-1 ring-slate-200 sm:absolute sm:inset-x-auto sm:bottom-auto sm:left-0 sm:top-full sm:mt-2 sm:w-80"
        >
          {children}
        </span>
      ) : null}
    </span>
  );
}
