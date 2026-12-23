'use client';

import { useCallback, useEffect, useState } from 'react';
import { formatGrade20 } from '@/components/assignments/assignmentDisplay';
import { ReleaseGradesButton } from '@/components/grades/ReleaseGradesButton';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { useSession } from '@/components/session/SessionProvider';
import { describeApiError, useCsrfAction } from '@/components/session/useCsrfAction';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { isApiError } from '@/lib/api/client';
import { api } from '@/lib/api/endpoints';
import type { ScormReport, ScormReportRow } from '@/lib/api/types';
import { formatDateTime } from '@/lib/i18n/messages';
import { SCORM_STATUS_TONE } from './ScormPanel';

type Load = { status: 'loading' } | { status: 'error'; error: unknown } | { status: 'ready'; data: ScormReport };

const fullName = (row: ScormReportRow) => `${row.student.givenName} ${row.student.familyName}`;

/**
 * AP-SCORM-02: what the package reported for each active student, exactly as the API returns it. People who release
 * grades can also reset a student's latest attempt (the API checks it and records it in the audit log).
 */
export function ScormReportPanel({ courseId, activityId, canRelease }: { courseId: string; activityId: string; canRelease: boolean }) {
  const { t, locale } = useLocale();
  const r = t.scormPlayback.report;
  const { handleUnauthorized } = useSession();
  const [state, setState] = useState<Load>({ status: 'loading' });
  const [confirming, setConfirming] = useState<string | null>(null);
  const { run, pending, result, clearResult } = useCsrfAction();

  const load = useCallback(
    async (cursor?: string) => {
      try {
        const page = await api.scormReport(courseId, activityId, { limit: 50, cursor });
        setState((current) => ({ status: 'ready', data: cursor && current.status === 'ready' ? { ...page, items: [...current.data.items, ...page.items] } : page }));
      } catch (error) {
        if (isApiError(error, 401)) handleUnauthorized();
        setState({ status: 'error', error });
      }
    },
    [courseId, activityId, handleUnauthorized],
  );
  useEffect(() => {
    void load();
  }, [load]);

  const reset = async (row: ScormReportRow) => {
    clearResult();
    const done = await run((csrf) => api.resetScormAttempt(courseId, activityId, row.student.id, csrf), (value) => r.resetDone(value.attemptNumber));
    setConfirming(null);
    if (done) await load();
  };
  const duration = (seconds: number) => r.duration(Math.floor(seconds / 3600), Math.floor((seconds % 3600) / 60), Math.floor(seconds % 60));

  const graded = state.status === 'ready' && state.data.gradingMethod !== 'none';
  const columns = [r.student, r.status, r.score, r.time, r.attempts, r.lastOpened];
  return (
    <Card as="section" aria-labelledby="scorm-report-heading" className="space-y-4" data-scorm-results>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="scorm-report-heading" className="text-lg font-semibold text-brand-600">
          {r.heading}
        </h2>
        <Button variant="secondary" size="sm" onClick={() => void load()}>
          {r.refresh}
        </Button>
      </div>
      <p className="text-sm text-slate-600">{r.intro}</p>
      {canRelease && graded ? <ReleaseGradesButton courseId={courseId} activityId={activityId} label={r.release} /> : null}
      {result ? <Alert tone={result.tone}>{result.message}</Alert> : null}
      {state.status === 'loading' ? (
        <p role="status" className="text-sm text-slate-600">
          {r.loading}
        </p>
      ) : state.status === 'error' ? (
        <Alert tone="error">{describeApiError(state.error, locale)}</Alert>
      ) : state.data.items.length === 0 ? (
        <p className="text-sm text-slate-600">{r.empty}</p>
      ) : (
        <div className="relative overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 text-slate-500">
              <tr>
                {columns.map((label) => (
                  <th key={label} scope="col" className="py-2 pr-4 font-medium">
                    {label}
                  </th>
                ))}
                {canRelease ? (
                  <th scope="col" className="py-2 font-medium">
                    <span className="sr-only">{r.actions}</span>
                  </th>
                ) : null}
              </tr>
            </thead>
            <tbody>
              {state.data.items.map((row) => (
                <tr key={row.student.id} className="border-b border-slate-100 align-top" data-scorm-student={row.student.email}>
                  <td className="py-2 pr-4">
                    <span className="block text-slate-900">{fullName(row)}</span>
                    <span className="block text-xs break-all text-slate-500">{row.student.email}</span>
                  </td>
                  <td className="py-2 pr-4">
                    <Badge tone={SCORM_STATUS_TONE[row.status]}>{t.scormPlayback.play.statuses[row.status]}</Badge>
                  </td>
                  <td className="py-2 pr-4 whitespace-nowrap">
                    <span className="block font-medium text-slate-900">{row.scorePercent === null ? '—' : `${row.scorePercent}%`}</span>
                    {row.grade20 === null ? null : <span className="block text-xs text-slate-500">{formatGrade20(row.grade20)}</span>}
                  </td>
                  <td className="py-2 pr-4 whitespace-nowrap">{row.attempts ? duration(row.totalSeconds) : '—'}</td>
                  <td className="py-2 pr-4">{row.attempts}</td>
                  <td className="py-2 pr-4">{row.lastOpenedAt ? formatDateTime(row.lastOpenedAt, locale) : r.never}</td>
                  {canRelease ? (
                    <td className="py-2">
                      {!row.attempts ? null : confirming === row.student.id ? (
                        <div className="max-w-xs space-y-2" role="group" aria-label={r.confirm(fullName(row))}>
                          <p className="text-slate-700">{r.confirm(fullName(row))}</p>
                          <div className="flex flex-wrap gap-2">
                            <Button size="sm" disabled={pending} onClick={() => void reset(row)}>
                              {r.confirmYes}
                            </Button>
                            <Button size="sm" variant="secondary" disabled={pending} onClick={() => setConfirming(null)}>
                              {t.common.cancel}
                            </Button>
                          </div>
                        </div>
                      ) : (
                        <Button variant="ghost" size="sm" disabled={pending} onClick={() => setConfirming(row.student.id)}>
                          {r.reset}
                          <span className="sr-only">{r.resetFor(fullName(row))}</span>
                        </Button>
                      )}
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {state.status === 'ready' && state.data.nextCursor ? (
        <Button variant="secondary" size="sm" onClick={() => void load(state.data.nextCursor ?? undefined)}>
          {r.loadMore}
        </Button>
      ) : null}
    </Card>
  );
}
