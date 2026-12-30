'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { lessonHref } from '@/components/content/SectionActivities';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { RequireAuth } from '@/components/session/RequireAuth';
import { useSession } from '@/components/session/SessionProvider';
import { describeApiError, useCsrfAction } from '@/components/session/useCsrfAction';
import { Alert } from '@/components/ui/Alert';
import { Badge, type BadgeTone } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { SelectField } from '@/components/ui/Field';
import { PageHeader } from '@/components/ui/PageHeader';
import { LoadingCards } from '@/components/ui/Skeleton';
import { tableClasses } from '@/components/ui/table';
import { isApiError } from '@/lib/api/client';
import { api } from '@/lib/api/endpoints';
import type { StudyPackOverviewPage, StudyPackOverviewRow, StudyPackOverviewStatus } from '@/lib/api/types';

const PAGE_SIZE = 50;
/** The API builds at most this many documents per batch request; the next ones in the table show "Building…". */
const BATCH_SIZE = 5;
/** Before the next request about a PDF that is still being read (another page may be reading it). */
const pause = () => new Promise((resolve) => setTimeout(resolve, 2_000));
const STATUSES: readonly StudyPackOverviewStatus[] = ['none', 'draft', 'submitted', 'approved', 'failed'];
const TONES: Record<StudyPackOverviewStatus | 'building', BadgeTone> = { none: 'neutral', building: 'brand', draft: 'neutral', submitted: 'gold', approved: 'success', failed: 'danger' };

type Mode = 'missing' | 'outdated';
type Load = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; page: StudyPackOverviewPage };
type Batch =
  | { status: 'idle' }
  | { status: 'running' | 'stopped' | 'error' | 'finished'; mode: Mode; done: number; total: number; built: number; failed: number };

/** Whether a batch of this mode would build the row (the API decides; this only marks rows as "Building…"). */
const wouldBuild = (mode: Mode, row: StudyPackOverviewRow) => (mode === 'missing' ? row.status === 'none' : row.outdated && row.status !== 'submitted' && row.status !== 'failed');

/**
 * AP-STUDY-07A Administration › Study packs: every main study document across courses with its pack status and rules
 * version, and the batches that give existing courses their packs ("Build missing packs", "Rebuild outdated packs").
 * A batch is a series of ordinary requests (a few documents each, within the usual build time limit), with a progress
 * bar; Stop ends it after the current request and Resume continues. Failures are listed with Retry. Each row links to
 * its document, where the course team reviews the draft and another person approves it, as for any study pack.
 */
export function StudyPacksAdminView() {
  return <RequireAuth role="administrator">{() => <Content />}</RequireAuth>;
}

