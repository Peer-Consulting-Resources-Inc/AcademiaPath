'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { describeApiError, useCsrfAction } from '@/components/session/useCsrfAction';
import { useSession } from '@/components/session/SessionProvider';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { SelectField } from '@/components/ui/Field';
import { isApiError } from '@/lib/api/client';
import { api } from '@/lib/api/endpoints';
import type { CourseCopy, CourseCopyCounts, CourseCopyPreview, CourseCopySource } from '@/lib/api/types';
import { formatDate, formatDateTime } from '@/lib/i18n/messages';

type Run = { status: 'idle' } | { status: 'running' | 'stopped' | 'error' | 'finished'; copy: CourseCopy };
type Preview = { status: 'idle' } | { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; value: CourseCopyPreview };
const COUNT_KEYS = ['sections', 'prerequisites', 'folders', 'lessons', 'links', 'documents', 'quizzes', 'questions', 'assignments', 'scormPackages', 'rubricTemplates', 'studyPacks', 'examFacts', 'certificatePolicy', 'announcements', 'calendarEvents'] as const;

/**
 * AP-TERM-01 "Copy content from another offering", for administrators and the course's design team (the API enforces
 * it). Choose a source (same subject first), see what would be copied (counts, documents, every date with its new
 * value), then copy: a series of ordinary requests with a progress bar, which Stop ends after the current request and
 * Resume continues (an unfinished copy can be resumed later too; nothing is copied twice).
 */
