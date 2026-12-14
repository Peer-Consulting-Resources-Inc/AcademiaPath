'use client';

import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useLocale } from '@/components/i18n/LocaleProvider';

/**
 * AP-STUDY-04: the course banner's "More" button. A disclosure (not an ARIA menu): it shows the remaining course actions
 * below the banner's buttons, in the page flow so the banner never clips it. Escape closes it and returns focus.
 */
export function CourseActionsMenu({ children }: { children: ReactNode }) {
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);
  return (
    <>
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        aria-controls={id}
        aria-label={t.courses.moreActionsLabel}
        onClick={() => setOpen((value) => !value)}
        className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-white/50 px-3 text-sm font-semibold text-white hover:border-white hover:bg-white/10"
        data-course-more
      >
        {t.courses.moreActions}
        <svg viewBox="0 0 20 20" fill="currentColor" className={`h-4 w-4 transition-transform motion-reduce:transition-none ${open ? 'rotate-180' : ''}`} aria-hidden="true">
          <path fillRule="evenodd" d="M5.22 8.22a.75.75 0 0 1 1.06 0L10 11.94l3.72-3.72a.75.75 0 1 1 1.06 1.06l-4.25 4.25a.75.75 0 0 1-1.06 0L5.22 9.28a.75.75 0 0 1 0-1.06Z" clipRule="evenodd" />
        </svg>
      </button>
      {open ? (
        <div ref={panel} id={id} className="on-light basis-full rounded-xl bg-white p-2 text-slate-900 shadow-raised sm:max-w-sm" data-course-more-panel>
          <ul className="space-y-1">{children}</ul>
        </div>
      ) : null}
    </>
  );
}