function Content() {
  const { t, locale } = useLocale();
  const a = t.studyPacks.admin;
  const { handleUnauthorized } = useSession();
  const [filters, setFilters] = useState<{ status?: StudyPackOverviewStatus; courseId?: string }>({});
  const [page, setPage] = useState(1);
  const [state, setState] = useState<Load>({ status: 'loading' });
  const [batch, setBatch] = useState<Batch>({ status: 'idle' });
  const [building, setBuilding] = useState<Set<string>>(new Set());
  const stopRequested = useRef(false);
  const batchAction = useCsrfAction();
  const retryAction = useCsrfAction();

  const load = useCallback(async () => {
    try {
      const next = await api.listStudyPackOverview({ ...filters, page, pageSize: PAGE_SIZE });
      setState({ status: 'ready', page: next });
      return next;
    } catch (error) {
      if (isApiError(error, 401)) handleUnauthorized();
      setState({ status: 'error', message: describeApiError(error, locale) });
      return null;
    }
  }, [filters, page, handleUnauthorized, locale]);

  useEffect(() => {
    void load();
  }, [load]);

  const runBatch = async (mode: Mode, resume: boolean) => {
    if (state.status !== 'ready') return;
    stopRequested.current = false;
    const previous = resume && batch.status !== 'idle' && batch.mode === mode ? batch : null;
    let done = previous?.done ?? 0;
    let built = previous?.built ?? 0;
    let failed = previous?.failed ?? 0;
    let total = done + (mode === 'missing' ? state.page.counts.none : state.page.counts.outdated);
    let current: StudyPackOverviewPage | null = state.page;
    setBatch({ status: 'running', mode, done, total, built, failed });
    for (;;) {
      setBuilding(new Set((current?.items ?? []).filter((row) => wouldBuild(mode, row)).slice(0, BATCH_SIZE).map((row) => row.activityId)));
      const result = await batchAction.run((csrf) => api.runStudyPackBatch(mode, filters.courseId, csrf));
      setBuilding(new Set());
      if (!result) {
        setBatch({ status: 'error', mode, done, total, built, failed });
        return;
      }
      // AP-REBUILD-01B: a PDF that is read over several requests is done with the last of them.
      const reading = result.processed.some((entry) => entry.outcome === 'reading');
      done += result.processed.filter((entry) => entry.outcome !== 'reading').length;
      built += result.processed.filter((entry) => entry.outcome === 'draft' || entry.outcome === 'published').length;
      failed += result.processed.filter((entry) => entry.outcome === 'failed').length;
      total = done + result.remaining;
      current = await load();
      if (result.remaining === 0 || result.processed.length === 0) {
        setBatch({ status: 'finished', mode, done, total, built, failed });
        return;
      }
      if (stopRequested.current) {
        setBatch({ status: 'stopped', mode, done, total, built, failed });
        return;
      }
      setBatch({ status: 'running', mode, done, total, built, failed });
      if (reading) await pause();
    }
  };

  const retry = async (row: StudyPackOverviewRow) => {
    setBuilding(new Set([row.activityId]));
    const updated = await retryAction.run(
      async (csrf) => {
        for (;;) {
          const value = await api.retryStudyPackBuild(row.activityId, csrf);
          if (!value.reading) return value;
          await load();
          await pause();
        }
      },
      (value) => (value.status === 'failed' ? a.retryFailed(row.title) : a.retried(row.title)),
    );
    setBuilding(new Set());
    if (updated) await load();
  };

  const applyFilters = (next: typeof filters) => {
    setFilters(next);
    setPage(1);
  };
  const running = batch.status === 'running';
  const counts = state.status === 'ready' ? state.page.counts : null;
  const pages = state.status === 'ready' ? Math.max(1, Math.ceil(state.page.total / state.page.pageSize)) : 1;

  return (
    <div className="space-y-6">
      <PageHeader breadcrumbs={[{ label: t.nav.adminOverview, href: '/admin' }, { label: a.heading }]} breadcrumbLabel={t.common.breadcrumb} title={a.heading} description={a.intro} />

      <Card className="space-y-4" data-testid="study-pack-batches">
        {state.status === 'ready' ? (
          <p className="text-sm text-slate-600">
            {a.version(state.page.generatorVersion)} · <span data-testid="study-pack-counts">{a.counts(counts!.none, counts!.outdated, counts!.failed)}</span>
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" onClick={() => void runBatch('missing', false)} disabled={running || state.status !== 'ready'}>
            {a.buildMissing}
          </Button>
          <Button size="sm" variant="secondary" onClick={() => void runBatch('outdated', false)} disabled={running || state.status !== 'ready'}>
            {a.rebuildOutdated}
          </Button>
          {running ? (
            <Button size="sm" variant="secondary" onClick={() => (stopRequested.current = true)}>
              {a.stop}
            </Button>
          ) : null}
          {(batch.status === 'stopped' || batch.status === 'error') && !running ? (
            <Button size="sm" variant="secondary" onClick={() => void runBatch(batch.mode, true)}>
              {a.resume}
            </Button>
          ) : null}
        </div>
        {batch.status !== 'idle' ? (
          <div className="space-y-1" aria-live="polite">
            <p className="text-sm font-medium text-slate-800">{a.progressLabel(batch.mode)}</p>
            <div
              role="progressbar"
              aria-label={a.progressLabel(batch.mode)}
              aria-valuemin={0}
              aria-valuemax={Math.max(batch.total, 1)}
              aria-valuenow={batch.done}
              className="h-2.5 w-full overflow-hidden rounded-full bg-parchment ring-1 ring-slate-200/70 ring-inset"
              data-testid="study-pack-progress"
            >
              <div className="h-full rounded-full bg-brand-600" style={{ width: `${batch.total ? Math.round((batch.done / batch.total) * 100) : 100}%` }} />
            </div>
            <p className="text-sm text-slate-600" data-testid="study-pack-progress-text">
              {batch.status === 'running'
                ? a.progress(batch.done, batch.total)
                : batch.status === 'stopped'
                  ? a.stopped(batch.done, batch.total)
                  : batch.status === 'error'
                    ? a.batchFailed
                    : batch.done
                      ? a.finished(batch.built, batch.failed)
                      : a.nothing}
            </p>
          </div>
        ) : null}
        {batchAction.result?.tone === 'error' ? <Alert tone="error">{batchAction.result.message}</Alert> : null}
        {retryAction.result ? <Alert tone={retryAction.result.tone}>{retryAction.result.message}</Alert> : null}
      </Card>

      <Card className="space-y-4">
        <h2 className="text-base font-semibold text-slate-900">{a.filters}</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <SelectField
            id="study-pack-status"
            label={a.status}
            value={filters.status ?? ''}
            onChange={(event) => applyFilters({ ...filters, status: (event.target.value || undefined) as StudyPackOverviewStatus | undefined })}
            options={[{ value: '', label: a.all }, ...STATUSES.map((status) => ({ value: status, label: a.statuses[status] }))]}
          />
          <SelectField
            id="study-pack-course"
            label={a.course}
            value={filters.courseId ?? ''}
            onChange={(event) => applyFilters({ ...filters, courseId: event.target.value || undefined })}
            options={[{ value: '', label: a.all }, ...(state.status === 'ready' ? state.page.courses : []).map((course) => ({ value: course.id, label: `${course.code} — ${course.title}` }))]}
          />
        </div>
      </Card>

      {state.status === 'loading' ? (
        <LoadingCards label={a.loading} count={2} />
      ) : state.status === 'error' ? (
        <Alert tone="error">
          {a.loadError} {state.message}{' '}
          <button type="button" className="font-medium underline" onClick={() => void load()}>
            {t.common.retry}
          </button>
        </Alert>
      ) : state.page.items.length === 0 ? (
        <p className="rounded-lg border border-dashed border-slate-300 bg-white px-4 py-8 text-center text-sm text-slate-600">{a.empty}</p>
      ) : (
        <>
          <div className={tableClasses.wrapper}>
            <table className={tableClasses.table} data-study-pack-overview>
              <caption className="sr-only">{a.tableLabel}</caption>
              <thead className={tableClasses.head}>
                <tr>
                  <th scope="col" className={tableClasses.th}>{a.columns.course}</th>
                  <th scope="col" className={tableClasses.th}>{a.columns.section}</th>
                  <th scope="col" className={tableClasses.th}>{a.columns.document}</th>
                  <th scope="col" className={tableClasses.th}>{a.columns.status}</th>
                  <th scope="col" className={tableClasses.th}>{a.columns.version}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {state.page.items.map((row) => {
                  const shown = building.has(row.activityId) ? 'building' : row.status;
                  return (
                    <tr key={row.activityId} className={tableClasses.row} data-study-pack-row={row.activityId} data-status={shown}>
                      <td className={tableClasses.td}>
                        <span className="font-medium text-slate-900">{row.course.code}</span>
                        <span className="block text-xs text-slate-500">{row.course.title}</span>
                      </td>
                      <td className={tableClasses.td}>{row.section.title}</td>
                      <td className={tableClasses.td}>
                        <Link href={lessonHref(row.course.id, row.activityId)} className="font-medium break-words text-brand-700 hover:underline">
                          {row.title}
                        </Link>
                        <span className="block text-xs break-all text-slate-500">{row.fileName}</span>
                      </td>
                      <td className={tableClasses.td}>
                        <Badge tone={TONES[shown]}>{a.statuses[shown]}</Badge>
                        {row.reading ? <span className="mt-1 block text-xs text-slate-600">{t.publishing.reading.progress(row.reading.pagesRead, row.reading.pageCount)}</span> : null}
                        {row.live && row.status !== 'approved' ? <span className="mt-1 block text-xs text-slate-500">{a.live(row.live.revision, row.live.generatorVersion)}</span> : null}
                        {row.failure ? (
                          <div className="mt-1 space-y-1">
                            <p className="text-xs text-slate-600">
                              {a.failure}: {t.studyPacks.failureReasons[row.failure.code as keyof typeof t.studyPacks.failureReasons] ?? row.failure.message}
                            </p>
                            <Button size="sm" variant="secondary" onClick={() => void retry(row)} disabled={retryAction.pending || running}>
                              {a.retry}
                              <span className="sr-only">: {row.title}</span>
                            </Button>
                          </div>
                        ) : null}
                      </td>
                      <td className={tableClasses.td}>
                        <span className="whitespace-nowrap">{row.generatorVersion ?? '—'}</span>
                        {row.outdated ? (
                          <span className="mt-1 block">
                            <Badge tone="warning">{a.outdated}</Badge>
                          </span>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {pages > 1 ? (
            <nav className="flex flex-wrap items-center justify-between gap-3" aria-label={a.tableLabel}>
              <Button size="sm" variant="secondary" onClick={() => setPage((value) => Math.max(1, value - 1))} disabled={page <= 1}>
                {a.previous}
              </Button>
              <span className="text-sm text-slate-600">{a.page(page, pages)}</span>
              <Button size="sm" variant="secondary" onClick={() => setPage((value) => Math.min(pages, value + 1))} disabled={page >= pages}>
                {a.next}
              </Button>
            </nav>
          ) : null}
        </>
      )}
    </div>
  );
}
