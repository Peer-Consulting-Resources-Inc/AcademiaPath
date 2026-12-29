'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { useLocalizedState } from '@/components/i18n/useLocalizedState';
import { ReleaseGradesButton } from '@/components/grades/ReleaseGradesButton';
import { useSession } from '@/components/session/SessionProvider';
import { describeApiError, useCsrfAction } from '@/components/session/useCsrfAction';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { isApiError } from '@/lib/api/client';
import { api } from '@/lib/api/endpoints';
import type { AssignmentSubmissionDetail, AssignmentSubmissionSummary } from '@/lib/api/types';
import { formatDateTimeOrDash } from '@/lib/i18n/messages';
import { formatGrade20, GradeStatusBadge } from './assignmentDisplay';

type Load<T> = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; data: T };
const FEEDBACK_LIMIT = 5000;
const COMMENT_LIMIT = 2000;

/** Submissions with grading status. Graders score each rubric criterion; the server computes the grade. */
export function AssignmentGradingPanel({ courseId, assignmentId, canGrade, canRelease }: { courseId: string; assignmentId: string; canGrade: boolean; canRelease: boolean }) {
  const { handleUnauthorized } = useSession();
  const { t, locale } = useLocale();
  const g = t.assignments.grading;
  const [list, setList] = useState<Load<AssignmentSubmissionSummary[]>>({ status: 'loading' });
  const [selected, setSelected] = useState<Load<AssignmentSubmissionDetail> | null>(null);

  const fail = useCallback(
    (error: unknown) => {
      if (isApiError(error, 401)) handleUnauthorized();
      return describeApiError(error, locale);
    },
    [handleUnauthorized, locale],
  );

  const load = useCallback(async () => {
    try {
      setList({ status: 'ready', data: (await api.listSubmissions(courseId, assignmentId, { limit: 100 })).items });
    } catch (error) {
      setList({ status: 'error', message: fail(error) });
    }
  }, [courseId, assignmentId, fail]);

  useEffect(() => {
    void load();
  }, [load]);

  const open = async (submissionId: string) => {
    setSelected({ status: 'loading' });
    try {
      setSelected({ status: 'ready', data: await api.getSubmission(courseId, assignmentId, submissionId) });
    } catch (error) {
      setSelected({ status: 'error', message: fail(error) });
    }
  };

  return (
    <Card as="section" aria-labelledby="submissions-heading" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="submissions-heading" className="text-lg font-semibold text-brand-600">
          {g.heading}
        </h2>
        <Button variant="secondary" size="sm" onClick={() => void load()}>
          {g.refresh}
        </Button>
      </div>
      <p className="text-sm text-slate-600">
        {g.note}
      </p>
      {canRelease ? <ReleaseGradesButton courseId={courseId} activityId={assignmentId} label={g.release} onReleased={() => void load()} /> : null}
      {list.status === 'loading' ? (
        <p role="status" className="text-sm text-slate-600">
          {g.loading}
        </p>
      ) : list.status === 'error' ? (
        <Alert tone="error">{list.message}</Alert>
      ) : list.data.length === 0 ? (
        <p className="text-sm text-slate-600">{g.empty}</p>
      ) : (
        <div className="relative overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 text-slate-500">
              <tr>
                <th scope="col" className="py-2 pr-4 font-medium">
                  {g.student}
                </th>
                <th scope="col" className="py-2 pr-4 font-medium">
                  {g.submitted}
                </th>
                <th scope="col" className="py-2 pr-4 font-medium">
                  {g.grade}
                </th>
                <th scope="col" className="py-2 pr-4 font-medium">
                  {g.status}
                </th>
                <th scope="col" className="py-2 font-medium">
                  <span className="sr-only">{g.actions}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {list.data.map((row) => (
                <tr key={row.id} className="border-b border-slate-100">
                  <td className="py-2 pr-4">
                    <span className="block text-slate-900">
                      {row.student.givenName} {row.student.familyName}
                    </span>
                    <span className="block text-xs break-all text-slate-500">{row.student.email}</span>
                  </td>
                  <td className="py-2 pr-4">
                    {formatDateTimeOrDash(row.submittedAt, locale)}
                    {row.isLate ? <span className="ml-1 text-xs font-medium text-amber-700">{g.late}</span> : null}
                  </td>
                  <td className="py-2 pr-4 font-medium">
                    {row.grade ? `${row.grade.points} / ${row.grade.maxPoints} · ${formatGrade20(row.grade.grade20)}` : '—'}
                  </td>
                  <td className="py-2 pr-4">
                    <GradeStatusBadge status={row.status} />
                  </td>
                  <td className="py-2">
                    <Button variant="ghost" size="sm" onClick={() => void open(row.id)}>
                      {canGrade ? g.gradeAction : g.view}
                      <span className="sr-only"> {g.submissionOf(row.student.email)}</span>
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {selected?.status === 'loading' ? (
        <p role="status" className="text-sm text-slate-600">
          {g.loadingOne}
        </p>
      ) : selected?.status === 'error' ? (
        <Alert tone="error">{selected.message}</Alert>
      ) : selected?.status === 'ready' ? (
        <GradingForm
          key={selected.data.id}
          courseId={courseId}
          assignmentId={assignmentId}
          submission={selected.data}
          canGrade={canGrade}
          onSaved={(saved) => {
            setSelected({ status: 'ready', data: saved });
            void load();
          }}
          onClose={() => setSelected(null)}
        />
      ) : null}
    </Card>
  );
}

function GradingForm({
  courseId,
  assignmentId,
  submission,
  canGrade,
  onSaved,
  onClose,
}: {
  courseId: string;
  assignmentId: string;
  submission: AssignmentSubmissionDetail;
  canGrade: boolean;
  onSaved: (saved: AssignmentSubmissionDetail) => void;
  onClose: () => void;
}) {
  const initial = new Map(submission.scores.map((score) => [score.criterionId, score]));
  const [points, setPoints] = useState<Record<string, string>>(
    Object.fromEntries(submission.rubric.filter((c) => !c.levels.length).map((c) => [c.id, initial.has(c.id) ? String(initial.get(c.id)!.points) : ''])),
  );
  // AP-RUBRIC-01: the chosen level of each levelled criterion, and a comment on any criterion.
  const [levels, setLevels] = useState<Record<string, string>>(
    Object.fromEntries(submission.rubric.filter((c) => c.levels.length).map((c) => [c.id, initial.get(c.id)?.level?.id ?? ''])),
  );
  const [comments, setComments] = useState<Record<string, string>>(Object.fromEntries(submission.rubric.map((c) => [c.id, initial.get(c.id)?.comment ?? ''])));
  const [feedback, setFeedback] = useState(submission.feedback ?? '');
  const [error, setError] = useLocalizedState<string | null>(null);
  const { run, pending, result, clearResult } = useCsrfAction();
  const { t, locale } = useLocale();
  const g = t.assignments.grading;
  // A preview of the sum while grading; the saved grade is always calculated by the server.
  const liveTotal = submission.rubric.reduce((total, criterion) => {
    if (criterion.levels.length) return total + (criterion.levels.find((level) => level.id === levels[criterion.id])?.points ?? 0);
    const value = (points[criterion.id] ?? '').trim();
    return total + (/^\d+$/.test(value) ? Math.min(Number(value), criterion.maxPoints) : 0);
  }, 0);

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    for (const criterion of submission.rubric) {
      if (criterion.levels.length) {
        if (!criterion.levels.some((level) => level.id === levels[criterion.id])) {
          setError((m) => m.assignments.grading.chooseLevel(criterion.title));
          return;
        }
      } else {
        const value = points[criterion.id] ?? '';
        const n = Number(value);
        if (!/^\d+$/.test(value.trim()) || n > criterion.maxPoints) {
          setError((m) => m.assignments.grading.scoreRange(criterion.title, criterion.maxPoints));
          return;
        }
      }
      if ((comments[criterion.id] ?? '').trim().length > COMMENT_LIMIT) {
        setError((m) => m.assignments.grading.commentLength(criterion.title, COMMENT_LIMIT));
        return;
      }
    }
    if (feedback.length > FEEDBACK_LIMIT) {
      setError((m) => m.assignments.grading.feedbackLength(FEEDBACK_LIMIT));
      return;
    }
    setError(null);
    const saved = await run(
      (csrf) =>
        api.gradeSubmission(
          courseId,
          assignmentId,
          submission.id,
          {
            scores: submission.rubric.map((criterion) => {
              const comment = (comments[criterion.id] ?? '').trim();
              return {
                criterionId: criterion.id,
                ...(criterion.levels.length ? { levelId: levels[criterion.id] } : { points: Number(points[criterion.id]) }),
                ...(comment ? { comment } : {}),
              };
            }),
            ...(feedback.trim() ? { feedback: feedback.trim() } : {}),
          },
          csrf,
        ),
      (value) => g.saved(value.grade?.points ?? 0, value.grade?.maxPoints ?? 0, formatGrade20(value.grade?.grade20 ?? null)),
    );
    if (saved) onSaved(saved);
  };

  return (
    <section aria-labelledby="grading-heading" className="space-y-4 border-t border-slate-200 pt-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 id="grading-heading" className="font-semibold text-slate-900">
          {submission.student.givenName} {submission.student.familyName}
          {submission.grade ? ` — ${submission.grade.points} / ${submission.grade.maxPoints} (${formatGrade20(submission.grade.grade20)})` : ''}
        </h3>
        <Button variant="ghost" size="sm" onClick={onClose}>
          {g.close}
        </Button>
      </div>
      <p className="text-xs text-slate-500">
        {g.submittedAt(formatDateTimeOrDash(submission.submittedAt, locale), submission.isLate)}
      </p>
      <div className="whitespace-pre-wrap break-words rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm text-slate-800">{submission.body}</div>
      <form noValidate onSubmit={save} onChange={clearResult} className="space-y-3">
        <fieldset className="space-y-4" disabled={!canGrade || pending}>
          <legend className="text-sm font-medium text-slate-800">{g.rubric}</legend>
          {submission.rubric.map((criterion) => (
            <div key={criterion.id} className="space-y-2 rounded-lg border border-slate-200 p-3" data-grade-criterion={criterion.title}>
              {criterion.levels.length ? (
                // A criteria × levels row: native radio buttons give the radio-group keyboard behaviour (arrows move the choice).
                <fieldset role="radiogroup" aria-labelledby={`level-legend-${criterion.id}`}>
                  <legend id={`level-legend-${criterion.id}`} className="text-sm font-medium text-slate-800">
                    {g.levelGroup(criterion.title, criterion.maxPoints)}
                  </legend>
                  <div className="mt-2 grid gap-2 sm:grid-cols-[repeat(auto-fit,minmax(9rem,1fr))]">
                    {criterion.levels.map((level) => (
                      <label
                        key={level.id}
                        className="flex cursor-pointer gap-2 rounded-md border border-slate-200 p-2 text-sm has-[:checked]:border-brand-600 has-[:checked]:bg-brand-50 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-brand-600"
                      >
                        <input
                          type="radio"
                          name={`level-${criterion.id}`}
                          value={level.id}
                          checked={levels[criterion.id] === level.id}
                          onChange={() => setLevels((current) => ({ ...current, [criterion.id]: level.id }))}
                          className="mt-1"
                        />
                        <span className="min-w-0">
                          <span className="block font-medium text-slate-900">{g.levelOption(level.title, level.points)}</span>
                          {level.description ? <span className="block text-xs whitespace-pre-wrap break-words text-slate-600">{level.description}</span> : null}
                        </span>
                      </label>
                    ))}
                  </div>
                </fieldset>
              ) : (
                <div className="flex flex-wrap items-center gap-3">
                  <label htmlFor={`score-${criterion.id}`} className="min-w-0 flex-1 text-sm text-slate-800">
                    {g.pointsLabel(criterion.title, criterion.maxPoints)}
                  </label>
                  <input
                    id={`score-${criterion.id}`}
                    inputMode="numeric"
                    value={points[criterion.id] ?? ''}
                    onChange={(event) => setPoints((current) => ({ ...current, [criterion.id]: event.target.value }))}
                    className="w-24 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-sm"
                  />
                </div>
              )}
              <div>
                <label htmlFor={`comment-${criterion.id}`} className="block text-xs font-medium text-slate-700">
                  {g.comment(criterion.title)}
                </label>
                <textarea
                  id={`comment-${criterion.id}`}
                  rows={2}
                  maxLength={COMMENT_LIMIT}
                  value={comments[criterion.id] ?? ''}
                  onChange={(event) => setComments((current) => ({ ...current, [criterion.id]: event.target.value }))}
                  className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-sm"
                />
              </div>
            </div>
          ))}
          <p role="status" aria-live="polite" className="text-sm font-medium text-slate-900" data-live-total>
            {g.liveTotal(liveTotal, submission.rubric.reduce((total, criterion) => total + criterion.maxPoints, 0))}
          </p>
        </fieldset>
        <div>
          <label htmlFor="grading-feedback" className="block text-sm font-medium text-slate-800">
            {g.feedback}
          </label>
          <textarea
            id="grading-feedback"
            rows={4}
            maxLength={FEEDBACK_LIMIT}
            value={feedback}
            disabled={!canGrade || pending}
            onChange={(event) => setFeedback(event.target.value)}
            className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-sm"
          />
        </div>
        {error ? (
          <p role="alert" className="text-sm text-red-700">
            {error}
          </p>
        ) : null}
        {canGrade ? (
          <div className="flex flex-wrap items-center gap-3" data-testid="grading-actions">
            <Button type="submit" disabled={pending}>
              {pending ? g.saving : g.save}
            </Button>
            {result ? <Alert tone={result.tone}>{result.message}</Alert> : null}
          </div>
        ) : (
          <p className="text-sm text-slate-600">{g.readOnly}</p>
        )}
      </form>
    </section>
  );
}
