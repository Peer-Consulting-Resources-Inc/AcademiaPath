'use client';

import { useState } from 'react';
import { formatInZone } from '@/components/communications/communicationDisplay';
import { useLocale } from '@/components/i18n/LocaleProvider';
import type { useCsrfAction } from '@/components/session/useCsrfAction';
import type { MeetingOptionsApplyResult } from '@/lib/api/types';

type Applied = Pick<MeetingOptionsApplyResult, 'updated' | 'failed'> & { finished: boolean };

/**
 * "Apply to upcoming classes" on the Google Meet and Microsoft Teams cards: the API takes some classes per request, so
 * the page asks until none are left and shows how many are done.
 */
export function useApplyMeetingOptions(
  run: ReturnType<typeof useCsrfAction>['run'],
  send: (after: string | null, csrf: string) => Promise<MeetingOptionsApplyResult>,
  onReconnectNeeded: () => void,
) {
  const [applied, setApplied] = useState<Applied | null>(null);
  const [applying, setApplying] = useState(false);
  const apply = async () => {
    setApplying(true);
    setApplied(null);
    let failed: Applied['failed'] = [];
    await run(async (csrf) => {
      let updated = 0;
      let after: string | null = null;
      do {
        const part: MeetingOptionsApplyResult = await send(after, csrf);
        updated += part.updated;
        failed = [...failed, ...part.failed];
        after = part.next;
        setApplied({ updated, failed, finished: after === null });
      } while (after !== null);
      return true;
    });
    setApplying(false);
    if (failed.some((item) => item.reason === 'reconnect_needed')) onReconnectNeeded();
  };
  return { applied, applying, apply, clearApplied: () => setApplied(null) };
}

type Words = {
  nothing: string;
  updated: (count: number) => string;
  failed: (count: number) => string;
  reasons: Record<Applied['failed'][number]['reason'], string>;
};

/** How many classes were updated, and the ones that were not, with the reason. */
export function MeetingOptionsApplied({ kind, applied, words }: { kind: 'teams' | 'meet'; applied: Applied | null; words: Words }) {
  const { locale } = useLocale();
  if (!applied) return null;
  return (
    <div role="status" className="space-y-2 text-sm" {...{ [`data-${kind}-applied`]: applied.finished ? applied.updated : undefined }}>
      <p className="font-medium text-slate-800">{applied.finished && !applied.updated && !applied.failed.length ? words.nothing : words.updated(applied.updated)}</p>
      {applied.failed.length ? (
        <div className="space-y-1 rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-900" {...{ [`data-${kind}-apply-failed`]: applied.failed.length }}>
          <p>{words.failed(applied.failed.length)}</p>
          <ul className="list-disc space-y-1 pl-5">
            {applied.failed.map((item) => (
              <li key={item.eventId} className="break-words">
                {item.title} · {item.course.code} · {formatInZone(item.startsAt, item.timeZone, locale)}: {words.reasons[item.reason]}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