export function CourseContentCopy({ courseId, published, onCopied }: { courseId: string; published: boolean; onCopied: () => Promise<void> | void }) {
  const { t, locale } = useLocale();
  const c = t.courseCopy;
  const id = useId();
  const { handleUnauthorized } = useSession();
  const [open, setOpen] = useState(false);
  const [sources, setSources] = useState<CourseCopySource[] | null>(null);
  const [sourceId, setSourceId] = useState('');
  const [announcements, setAnnouncements] = useState(false);
  const [calendarEvents, setCalendarEvents] = useState(false);
  const [append, setAppend] = useState(false);
  const [preview, setPreview] = useState<Preview>({ status: 'idle' });
  const [latest, setLatest] = useState<CourseCopy | null>(null);
  const [run, setRun] = useState<Run>({ status: 'idle' });
  const [loadError, setLoadError] = useState<string | null>(null);
  const stopRequested = useRef(false);
  const starting = useCsrfAction();
  const batching = useCsrfAction();

  const failed = useCallback(
    (error: unknown) => {
      if (isApiError(error, 401)) handleUnauthorized();
      return describeApiError(error, locale);
    },
    [handleUnauthorized, locale],
  );

  useEffect(() => {
    let active = true;
    api.getCourseCopy(courseId).then(
      (state) => active && setLatest(state.copy),
      () => undefined,
    );
    return () => {
      active = false;
    };
  }, [courseId]);

  useEffect(() => {
    if (!open || sources) return;
    let active = true;
    api.courseCopySources(courseId).then(
      (list) => active && setSources(list.items),
      (error: unknown) => active && setLoadError(failed(error)),
    );
    return () => {
      active = false;
    };
  }, [open, sources, courseId, failed]);

  useEffect(() => {
    if (!open || !sourceId) {
      setPreview({ status: 'idle' });
      return;
    }
    let active = true;
    setPreview({ status: 'loading' });
    api.previewCourseCopy(courseId, sourceId, { announcements, calendarEvents }).then(
      (value) => active && setPreview({ status: 'ready', value }),
      (error: unknown) => active && setPreview({ status: 'error', message: failed(error) }),
    );
    return () => {
      active = false;
    };
  }, [open, sourceId, announcements, calendarEvents, courseId, failed]);

  const runBatches = async (copy: CourseCopy) => {
    stopRequested.current = false;
    let current = copy;
    setRun({ status: 'running', copy: current });
    while (current.status === 'running') {
      const next = await batching.run((csrf) => api.runCourseCopyBatch(courseId, current.id, csrf));
      if (!next) {
        setRun({ status: 'error', copy: current });
        return;
      }
      current = next;
      setLatest(current);
      if (current.status === 'completed') break;
      if (stopRequested.current) {
        setRun({ status: 'stopped', copy: current });
        return;
      }
      setRun({ status: 'running', copy: current });
    }
    setRun({ status: 'finished', copy: current });
    setPreview({ status: 'idle' });
    setSourceId('');
    await onCopied();
  };

  const start = async () => {
    if (preview.status !== 'ready') return;
    const created = await starting.run((csrf) => api.startCourseCopy(courseId, { sourceCourseId: sourceId, append, announcements, calendarEvents }, csrf));
    if (created) {
      setLatest(created);
      await runBatches(created);
    }
  };

  const unfinished = latest?.status === 'running' && run.status !== 'running' ? latest : null;
  const progress = run.status === 'idle' ? null : run;

  if (!open) {
    return (
      <div className="space-y-2" data-course-copy>
        <Button variant="secondary" onClick={() => setOpen(true)}>
          {c.open}
        </Button>
        {unfinished ? <Alert tone="info">{c.unfinished(unfinished.source.code)}</Alert> : null}
        {latest?.status === 'completed' && latest.completedAt ? <p className="text-sm text-slate-600">{c.lastCopy(latest.source.code, formatDateTime(latest.completedAt, locale))}</p> : null}
      </div>
    );
  }

  const ready = preview.status === 'ready' ? preview.value : null;
  const appendMissing = Boolean(ready?.appendRequired && !append);
  const running = run.status === 'running';
  const sameSubject = (sources ?? []).filter((source) => source.sameSubject);
  const others = (sources ?? []).filter((source) => !source.sameSubject);

  return (
    <section aria-labelledby={`${id}-heading`} className="space-y-4 rounded-2xl border border-slate-200 bg-slate-50 p-4" data-course-copy>
      <h3 id={`${id}-heading`} className="text-base font-semibold text-slate-900">
        {c.heading}
      </h3>
      <p className="text-sm text-slate-600">{c.intro}</p>
      <p className="text-sm text-slate-600">{c.notCopied}</p>
      {loadError ? <Alert tone="error">{loadError}</Alert> : null}

      {unfinished && !progress ? (
        <div className="flex flex-wrap items-center gap-2">
          <Alert tone="info">{c.unfinished(unfinished.source.code)}</Alert>
          <Button size="sm" onClick={() => void runBatches(unfinished)}>
            {c.resume}
          </Button>
        </div>
      ) : null}

      {!unfinished && !running ? (
        <div className="space-y-3">
          {sources === null && !loadError ? <p className="text-sm text-slate-600">{c.loading}</p> : null}
          {sources?.length === 0 ? <p className="text-sm text-slate-600">{c.noSources}</p> : null}
          {sources?.length ? (
            <SelectField
              id={`${id}-source`}
              label={c.source}
              value={sourceId}
              onChange={(event) => {
                setSourceId(event.target.value);
                setAppend(false);
              }}
              options={[
                { value: '', label: c.chooseSource },
                ...[...sameSubject, ...others].map((source) => ({ value: source.id, label: c.sourceOption(source.code, source.title, source.term.name, source.sameSubject) })),
              ]}
            />
          ) : null}
          {ready ? (
            <div className="space-y-1">
              <label className="flex items-center gap-2 text-sm text-slate-800">
                <input type="checkbox" checked={announcements} onChange={(event) => setAnnouncements(event.target.checked)} />
                {c.includeAnnouncements(ready.available.announcements)}
              </label>
              <label className="flex items-center gap-2 text-sm text-slate-800">
                <input type="checkbox" checked={calendarEvents} onChange={(event) => setCalendarEvents(event.target.checked)} />
                {c.includeEvents(ready.available.calendarEvents)}
              </label>
            </div>
          ) : null}
          {preview.status === 'loading' ? <p className="text-sm text-slate-600">{c.loading}</p> : null}
          {preview.status === 'error' ? <Alert tone="error">{preview.message}</Alert> : null}
          {ready ? <PreviewDetails preview={ready} /> : null}
          {ready && published ? <Alert tone="info">{c.publishedWarning}</Alert> : null}
          {ready?.appendRequired ? (
            <div className="space-y-1">
              <p className="text-sm text-amber-900" data-testid="course-copy-append-required">
                {c.appendRequired(ready.targetActivityCount)}
              </p>
              <label className="flex items-center gap-2 text-sm font-medium text-slate-800">
                <input type="checkbox" checked={append} onChange={(event) => setAppend(event.target.checked)} />
                {c.append}
              </label>
            </div>
          ) : null}
          {starting.result ? <Alert tone={starting.result.tone}>{starting.result.message}</Alert> : null}
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => void start()} disabled={!ready || appendMissing || starting.pending}>
              {starting.pending ? c.starting : c.start}
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                setOpen(false);
                setSourceId('');
                setRun({ status: 'idle' });
              }}
            >
              {c.cancel}
            </Button>
          </div>
        </div>
      ) : null}

      {progress ? (
        <div className="space-y-2" aria-live="polite">
          <p className="text-sm font-medium text-slate-800">{c.progressLabel}</p>
          <div
            role="progressbar"
            aria-label={c.progressLabel}
            aria-valuemin={0}
            aria-valuemax={progress.copy.total}
            aria-valuenow={progress.copy.done}
            className="h-2.5 w-full overflow-hidden rounded-full bg-parchment ring-1 ring-slate-200/70 ring-inset"
            data-testid="course-copy-progress"
          >
            <div className="h-full rounded-full bg-brand-600" style={{ width: `${Math.round((progress.copy.done / progress.copy.total) * 100)}%` }} />
          </div>
          <p className="text-sm text-slate-600" data-testid="course-copy-progress-text">
            {progress.status === 'running'
              ? c.progress(progress.copy.done, progress.copy.total)
              : progress.status === 'stopped'
                ? c.stopped(progress.copy.done, progress.copy.total)
                : progress.status === 'error'
                  ? c.failed
                  : c.finished}
          </p>
          <div className="flex flex-wrap gap-2">
            {running ? (
              <Button size="sm" variant="secondary" onClick={() => (stopRequested.current = true)}>
                {c.stop}
              </Button>
            ) : null}
            {progress.status === 'stopped' || progress.status === 'error' ? (
              <Button size="sm" onClick={() => void runBatches(progress.copy)}>
                {c.resume}
              </Button>
            ) : null}
          </div>
          {batching.result?.tone === 'error' ? <Alert tone="error">{batching.result.message}</Alert> : null}
          {progress.status === 'finished' ? <CountList counts={progress.copy.counts} /> : null}
          {progress.copy.skipped.length ? (
            <div>
              <h4 className="text-sm font-semibold text-slate-900">{c.skippedHeading}</h4>
              <ul className="list-disc pl-5 text-sm text-slate-700">
                {progress.copy.skipped.map((item, index) => (
                  <li key={index}>
                    {item.title}: {c.skipReasons[item.reason]}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

function CountList({ counts }: { counts: CourseCopyCounts }) {
  const { t } = useLocale();
  const c = t.courseCopy;
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-3" data-testid="course-copy-counts">
      {COUNT_KEYS.filter((key) => counts[key] > 0).map((key) => (
        <div key={key} className="flex justify-between gap-2 border-b border-slate-200 py-1" data-count={key}>
          <dt className="text-slate-600">{c.counts[key]}</dt>
          <dd className="font-medium text-slate-900">{counts[key]}</dd>
        </div>
      ))}
    </dl>
  );
}

function PreviewDetails({ preview }: { preview: CourseCopyPreview }) {
  const { t, locale } = useLocale();
  const c = t.courseCopy;
  const show = (value: string) => (/^\d{4}-\d{2}-\d{2}$/.test(value) ? formatDate(value, locale) : formatDateTime(value, locale));
  return (
    <div className="space-y-4" data-testid="course-copy-preview">
      <p className="text-sm text-slate-700">{c.shift(preview.shiftDays, formatDate(preview.source.term.startsOn, locale), formatDate(preview.target.term.startsOn, locale))}</p>
      <div>
        <h4 className="text-sm font-semibold text-slate-900">{c.countsHeading}</h4>
        <CountList counts={preview.counts} />
        {preview.counts.sectionsReused ? <p className="mt-1 text-xs text-slate-600">{c.sectionsReused(preview.counts.sectionsReused)}</p> : null}
      </div>
      <div>
        <h4 className="text-sm font-semibold text-slate-900">{c.documentsHeading}</h4>
        {preview.documents.length ? (
          <ul className="mt-1 space-y-1 text-sm" data-testid="course-copy-documents">
            {preview.documents.map((document) => (
              <li key={document.activityId} className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-slate-900">{document.title}</span>
                <span className="text-slate-600">
                  {document.sectionTitle} · {document.fileName} · {c.size(document.byteSize)}
                </span>
                <Badge tone={document.approved ? 'success' : 'neutral'}>{document.approved ? c.approved : c.draft}</Badge>
                {document.mainStudyDocument ? <Badge tone="brand">{c.mainDocument}</Badge> : null}
                <Badge tone="neutral">{c.packs[document.studyPack]}</Badge>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-slate-600">{c.noDocuments}</p>
        )}
      </div>
      <div>
        <h4 className="text-sm font-semibold text-slate-900">{c.datesHeading}</h4>
        {preview.dates.length ? (
          <ul className="mt-1 space-y-1 text-sm" data-testid="course-copy-dates">
            {preview.dates.map((date, index) => (
              <li key={index}>
                <span className="font-medium text-slate-900">{date.title}</span> — {c.dateKinds[date.kind]}
                {date.approvedVersion ? ` ${c.approvedVersion}` : ''}: {c.dateChange(show(date.from), show(date.to))}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-slate-600">{c.noDates}</p>
        )}
      </div>
    </div>
  );
}
