'use client';

import { useCallback, useEffect, useState } from 'react';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { useSession } from '@/components/session/SessionProvider';
import { describeApiError, useCsrfAction } from '@/components/session/useCsrfAction';
import { Alert } from '@/components/ui/Alert';
import { Badge, type BadgeTone } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { isApiError } from '@/lib/api/client';
import { api } from '@/lib/api/endpoints';
import type { Activity, ScormLaunch, ScormLaunchInput, ScormOverview, ScormReportRow } from '@/lib/api/types';
import { formatDateTime } from '@/lib/i18n/messages';
import { ScormPlayer } from './ScormPlayer';

export const SCORM_STATUS_TONE: Record<ScormReportRow['status'], BadgeTone> = { not_started: 'neutral', in_progress: 'brand', completed: 'success', passed: 'success', failed: 'warning' };

type ScormContent = Extract<Activity['content'], { itemCount: number }>;

/** What the package is and how it is graded; its content only opens in the player. */
export function ScormDetails({ content }: { content: ScormContent }) {
  const { t } = useLocale();
  const s = t.scormPlayback;
  const rows = [
    [s.details.standard, t.scorm.standards[content.standard]],
    [s.details.file, content.fileName],
    [s.details.parts, String(content.itemCount)],
    [s.details.grade, s.add.gradingOptions[content.gradingMethod]],
  ];
  return (
    <div className="space-y-3">
      <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
        {rows.map(([label, value]) => (
          <div key={label} className="min-w-0">
            <dt className="text-xs font-semibold tracking-wide text-slate-500 uppercase">{label}</dt>
            <dd className="mt-1 text-sm break-words text-slate-900">{value}</dd>
          </div>
        ))}
      </dl>
      {content.itemCount > 1 || content.sequencing ? <p className="text-sm text-slate-600">{s.add.sequencingNote}</p> : null}
    </div>
  );
}

type Load = { status: 'loading' } | { status: 'error'; error: unknown } | { status: 'ready'; data: ScormOverview };

/**
 * AP-SCORM-02: opens a package. Students see each part with its state, go on where they were and, once an attempt is
 * complete, can start another; staff open the current version as a preview, which records nothing.
 */
export function ScormPanel({ courseId, activity, onProgress }: { courseId: string; activity: Activity; onProgress?: () => void }) {
  const { t, locale } = useLocale();
  const s = t.scormPlayback.play;
  const { handleUnauthorized } = useSession();
  const [state, setState] = useState<Load>({ status: 'loading' });
  const [launch, setLaunch] = useState<ScormLaunch | null>(null);
  const { run, pending, result } = useCsrfAction();
  const load = useCallback(async () => {
    try {
      setState({ status: 'ready', data: await api.scormOverview(courseId, activity.id) });
    } catch (error) {
      if (isApiError(error, 401)) handleUnauthorized();
      setState({ status: 'error', error });
    }
  }, [courseId, activity.id, handleUnauthorized]);
  // A new version of the package has other parts.
  useEffect(() => {
    void load();
  }, [load, activity.content]);

  const open = async (input: ScormLaunchInput) => {
    const opened = await run((csrf) => api.launchScorm(courseId, activity.id, input, csrf));
    if (opened) setLaunch(opened);
  };
  const closed = () => {
    const recorded = launch?.mode === 'normal';
    setLaunch(null);
    void load();
    if (recorded) onProgress?.();
  };

  const overview = state.status === 'ready' ? state.data : null;
  const staff = overview?.viewer === 'staff';
  const action = (status: ScormOverview['items'][number]['status']) => (staff ? s.preview : status === 'in_progress' ? s.resume : status === 'completed' ? s.again : s.start);
  const partTitle = (item: ScormOverview['items'][number], index: number) => item.title ?? s.part(index + 1);
  const single = overview?.items.length === 1 ? overview.items[0]! : null;
  return (
    <Card as="section" aria-labelledby="scorm-play-heading" className="space-y-4" data-scorm-panel={overview?.viewer}>
      <h2 id="scorm-play-heading" className="text-lg font-semibold text-brand-600">
        {s.heading}
      </h2>
      {state.status === 'loading' ? (
        <p role="status" className="text-sm text-slate-600">
          {s.loading}
        </p>
      ) : state.status === 'error' ? (
        <Alert tone="error">{describeApiError(state.error, locale)}</Alert>
      ) : (
        <>
          <p className="text-sm text-slate-600">{staff ? s.staffNote : s.grading[state.data.gradingMethod]}</p>
          {state.data.attempt ? (
            <p className="flex flex-wrap items-center gap-2 text-sm text-slate-700" data-scorm-attempt={state.data.attempt.status}>
              <span className="font-medium">{s.attempt(state.data.attempt.number)}</span>
              <Badge tone={SCORM_STATUS_TONE[state.data.attempt.status]}>{s.statuses[state.data.attempt.status]}</Badge>
              <span className="text-xs text-slate-500">{s.lastOpened(formatDateTime(state.data.attempt.lastOpenedAt, locale))}</span>
            </p>
          ) : null}
          {single ? (
            <Button disabled={pending} onClick={() => void open({ itemId: single.id })}>
              {action(single.status)}
            </Button>
          ) : (
            <div className="space-y-2">
              <h3 className="text-sm font-semibold text-slate-800">{s.partsHeading}</h3>
              <ol className="divide-y divide-slate-100 rounded-lg border border-slate-200">
                {state.data.items.map((item, index) => (
                  <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3" data-scorm-part={partTitle(item, index)} data-scorm-part-status={item.status ?? undefined}>
                    <span className="min-w-0 font-medium break-words text-slate-900">{partTitle(item, index)}</span>
                    <span className="flex flex-wrap items-center gap-2">
                      {item.status ? <Badge tone={SCORM_STATUS_TONE[item.status]}>{s.statuses[item.status]}</Badge> : null}
                      <Button size="sm" variant="secondary" disabled={pending} onClick={() => void open({ itemId: item.id })}>
                        {action(item.status)}
                        <span className="sr-only">: {partTitle(item, index)}</span>
                      </Button>
                    </span>
                  </li>
                ))}
              </ol>
            </div>
          )}
          {state.data.canStartNewAttempt ? (
            <Button variant="secondary" size="sm" disabled={pending} onClick={() => void open({ newAttempt: true })}>
              {s.newAttempt}
            </Button>
          ) : null}
        </>
      )}
      {result ? <Alert tone={result.tone}>{result.message}</Alert> : null}
      {launch ? <ScormPlayer key={launch.launchId} courseId={courseId} activityId={activity.id} title={launch.item.title ?? activity.title} launch={launch} onClose={closed} /> : null}
    </Card>
  );
}
