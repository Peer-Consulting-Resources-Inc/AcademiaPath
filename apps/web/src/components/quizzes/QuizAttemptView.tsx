'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { RequireAuth } from '@/components/session/RequireAuth';
import { useSession } from '@/components/session/SessionProvider';
import { useCsrfAction } from '@/components/session/useCsrfAction';
import { Alert } from '@/components/ui/Alert';
import { Button, buttonClasses } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { isApiError } from '@/lib/api/client';
import { api } from '@/lib/api/endpoints';
import type { StudentQuizAttempt } from '@/lib/api/types';
import { formatDateTimeOrDash } from '@/lib/i18n/messages';
import { optionLabel } from './quizDisplay';

type ViewState = { status: 'loading' } | { status: 'not-found' } | { status: 'error' } | { status: 'ready'; attempt: StudentQuizAttempt };
type Selections = Record<string, string[]>;
/** Where keyboard focus goes after a state change (AP-QA-02, TC-24); the first one present on the page is used. */
type FocusTarget = 'heading' | 'confirm' | 'submit' | 'result';

export function QuizAttemptView({ courseId, attemptId }: { courseId: string; attemptId: string }) {
  return <RequireAuth>{() => <AttemptContent courseId={courseId} attemptId={attemptId} />}</RequireAuth>;
}

function selectionsOf(attempt: StudentQuizAttempt): Selections {
  return Object.fromEntries(attempt.questions.map((question) => [question.questionId, question.selectedOptionIds]));
}

/**
 * Display-only countdown. The server enforces the deadline regardless of the browser clock; the display
 * uses the server's time (sent with the attempt) so a wrong or changed browser clock cannot skew it.
 */
function TimeRemaining({ deadlineAt, serverTime }: { deadlineAt: string; serverTime: string }) {
  const { t, locale } = useLocale();
  const a = t.quiz.attempt;
  const [offset] = useState(() => Date.parse(serverTime) - Date.now());
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.floor((Date.parse(deadlineAt) - (now + offset)) / 1000));
  const display = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  return (
    <p className="text-sm text-slate-700">
      {a.submitBefore(formatDateTimeOrDash(deadlineAt, locale))} {a.remaining} <span role="timer">{display}</span>. {a.serverCloses}
    </p>
  );
}

