'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { RequireAuth } from '@/components/session/RequireAuth';
import { useSession } from '@/components/session/SessionProvider';
import { describeApiError, useCsrfAction } from '@/components/session/useCsrfAction';
import { Alert } from '@/components/ui/Alert';
import { Badge, type BadgeTone } from '@/components/ui/Badge';
import { Button, buttonClasses } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { SelectField, TextField } from '@/components/ui/Field';
import { PageHeader } from '@/components/ui/PageHeader';
import { ScrollRegion } from '@/components/ui/ScrollRegion';
import { LoadingCards } from '@/components/ui/Skeleton';
import { StatCard } from '@/components/ui/StatCard';
import { tableClasses } from '@/components/ui/table';
import { isApiError } from '@/lib/api/client';
import { api } from '@/lib/api/endpoints';
import type { AtRiskReport, AtRiskStudent, Course, CurrentUser, RiskLevel, RiskSignal, RiskSort, RiskThresholds, RiskThresholdsInput } from '@/lib/api/types';
import { formatDate, type Locale, type Messages } from '@/lib/i18n/messages';
import { formatPlainDate } from '@/lib/timeZone';

type Threshold = keyof RiskThresholdsInput;
const THRESHOLDS: Threshold[] = ['lowGradePercent', 'minReleasedGrades', 'inactivityDays', 'paceGapPoints', 'missingWorkHigh'];
/** Allowed values and defaults, as the API publishes them (the API validates; these only guide the form). */
const RANGES: Record<Threshold, { min: number; max: number; byDefault: number }> = {
  lowGradePercent: { min: 1, max: 100, byDefault: 60 },
  minReleasedGrades: { min: 1, max: 50, byDefault: 2 },
  inactivityDays: { min: 1, max: 180, byDefault: 7 },
  paceGapPoints: { min: 1, max: 100, byDefault: 25 },
  missingWorkHigh: { min: 1, max: 50, byDefault: 2 },
};
// AP-UI-01: high in red, medium in amber (the level's name is always shown too, so colour is never the only cue).
const LEVEL_TONE: Record<RiskLevel, BadgeTone> = { high: 'danger', medium: 'warning', none: 'neutral' };
const SORTS: RiskSort[] = ['risk', 'name', 'lastActivity', 'completion', 'average', 'missing'];
const PAGE = 50;

type ViewState =
  | { status: 'loading' }
  | { status: 'not-found' }
  | { status: 'error'; message: string }
  | { status: 'ready'; course: Course; report: AtRiskReport; rows: AtRiskStudent[] };

/**
 * AP-ANALYTICS-01: the course's at-risk students for its teaching staff (instructors, non-editing instructors) and
 * administrators. Every flag, reason and figure comes from the API; the page only presents them. Instructors and
 * administrators can change the course's thresholds.
 */
export function AtRiskView({ courseId }: { courseId: string }) {
  return <RequireAuth>{(user) => <AtRiskContent courseId={courseId} user={user} />}</RequireAuth>;
}

/** One signal as a sentence in the interface language, from the API's numbers. */
function reasonOf(signal: RiskSignal, m: Messages['atRisk']): string {
  switch (signal.type) {
    case 'missing_work':
      return m.reasons.missingWork(signal.missingCount);
    case 'low_performance':
      return m.reasons.lowPerformance(signal.averagePercent, signal.thresholdPercent, signal.releasedGrades);
    case 'inactivity':
      return signal.lastActivityAt ? m.reasons.inactivity(signal.daysInactive) : m.reasons.neverActive(signal.daysInactive);
    case 'behind_schedule':
      return m.reasons.behindSchedule(signal.completionPercent, signal.expectedPercent);
  }
}

/** Whether the course is running, or why not and from or until when. */
function timingText(timing: AtRiskReport['course'], m: Messages['atRisk'], locale: Locale): string {
  const { notRunningReason: reason, startsOn, endsOn, expectedPercent } = timing;
  if (reason === 'not_started' && startsOn) return m.courseNotRunning.not_started(formatPlainDate(startsOn, locale));
  if (reason === 'ended' && endsOn) return m.courseNotRunning.ended(formatPlainDate(endsOn, locale));
  if (reason) return m.courseNotRunning[reason === 'archived' ? 'archived' : 'not_published'];
  return expectedPercent === null ? m.courseRunningNoDates : m.courseRunning(expectedPercent);
}

