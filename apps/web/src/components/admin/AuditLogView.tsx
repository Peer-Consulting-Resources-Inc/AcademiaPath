'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { RequireAuth } from '@/components/session/RequireAuth';
import { useSession } from '@/components/session/SessionProvider';
import { describeApiError } from '@/components/session/useCsrfAction';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { SelectField, TextField } from '@/components/ui/Field';
import { PageHeader } from '@/components/ui/PageHeader';
import { LoadingCards } from '@/components/ui/Skeleton';
import { tableClasses } from '@/components/ui/table';
import { isApiError } from '@/lib/api/client';
import { api, loadAll } from '@/lib/api/endpoints';
import type { AuditAction, AuditLogEntry, AuditLogEntryDetail, AuditLogFilters, AuditLogPage, Course, UserSummary } from '@/lib/api/types';
import { auditGroupOf, type AuditGroup } from '@/lib/i18n/catalog/auditLog';
import { addDays, formatInZone, institutionZone, todayIn } from '@/lib/timeZone';

const PAGE_SIZE = 25;
const GROUPS: readonly AuditGroup[] = ['accounts', 'academics', 'content', 'assessment', 'communication', 'audit'];
/** Times and days in the institution time zone (the API counts days there too). */

type Load = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; page: AuditLogPage };
type Detail = { status: 'loading'; entry: AuditLogEntry } | { status: 'error'; entry: AuditLogEntry; message: string } | { status: 'ready'; entry: AuditLogEntryDetail };

/**
 * AP-AUDIT-01 Administration › Audit log: filter, read and export the institution's audit log (read-only). Everything is
 * decided by the API (administrators only, the 366-day limit, the 10,000-row export limit and the redaction of written
 * feedback, comments and secrets); this page shows what the API returns.
 */
export function AuditLogView() {
  return <RequireAuth role="administrator">{() => <Content />}</RequireAuth>;
}