function AttemptContent({ courseId, attemptId }: { courseId: string; attemptId: string }) {
  const { handleUnauthorized } = useSession();
  const { t, locale } = useLocale();
  const a = t.quiz.attempt;
  const [state, setState] = useState<ViewState>({ status: 'loading' });
  const [selections, setSelections] = useState<Selections>({});
  const [confirming, setConfirming] = useState(false);
  const { run, pending, result, clearResult } = useCsrfAction();

  // AP-QA-02 (TC-24): focus follows each state change so keyboard and screen-reader users never land on the page body:
  // the attempt heading on arrival, the confirmation's first button, Submit again after "Keep working" (or a failed
  // submission), and the result heading once the attempt is recorded. Native controls keep their own keyboard behaviour.
  const headingRef = useRef<HTMLHeadingElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const submitRef = useRef<HTMLButtonElement>(null);
  const resultRef = useRef<HTMLHeadingElement>(null);
  const focusRequest = useRef<FocusTarget[] | null>(['heading']);
  const [focusTick, setFocusTick] = useState(0);
  const requestFocus = useCallback((...targets: FocusTarget[]) => {
    focusRequest.current = targets;
    setFocusTick((n) => n + 1);
  }, []);
  useEffect(() => {
    const targets = focusRequest.current;
    if (!targets || state.status !== 'ready') return;
    const elements = { heading: headingRef, confirm: confirmRef, submit: submitRef, result: resultRef };
    const element = targets.map((target) => elements[target].current).find((candidate) => candidate !== null);
    if (element) {
      element.focus();
      focusRequest.current = null;
    }
  }, [state, confirming, pending, focusTick]);

  const show = useCallback((attempt: StudentQuizAttempt) => {
    setState({ status: 'ready', attempt });
    setSelections(selectionsOf(attempt));
  }, []);

  const load = useCallback(async (): Promise<StudentQuizAttempt | null> => {
    try {
      const attempt = await api.getQuizAttempt(courseId, attemptId);
      show(attempt);
      return attempt;
    } catch (error) {
      if (isApiError(error, 401)) handleUnauthorized();
      else if (isApiError(error, 404) || isApiError(error, 400) || isApiError(error, 403)) setState({ status: 'not-found' });
      else setState({ status: 'error' });
      return null;
    }
  }, [courseId, attemptId, handleUnauthorized, show]);

  useEffect(() => {
    void load();
  }, [load]);

  if (state.status === 'loading') {
    return (
      <p role="status" className="text-sm text-slate-600">
        {a.loading}
      </p>
    );
  }
  if (state.status === 'not-found') {
    const back = (
      <Link href={`/courses/${courseId}`} className={buttonClasses({ variant: 'secondary', size: 'sm' })}>
        {a.backToCourse}
      </Link>
    );
    return <EmptyState titleAs="h1" title={a.notAvailableTitle} description={a.notAvailableDescription} action={back} />;
  }
  if (state.status === 'error') {
    return (
      <Alert tone="error">
        {a.loadError}{' '}
        <button type="button" className="font-medium underline" onClick={() => void load()}>
          {t.common.retry}
        </button>
      </Alert>
    );
  }

  const { attempt } = state;
  const quizHref = `/courses/${courseId}/activities/${attempt.activityId}`;
  const answers = attempt.questions.map((question) => ({
    questionId: question.questionId,
    selectedOptionIds: selections[question.questionId] ?? [],
  }));

  const choose = (questionId: string, optionId: string, multiple: boolean, checked: boolean) =>
    setSelections((current) => {
      const previous = current[questionId] ?? [];
      const next = multiple
        ? checked
          ? [...previous.filter((id) => id !== optionId), optionId]
          : previous.filter((id) => id !== optionId)
        : [optionId];
      return { ...current, [questionId]: next };
    });

  const save = async () => {
    const saved = await run(
      (csrf) => api.saveQuizAnswers(courseId, attempt.id, { answers }, csrf),
      () => a.saved,
    );
    if (saved) show(saved);
    else void load(); // e.g. the time limit passed: the server has closed the attempt.
  };

  const submit = async () => {
    setConfirming(false);
    const submitted = await run((csrf) => api.submitQuizAttempt(courseId, attempt.id, { answers }, csrf));
    if (submitted) {
      show(submitted);
      requestFocus('result');
      return;
    }
    // Refused (the error is announced): back to Submit, or to the result if the server has closed the attempt.
    const latest = await load();
    requestFocus(latest?.status === 'submitted' ? 'result' : 'submit');
  };

  const keepWorking = () => {
    setConfirming(false);
    requestFocus('submit');
  };

  const header = (
    <div>
      <Link href={quizHref} className={buttonClasses({ variant: 'secondary', size: 'sm' })}>
        {a.backToQuiz}
      </Link>
      <h1 ref={headingRef} tabIndex={-1} className="mt-4 text-[1.75rem] leading-tight font-semibold text-brand-600 sm:text-[2.1rem]">
        {a.title(attempt.attemptNumber, attempt.attemptLimit)}
      </h1>
    </div>
  );

  if (attempt.status === 'submitted') {
    return (
      <div className="space-y-6">
        {header}
        <Card as="section" aria-labelledby="recorded-heading" className="space-y-3">
          <h2 id="recorded-heading" ref={resultRef} tabIndex={-1} className="text-lg font-semibold text-emerald-800">
            {a.recordedHeading}
          </h2>
          <p className="text-sm text-slate-700">{a.recordedAt(formatDateTimeOrDash(attempt.submittedAt, locale))}</p>
          {attempt.closedByTimeLimit ? (
            <Alert tone="info">
              {a.closedByLimit}
            </Alert>
          ) : null}
          {attempt.resultsReleased ? (
            <p className="text-sm text-slate-700">
              {a.released}{' '}
              <Link href={`/courses/${courseId}/grades`} className="font-medium text-brand-700 hover:underline">
                {a.seeGrades}
              </Link>
            </p>
          ) : (
            <p className="text-sm text-slate-700">
              {a.graded}
            </p>
          )}
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {header}
      {attempt.deadlineAt ? <TimeRemaining key={attempt.serverTime} deadlineAt={attempt.deadlineAt} serverTime={attempt.serverTime} /> : null}
      <form
        noValidate
        onChange={clearResult} // "Answers saved." no longer holds once an answer changes.
        onSubmit={(event) => {
          event.preventDefault();
          setConfirming(true);
          requestFocus('confirm');
        }}
        className="space-y-4"
      >
        {attempt.questions.map((question, index) => {
          const multiple = question.type === 'multiple_choice';
          const selected = new Set(selections[question.questionId] ?? []);
          return (
            <Card key={question.questionId}>
              <fieldset className="space-y-2">
                <legend className="font-medium break-words text-slate-900">
                  {index + 1}. {question.prompt}
                </legend>
                <p className="text-xs text-slate-500">
                  {t.quiz.points(question.points)}
                  {multiple ? ` · ${a.selectAll}` : ''}
                </p>
                {question.options.map((option) => {
                  const inputId = `q-${question.questionId}-${option.id}`;
                  return (
                    <div key={option.id} className="flex items-center gap-2">
                      <input
                        id={inputId}
                        type={multiple ? 'checkbox' : 'radio'}
                        name={`q-${question.questionId}`}
                        checked={selected.has(option.id)}
                        onChange={(event) => choose(question.questionId, option.id, multiple, event.target.checked)}
                        disabled={pending}
                      />
                      <label htmlFor={inputId} className="text-sm text-slate-800">
                        {optionLabel(t, question.type, option)}
                      </label>
                    </div>
                  );
                })}
              </fieldset>
            </Card>
          );
        })}
        {confirming ? (
          <Alert tone="info" className="space-y-3">
            <p id="attempt-confirm-text">{a.confirm}</p>
            <div className="flex flex-wrap gap-3">
              <Button ref={confirmRef} aria-describedby="attempt-confirm-text" onClick={() => void submit()} disabled={pending}>
                {a.confirmSubmit}
              </Button>
              <Button variant="secondary" onClick={keepWorking} disabled={pending}>
                {a.keepWorking}
              </Button>
            </div>
          </Alert>
        ) : (
          <div className="flex flex-wrap items-center gap-3" data-testid="attempt-actions">
            <Button variant="secondary" onClick={() => void save()} disabled={pending}>
              {pending ? a.saving : a.save}
            </Button>
            <Button ref={submitRef} type="submit" disabled={pending}>
              {a.submit}
            </Button>
            {result ? <Alert tone={result.tone}>{result.message}</Alert> : null}
          </div>
        )}
      </form>
    </div>
  );
}