function AtRiskContent({ courseId, user }: { courseId: string; user: CurrentUser }) {
  const { t, locale } = useLocale();
  const m = t.atRisk;
  const { handleUnauthorized } = useSession();
  const [state, setState] = useState<ViewState>({ status: 'loading' });
  const [level, setLevel] = useState<RiskLevel | ''>('');
  const [sort, setSort] = useState<RiskSort>('risk');
  const [more, setMore] = useState(false);

  const load = useCallback(async () => {
    try {
      const [course, report] = await Promise.all([api.getCourse(courseId), api.atRiskReport(courseId, { level, sort }, { limit: PAGE })]);
      setState({ status: 'ready', course, report, rows: report.items });
    } catch (error) {
      if (isApiError(error, 401)) handleUnauthorized();
      else if (isApiError(error, 404) || isApiError(error, 403)) setState({ status: 'not-found' });
      else setState({ status: 'error', message: describeApiError(error, locale) });
    }
  }, [courseId, level, sort, handleUnauthorized, locale]);

  useEffect(() => {
    void load();
  }, [load]);

  const loadMore = async () => {
    if (state.status !== 'ready' || !state.report.nextCursor) return;
    setMore(true);
    try {
      const next = await api.atRiskReport(courseId, { level, sort }, { limit: PAGE, cursor: state.report.nextCursor });
      setState({ ...state, report: next, rows: [...state.rows, ...next.items] });
    } catch (error) {
      setState({ status: 'error', message: describeApiError(error, locale) });
    } finally {
      setMore(false);
    }
  };

  const backLink = (
    <Link href={`/courses/${courseId}`} className={buttonClasses({ variant: 'secondary', size: 'sm' })}>
      {t.content.view.backToCourse}
    </Link>
  );
  if (state.status === 'loading') return <LoadingCards label={m.loading} count={2} />;
  if (state.status === 'not-found') {
    return <EmptyState titleAs="h1" title={t.courses.notAvailableTitle} description={t.courses.notAvailableDescription} action={backLink} />;
  }
  if (state.status === 'error') {
    return (
      <div className="space-y-4">
        <PageHeader title={m.title} />
        <Alert tone="error">{state.message}</Alert>
        {backLink}
      </div>
    );
  }

  const { course, report, rows } = state;
  const canConfigure = user.systemRole === 'administrator' || course.viewerRole === 'instructor';
  return (
    <div className="space-y-6">
      <PageHeader
        title={m.title}
        kicker={course.code}
        description={m.intro}
        breadcrumbLabel={t.common.breadcrumb}
        breadcrumbs={[{ label: t.nav.myCourses, href: '/courses' }, { label: course.title, href: `/courses/${course.id}` }, { label: m.title }]}
      />
      {/* A standing notice, not a live message: read in page order, never announced on load. */}
      <p className="rounded-md border border-l-4 border-slate-200 border-l-gold-400 bg-slate-50 px-4 py-3 text-sm text-slate-700" data-risk-notice>
        {m.notice}
      </p>

      <section aria-labelledby="risk-summary-heading" className="space-y-2">
        <h2 id="risk-summary-heading" className="text-lg font-semibold text-brand-600">
          {m.summary}
        </h2>
        <dl className="grid gap-4 sm:grid-cols-3" data-risk-summary>
          {(['high', 'medium', 'none'] as const).map((key) => (
            <StatCard key={key} label={m.levels[key]} value={<span data-risk-count={key}>{report.summary[key]}</span>} hint={m.levelStudents(report.summary[key])} />
          ))}
        </dl>
        <p className="text-sm text-slate-600" data-testid="course-timing">
          {timingText(report.course, m, locale)}
        </p>
      </section>

      <div className="flex flex-wrap items-end gap-4">
        <SelectField
          id="risk-level"
          label={m.filter}
          value={level}
          onChange={(event) => setLevel(event.target.value as RiskLevel | '')}
          options={[{ value: '', label: m.allLevels }, ...(['high', 'medium', 'none'] as const).map((key) => ({ value: key, label: m.levels[key] }))]}
          className="min-w-48"
        />
        <SelectField
          id="risk-sort"
          label={m.sort}
          value={sort}
          onChange={(event) => setSort(event.target.value as RiskSort)}
          options={SORTS.map((key) => ({ value: key, label: m.sorts[key] }))}
          className="min-w-64"
        />
        <ExportButton courseId={courseId} level={level} sort={sort} />
      </div>

      {rows.length === 0 ? (
        <EmptyState title={level ? m.noMatches : m.noStudents} />
      ) : (
        <ScrollRegion label={m.table} className={tableClasses.wrapper}>
          <table className={tableClasses.table} data-risk-table>
            <caption className="sr-only">{m.table}</caption>
            <thead className={tableClasses.head}>
              <tr>
                <th scope="col" className={tableClasses.th}>
                  {m.columns.student}
                </th>
                <th scope="col" className={tableClasses.th}>
                  {m.columns.level}
                </th>
                <th scope="col" className={`${tableClasses.th} min-w-64`}>
                  {m.columns.reasons}
                </th>
                <th scope="col" className={tableClasses.th}>
                  {m.columns.lastActivity}
                </th>
                <th scope="col" className={tableClasses.th}>
                  {m.columns.completion}
                </th>
                <th scope="col" className={tableClasses.th}>
                  {m.columns.average}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((row) => {
                const name = `${row.student.givenName} ${row.student.familyName}`;
                return (
                  <tr key={row.student.id} className={tableClasses.row} data-risk-student={row.student.email} data-risk-level={row.level}>
                    <td className={tableClasses.td}>
                      <Link href={`/courses/${courseId}/grades/students/${row.student.id}`} aria-label={m.gradebook(name)} className="font-medium text-brand-700 hover:underline">
                        {name}
                      </Link>
                      <p className="text-xs break-all text-slate-500">{row.student.email}</p>
                    </td>
                    <td className={`${tableClasses.td} whitespace-nowrap`}>
                      <Badge tone={LEVEL_TONE[row.level]}>{m.levels[row.level]}</Badge>
                    </td>
                    <td className={tableClasses.td}>
                      {row.signals.length ? (
                        <ul className="list-disc space-y-1 pl-5 text-sm" data-risk-reasons>
                          {row.signals.map((signal) => (
                            <li key={signal.type} data-risk-signal={signal.type}>
                              {reasonOf(signal, m)}
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <span className="text-sm text-slate-500">{m.noFlags}</span>
                      )}
                      {row.missingAssignments.length ? (
                        <p className="mt-1 text-xs text-slate-600">
                          {m.missingList} {row.missingAssignments.map((item) => item.title).join(', ')}
                        </p>
                      ) : null}
                    </td>
                    <td className={`${tableClasses.td} whitespace-nowrap`}>{row.lastActivityAt ? formatDate(row.lastActivityAt, locale) : m.never}</td>
                    <td className={`${tableClasses.td} whitespace-nowrap`}>{row.completionPercent === null ? '—' : `${row.completionPercent}%`}</td>
                    <td className={`${tableClasses.td} whitespace-nowrap`}>{row.releasedAverage === null ? '—' : `${row.releasedAverage}%`}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </ScrollRegion>
      )}
      {report.nextCursor ? (
        <Button variant="secondary" onClick={() => void loadMore()} disabled={more}>
          {more ? m.loadingMore : m.loadMore}
        </Button>
      ) : null}

      <ThresholdsCard courseId={courseId} thresholds={report.thresholds} canConfigure={canConfigure} onSaved={load} />
      {backLink}
    </div>
  );
}

/** Downloads the server-built CSV for the current filter and sort (never built in the browser). */
function ExportButton({ courseId, level, sort }: { courseId: string; level: RiskLevel | ''; sort: RiskSort }) {
  const { t, locale } = useLocale();
  const m = t.atRisk;
  const [state, setState] = useState<'idle' | 'busy' | 'failed'>('idle');
  const download = async () => {
    setState('busy');
    try {
      const { blob, fileName } = await api.exportAtRiskCsv(courseId, { level, sort, language: locale });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = fileName;
      document.body.append(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      setState('idle');
    } catch {
      setState('failed');
    }
  };
  return (
    <span className="inline-flex flex-col gap-1">
      <Button variant="secondary" onClick={() => void download()} disabled={state === 'busy'} data-risk-export>
        {state === 'busy' ? m.exporting : m.exportCsv}
      </Button>
      {state === 'failed' ? <Alert tone="error">{m.exportFailed}</Alert> : null}
    </span>
  );
}

const asText = (thresholds: RiskThresholdsInput) => Object.fromEntries(THRESHOLDS.map((key) => [key, String(thresholds[key])])) as Record<Threshold, string>;

/** The course's thresholds: a form for instructors and administrators, read-only for non-editing instructors. */
function ThresholdsCard({ courseId, thresholds, canConfigure, onSaved }: { courseId: string; thresholds: RiskThresholds; canConfigure: boolean; onSaved: () => Promise<void> }) {
  const { t } = useLocale();
  const s = t.atRisk.settings;
  const { run, pending, result, clearResult } = useCsrfAction();
  const [values, setValues] = useState<Record<Threshold, string>>(() => asText(thresholds));
  const [errors, setErrors] = useState<Partial<Record<Threshold, boolean>>>({});

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const invalid: Partial<Record<Threshold, boolean>> = {};
    const body = {} as RiskThresholdsInput;
    for (const key of THRESHOLDS) {
      const value = Number(values[key]);
      if (!/^\d+$/.test(values[key].trim()) || value < RANGES[key].min || value > RANGES[key].max) invalid[key] = true;
      body[key] = value;
    }
    setErrors(invalid);
    if (Object.keys(invalid).length) {
      document.getElementById(`risk-${THRESHOLDS.find((key) => invalid[key])}`)?.focus();
      return;
    }
    const saved = await run((csrf) => api.updateRiskThresholds(courseId, body, csrf), () => s.saved);
    if (saved) {
      setValues(asText(saved));
      await onSaved();
    }
  };

  return (
    <Card as="section" aria-labelledby="risk-thresholds-heading" className="space-y-4" data-risk-thresholds>
      <div className="space-y-1">
        <h2 id="risk-thresholds-heading" className="text-lg font-semibold text-brand-600">
          {s.heading}
        </h2>
        <p className="text-sm text-slate-600">{canConfigure ? s.intro : s.readOnly}</p>
        {thresholds.isDefault ? <p className="text-xs text-slate-500">{s.defaults}</p> : null}
      </div>
      {result ? <Alert tone={result.tone}>{result.message}</Alert> : null}
      {canConfigure ? (
        <form noValidate onSubmit={(event) => void submit(event)} className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            {THRESHOLDS.map((key) => (
              <TextField
                key={key}
                id={`risk-${key}`}
                label={s.fields[key]}
                type="number"
                inputMode="numeric"
                min={RANGES[key].min}
                max={RANGES[key].max}
                step={1}
                required
                value={values[key]}
                onChange={(event) => {
                  clearResult();
                  setValues({ ...values, [key]: event.target.value });
                }}
                hint={s.range(RANGES[key].min, RANGES[key].max, RANGES[key].byDefault)}
                error={errors[key] ? s.invalid(RANGES[key].min, RANGES[key].max) : undefined}
              />
            ))}
          </div>
          <div className="flex flex-wrap gap-3">
            <Button type="submit" disabled={pending}>
              {pending ? s.saving : s.save}
            </Button>
            <Button
              variant="secondary"
              disabled={pending}
              onClick={() => {
                clearResult();
                setErrors({});
                setValues(asText({ lowGradePercent: 60, minReleasedGrades: 2, inactivityDays: 7, paceGapPoints: 25, missingWorkHigh: 2 }));
              }}
            >
              {s.useDefaults}
            </Button>
          </div>
        </form>
      ) : (
        <dl className="grid gap-2 text-sm sm:grid-cols-2">
          {THRESHOLDS.map((key) => (
            <div key={key}>
              <dt className="text-slate-600">{s.fields[key]}</dt>
              <dd className="font-medium text-slate-900">{thresholds[key]}</dd>
            </div>
          ))}
        </dl>
      )}
    </Card>
  );
}