function Content() {
  const { t, locale } = useLocale();
  const a = t.auditLog;
  const { handleUnauthorized } = useSession();
  const today = todayIn(institutionZone());
  const [filters, setFilters] = useState<AuditLogFilters>({ from: addDays(today, -6), to: today });
  const [cursors, setCursors] = useState<Array<string | null>>([null]);
  const [pageIndex, setPageIndex] = useState(0);
  const [state, setState] = useState<Load>({ status: 'loading' });
  const [courses, setCourses] = useState<Course[]>([]);
  const [actorQuery, setActorQuery] = useState('');
  const [actorMatches, setActorMatches] = useState<UserSummary[] | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [exportState, setExportState] = useState<{ status: 'idle' | 'pending' } | { status: 'done'; file: string } | { status: 'error'; message: string }>({ status: 'idle' });
  const dialog = useRef<HTMLDialogElement>(null);

  const messageFor = useCallback(
    (error: unknown) => {
      if (isApiError(error) && error.code === 'RANGE_INVALID') return a.rangeInvalid;
      if (isApiError(error) && error.code === 'EXPORT_TOO_LARGE') return t.errors.codes.EXPORT_TOO_LARGE!;
      return describeApiError(error, locale);
    },
    [a, t, locale],
  );

  const load = useCallback(async () => {
    setState({ status: 'loading' });
    try {
      setState({ status: 'ready', page: await api.listAuditLog(filters, { limit: PAGE_SIZE, cursor: cursors[pageIndex] ?? null }) });
    } catch (error) {
      if (isApiError(error, 401)) handleUnauthorized();
      setState({ status: 'error', message: messageFor(error) });
    }
  }, [filters, cursors, pageIndex, handleUnauthorized, messageFor]);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    void loadAll((page) => api.listCourses(page))
      .then((items) => setCourses([...items].sort((x, y) => x.code.localeCompare(y.code))))
      .catch(() => setCourses([]));
  }, []);

  const apply = (next: AuditLogFilters) => {
    setFilters(next);
    setCursors([null]);
    setPageIndex(0);
    setExportState({ status: 'idle' });
  };
  const goNext = () => {
    if (state.status !== 'ready' || !state.page.nextCursor) return;
    const next = state.page.nextCursor;
    setCursors((previous) => [...previous.slice(0, pageIndex + 1), next]);
    setPageIndex((index) => index + 1);
  };

  const searchActor = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const q = actorQuery.trim();
    if (!q) {
      setActorMatches(null);
      return;
    }
    try {
      setActorMatches((await api.listUsers({ q }, { limit: 10 })).items);
    } catch (error) {
      if (isApiError(error, 401)) handleUnauthorized();
      setActorMatches([]);
    }
  };

  const allActions = useMemo(() => Object.keys(a.actionLabels) as AuditAction[], [a]);
  const selected = new Set(filters.actions ?? []);
  const toggleAction = (action: AuditAction, on: boolean) => {
    const next = new Set(selected);
    if (on) next.add(action);
    else next.delete(action);
    apply({ ...filters, actions: [...next].sort() });
  };

  const actionLabel = (action: string) => a.actionLabels[action as AuditAction] ?? action;
  const entityLabel = (type: string) => a.entityTypes[type] ?? type;
  const when = (iso: string) => formatInZone(iso, institutionZone(), locale);
  /** Compact, with seconds, for the table (its header names the time zone). */
  const short = useMemo(() => new Intl.DateTimeFormat(locale === 'es' ? 'es-PE' : 'en-US', { timeZone: institutionZone(), dateStyle: 'medium', timeStyle: 'medium' }), [locale]);

  const openDetail = async (entry: AuditLogEntry) => {
    setDetail({ status: 'loading', entry });
    if (!dialog.current?.open) dialog.current?.showModal();
    try {
      setDetail({ status: 'ready', entry: await api.getAuditLogEntry(entry.id) });
    } catch (error) {
      if (isApiError(error, 401)) handleUnauthorized();
      setDetail({ status: 'error', entry, message: messageFor(error) });
    }
  };

  const exportCsv = async () => {
    setExportState({ status: 'pending' });
    try {
      const { blob, fileName } = await api.exportAuditLogCsv(filters);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = fileName;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setExportState({ status: 'done', file: fileName });
    } catch (error) {
      if (isApiError(error, 401)) handleUnauthorized();
      setExportState({ status: 'error', message: messageFor(error) });
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        breadcrumbs={[{ label: t.nav.adminOverview, href: '/admin' }, { label: a.title }]}
        breadcrumbLabel={t.common.breadcrumb}
        title={a.title}
        description={a.intro}
        actions={
          <Button size="sm" variant="secondary" onClick={() => void exportCsv()} disabled={exportState.status === 'pending'} aria-describedby="audit-export-hint">
            {exportState.status === 'pending' ? a.exporting : a.exportCsv}
          </Button>
        }
      />
      <p id="audit-export-hint" className="-mt-4 text-xs text-slate-500">
        {a.exportHint}
      </p>
      <div aria-live="polite">
        {exportState.status === 'done' ? <Alert tone="success">{a.exported(exportState.file)}</Alert> : null}
        {exportState.status === 'error' ? <Alert tone="error">{exportState.message}</Alert> : null}
      </div>

      <Card className="space-y-4">
        <h2 className="text-base font-semibold text-slate-900">{a.filters}</h2>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <TextField id="audit-from" label={a.from} type="date" required value={filters.from} hint={a.rangeHint(institutionZone())} onChange={(event) => event.target.value && apply({ ...filters, from: event.target.value })} />
          <TextField id="audit-to" label={a.to} type="date" required value={filters.to} onChange={(event) => event.target.value && apply({ ...filters, to: event.target.value })} />
          <SelectField
            id="audit-course"
            label={a.course}
            value={filters.courseId ?? ''}
            onChange={(event) => apply({ ...filters, courseId: event.target.value || undefined })}
            options={[{ value: '', label: a.anyCourse }, ...courses.map((course) => ({ value: course.id, label: `${course.code} — ${course.title}` }))]}
          />
          <SelectField
            id="audit-actor"
            label={a.actorMatches}
            value={filters.actorId ?? ''}
            onChange={(event) => apply({ ...filters, actorId: event.target.value || undefined })}
            options={[
              { value: '', label: a.anyone },
              ...(actorMatches ?? []).map((user) => ({ value: user.id, label: `${user.givenName} ${user.familyName} (${user.email})` })),
            ]}
          />
        </div>
        <form role="search" onSubmit={(event) => void searchActor(event)} className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <TextField id="audit-actor-search" className="min-w-0 flex-1" label={a.actorSearch} type="search" maxLength={100} value={actorQuery} onChange={(event) => setActorQuery(event.target.value)} />
          <Button type="submit" variant="secondary">
            {a.actorSearchButton}
          </Button>
        </form>
        {actorMatches !== null && actorMatches.length === 0 ? <p className="text-sm text-slate-600">{a.noActorMatches}</p> : null}
        <details className="rounded-lg border border-slate-200" data-audit-actions>
          <summary className="cursor-pointer px-4 py-3 text-sm font-medium text-slate-800">
            {a.actions}: {a.actionsSummary(selected.size)}
          </summary>
          <div className="max-h-96 space-y-4 overflow-y-auto border-t border-slate-200 px-4 py-3">
            {selected.size > 0 ? (
              <Button size="sm" variant="secondary" onClick={() => apply({ ...filters, actions: [] })}>
                {a.clearActions}
              </Button>
            ) : null}
            {GROUPS.map((group) => (
              <fieldset key={group}>
                <legend className="text-sm font-semibold text-slate-800">{a.groups[group]}</legend>
                <div className="mt-2 grid gap-1 sm:grid-cols-2">
                  {allActions
                    .filter((action) => auditGroupOf(action) === group)
                    .sort((x, y) => actionLabel(x).localeCompare(actionLabel(y), locale))
                    .map((action) => (
                      <label key={action} className="flex items-start gap-2 text-sm text-slate-700">
                        <input type="checkbox" className="mt-1" checked={selected.has(action)} onChange={(event) => toggleAction(action, event.target.checked)} />
                        <span>{actionLabel(action)}</span>
                      </label>
                    ))}
                </div>
              </fieldset>
            ))}
          </div>
        </details>
      </Card>

      {state.status === 'loading' ? (
        <LoadingCards label={t.common.loading} count={2} />
      ) : state.status === 'error' ? (
        <Alert tone="error">
          {state.message}{' '}
          <button type="button" className="font-medium underline" onClick={() => void load()}>
            {t.common.retry}
          </button>
        </Alert>
      ) : state.page.items.length === 0 ? (
        <p className="rounded-lg border border-dashed border-slate-300 bg-white px-4 py-8 text-center text-sm text-slate-600">{a.noResults}</p>
      ) : (
        <div className={tableClasses.wrapper}>
          <table className={tableClasses.table} data-audit-results>
            <caption className="sr-only">{a.results}</caption>
            <thead className={tableClasses.head}>
              <tr>
                <th scope="col" className={tableClasses.th}>{a.timeIn(institutionZone())}</th>
                <th scope="col" className={tableClasses.th}>{a.actor}</th>
                <th scope="col" className={tableClasses.th}>{a.action}</th>
                <th scope="col" className={tableClasses.th}>{a.entity}</th>
                <th scope="col" className={tableClasses.th}>{a.course}</th>
                <th scope="col" className={tableClasses.th}>{a.ip}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {state.page.items.map((entry) => (
                <tr key={entry.id} className={tableClasses.row} data-audit-row={entry.id} data-action={entry.action}>
                  <td className={`${tableClasses.td} whitespace-nowrap`}>{short.format(new Date(entry.createdAt))}</td>
                  <td className={tableClasses.td}>
                    {entry.actor ? (
                      <>
                        <div className="font-medium text-slate-900">{entry.actor.name}</div>
                        <div className="break-all text-xs text-slate-500">{entry.actor.email}</div>
                      </>
                    ) : (
                      <span className="text-slate-500">{a.system}</span>
                    )}
                  </td>
                  <td className={tableClasses.td}>
                    {/* The action opens the entry: its name says so to assistive technology and includes the visible label. */}
                    <button
                      type="button"
                      className="text-left font-medium text-brand-700 underline-offset-2 hover:underline"
                      aria-label={a.detailsFor(actionLabel(entry.action), when(entry.createdAt))}
                      onClick={() => void openDetail(entry)}
                    >
                      {actionLabel(entry.action)}
                    </button>
                    <div className="font-mono text-xs text-slate-500">{entry.action}</div>
                  </td>
                  <td className={tableClasses.td}>
                    <div>{entityLabel(entry.entityType)}</div>
                    {entry.entityId ? (
                      <div className="font-mono text-xs text-slate-500" title={entry.entityId}>
                        {entry.entityId.slice(0, 8)}
                      </div>
                    ) : null}
                  </td>
                  <td className={`${tableClasses.td} whitespace-nowrap`}>{entry.course ? <span title={entry.course.title}>{entry.course.code}</span> : a.noCourse}</td>
                  <td className={`${tableClasses.td} font-mono text-xs`}>{entry.ipAddress ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <nav aria-label={a.pagination} className="flex items-center justify-between gap-2">
        <Button variant="secondary" size="sm" disabled={pageIndex === 0 || state.status === 'loading'} onClick={() => setPageIndex((index) => Math.max(0, index - 1))}>
          {a.previous}
        </Button>
        <span className="text-sm text-slate-600" aria-live="polite">
          {a.pageLabel(pageIndex + 1)}
        </span>
        <Button variant="secondary" size="sm" disabled={state.status !== 'ready' || !state.page.nextCursor} onClick={goNext}>
          {a.next}
        </Button>
      </nav>

      <dialog
        ref={dialog}
        aria-labelledby="audit-detail-title"
        onClose={() => setDetail(null)}
        className="m-0 ml-auto h-dvh max-h-dvh w-full max-w-xl overflow-y-auto bg-white p-0 shadow-xl backdrop:bg-slate-900/40"
        data-audit-detail
      >
        {detail ? (
          <div className="space-y-4 p-6">
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-xs font-semibold tracking-wide text-slate-500 uppercase">{a.detailTitle}</p>
                <h2 id="audit-detail-title" className="text-lg font-semibold text-slate-900">
                  {actionLabel(detail.entry.action)}
                </h2>
              </div>
              <Button size="sm" variant="secondary" autoFocus onClick={() => dialog.current?.close()}>
                {a.close}
              </Button>
            </div>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
              <dt className="font-medium text-slate-600">{a.time}</dt>
              <dd>{when(detail.entry.createdAt)}</dd>
              <dt className="font-medium text-slate-600">{a.actor}</dt>
              <dd className="break-all">{detail.entry.actor ? `${detail.entry.actor.name} (${detail.entry.actor.email})` : a.system}</dd>
              <dt className="font-medium text-slate-600">{a.actionCode}</dt>
              <dd className="font-mono text-xs">{detail.entry.action}</dd>
              <dt className="font-medium text-slate-600">{a.entity}</dt>
              <dd>{entityLabel(detail.entry.entityType)}</dd>
              {detail.entry.entityId ? (
                <>
                  <dt className="font-medium text-slate-600">{a.entityId}</dt>
                  <dd className="font-mono text-xs break-all">{detail.entry.entityId}</dd>
                </>
              ) : null}
              <dt className="font-medium text-slate-600">{a.course}</dt>
              <dd>{detail.entry.course ? `${detail.entry.course.code} — ${detail.entry.course.title}` : a.noCourse}</dd>
              <dt className="font-medium text-slate-600">{a.ip}</dt>
              <dd className="font-mono text-xs">{detail.entry.ipAddress ?? '—'}</dd>
            </dl>
            {detail.status === 'loading' ? (
              <p role="status" className="text-sm text-slate-600">
                {a.loadingDetail}
              </p>
            ) : detail.status === 'error' ? (
              <Alert tone="error">{detail.message}</Alert>
            ) : (
              <>
                {(['before', 'after', 'context'] as const).map((key) =>
                  key === 'context' && !detail.entry.context ? null : (
                    <section key={key} aria-labelledby={`audit-detail-${key}`}>
                      <h3 id={`audit-detail-${key}`} className="text-sm font-semibold text-slate-800">
                        {a[key]}
                      </h3>
                      {detail.entry[key] ? (
                        <pre className="mt-1 overflow-x-auto rounded-md bg-slate-50 p-3 text-xs text-slate-800" data-audit-data={key}>
                          {JSON.stringify(detail.entry[key], null, 2)}
                        </pre>
                      ) : (
                        <p className="mt-1 text-sm text-slate-500">{a.nothingRecorded}</p>
                      )}
                    </section>
                  ),
                )}
                <p className="text-xs text-slate-500">{a.redactedNote}</p>
              </>
            )}
          </div>
        ) : null}
      </dialog>
    </div>
  );
}
