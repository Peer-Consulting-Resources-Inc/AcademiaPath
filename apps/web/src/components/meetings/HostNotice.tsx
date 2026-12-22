'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { api } from '@/lib/api/endpoints';
import type { MeetingAccountOverlap } from '@/lib/api/types';

const WAIT_MS = 400;

/**
 * AP-MEET-04, in the class form while a Meet or Teams meeting hosts (or will host) the class: which account that is, and
 * a warning when it already hosts another class at that time. It never blocks saving, and a failed check shows nothing.
 */
export function HostNotice({ startsAt, endsAt, eventId }: { startsAt: string; endsAt: string; eventId?: string }) {
  const { t } = useLocale();
  const f = t.meetingAccount.form;
  const [found, setFound] = useState<MeetingAccountOverlap | null>(null);
  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      api
        .meetingAccountOverlap({ startsAt, endsAt, eventId })
        .then((value) => active && setFound(value))
        .catch(() => active && setFound(null));
    }, WAIT_MS);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [startsAt, endsAt, eventId]);
  return (
    <div className="space-y-2" aria-live="polite" data-meeting-host={found?.hostedOn ?? 'none'} data-meeting-overlap={found?.overlaps ?? false}>
      {found?.hostedOn ? (
        <p className="text-xs text-slate-500">
          {f.hostedOn[found.hostedOn]}{' '}
          <Link href="/meeting-account" className="font-medium text-brand-700 hover:underline">
            {t.meetingAccount.title}
          </Link>
        </p>
      ) : null}
      {found?.overlaps ? (
        <div className="rounded-lg border border-amber-200 border-l-4 border-l-amber-600 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <p className="font-medium">{f.overlap}</p>
          <p>{f.overlapHint}</p>
        </div>
      ) : null}
    </div>
  );
}
