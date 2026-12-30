'use client';

import { useState } from 'react';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { useCsrfAction } from '@/components/session/useCsrfAction';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { api } from '@/lib/api/endpoints';
import type { StudyPackCourseRebuildResult } from '@/lib/api/types';

type Item = StudyPackCourseRebuildResult['processed'][number];
type Run = { status: 'running' | 'stopped' | 'finished'; done: number; total: number; next: string | null; items: Item[]; reading: string | null };
/** Before the next request about a PDF that is still being read (another page may be reading it). */
const READING_PAUSE_MS = 2_000;

/**
 * AP-REBUILD-01 C1: builds the study content of every module of the course again with the current rules, in one click.
 * The API handles a few modules per request; this page asks for the next ones until none is left. A PDF that was not read
 * by the PDF reader yet is read first, over several requests when it is long (AP-REBUILD-01B).
 */
export function CourseStudyRebuild({ courseId, onRebuilt }: { courseId: string; onRebuilt: () => Promise<void> }) {
  const { t } = useLocale();
  const r = t.studyPacks.rebuildCourse;
  const { run, result } = useCsrfAction();
  const [state, setState] = useState<Run | null>(null);

  const rebuild = async (previous: Run | null) => {
    let { next, items } = previous ?? { next: null as string | null, items: [] as Item[] };
    setState({ status: 'running', done: items.length, total: previous?.total ?? 0, next, items, reading: null });
    for (;;) {
      const batch = await run((csrf) => api.rebuildCourseStudyPacks(courseId, next, csrf));
      if (!batch) {
        setState((current) => current && { ...current, status: 'stopped' });
        return;
      }
      items = [...items, ...batch.processed.filter((item) => item.outcome !== 'reading')];
      next = batch.next;
      const reading = batch.processed.find((item) => item.outcome === 'reading')?.title ?? null;
      setState({ status: batch.remaining ? 'running' : 'finished', done: items.length, total: batch.total, next, items, reading });
      if (!batch.remaining) break;
      if (reading) await new Promise((resolve) => setTimeout(resolve, READING_PAUSE_MS));
    }
    await onRebuilt();
  };

  const running = state?.status === 'running';
  const failed = state?.items.filter((item) => item.outcome === 'failed') ?? [];
  const count = (outcome: Item['outcome']) => state?.items.filter((item) => item.outcome === outcome).length ?? 0;
  return (
    <section aria-labelledby="study-rebuild-heading" className="space-y-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-panel" data-study-rebuild>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
        <div className="min-w-0">
          <h3 id="study-rebuild-heading" className="font-semibold text-brand-600">
            {r.heading}
          </h3>
          <p className="mt-1 text-sm text-slate-600">{r.hint}</p>
        </div>
        <Button variant="secondary" className="shrink-0" disabled={running} onClick={() => void rebuild(state?.status === 'stopped' ? state : null)}>
          {running ? r.running : state?.status === 'stopped' ? r.resume : r.action}
        </Button>
      </div>
      {state ? (
        <div className="space-y-2" aria-live="polite">
          {running ? (
            <>
              <div role="progressbar" aria-label={r.heading} aria-valuemin={0} aria-valuemax={Math.max(state.total, 1)} aria-valuenow={state.done} className="h-2.5 w-full overflow-hidden rounded-full bg-parchment ring-1 ring-slate-200/70 ring-inset">
                <div className="h-full rounded-full bg-brand-600" style={{ width: `${state.total ? Math.round((state.done / state.total) * 100) : 0}%` }} />
              </div>
              {state.total ? <p className="text-sm text-slate-600">{r.progress(state.done, state.total)}</p> : null}
              {state.reading ? <p className="text-sm break-words text-slate-600">{r.reading(state.reading)}</p> : null}
            </>
          ) : null}
          {result?.tone === 'error' ? <Alert tone="error">{result.message}</Alert> : null}
          {state.status === 'finished' ? <Alert tone={failed.length ? 'info' : 'success'}>{state.items.length ? r.finished(count('published'), count('draft'), failed.length) : r.nothing}</Alert> : null}
          {failed.length ? (
            <ul className="list-disc space-y-0.5 pl-5 text-sm text-slate-700">
              {failed.map((item) => (
                <li key={item.activityId}>{r.failedItem(item.title)}</li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
