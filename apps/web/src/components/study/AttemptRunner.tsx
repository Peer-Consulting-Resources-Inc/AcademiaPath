'use client';

import Link from 'next/link';
import { useCallback, useEffect, useId, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { describeApiError } from '@/components/session/useCsrfAction';
import { useSession } from '@/components/session/SessionProvider';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { isApiError } from '@/lib/api/client';
import { api } from '@/lib/api/endpoints';
import type { StudyPackAttempt } from '@/lib/api/types';
import { cn } from '@/lib/cn';
import { useStudyHref } from './chrome';
import { AnsweredOptions, OPTION_LETTERS } from './shared';

type Answer = StudyPackAttempt['answers'][number];
const ANNOUNCE_AT = new Set([30, 10, 5, 1]);

const clock = (ms: number) => {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
};

/**
 * AP-STUDY-03: one question at a time. With feedback (practice and the mock exam's practice mode) the server checks each
 * answer as it is given and returns the explanations, shown on the options themselves; the answer is then final. In exam mode nothing is revealed until
 * the end: answers can be changed and flagged, a palette jumps between questions, and the timer follows the server's clock
 * (the page finishes the exam itself at zero; the server also finishes it on the next request after a short grace).
 */
export function AttemptRunner({
  courseId,
  activityId,
  attempt,
  setAttempt,
  language,
  palette,
}: {
  courseId: string;
  activityId: string;
  attempt: StudyPackAttempt;
  setAttempt: Dispatch<SetStateAction<StudyPackAttempt | null>>;
  language: 'en' | 'es';
  palette: boolean;
}) {
  const studyHref = useStudyHref();
  const { t, locale } = useLocale();
  const p = t.studyPacks.practice;
  const e = t.studyPacks.exam;
  const id = useId();
  const { handleUnauthorized, getCsrfToken } = useSession();
  const feedbackMode = attempt.mode === 'practice';
  const total = attempt.questions.length;
  const [index, setIndex] = useState(() => {
    const first = attempt.answers.findIndex((answer) => answer.choice === null);
    return first === -1 ? 0 : first;
  });
  const [selection, setSelection] = useState<number | null>(null);
  const [missing, setMissing] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [confirming, setConfirming] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const confirmButton = useRef<HTMLButtonElement>(null);
  const moved = useRef(false);
  const verdict = useRef<HTMLParagraphElement>(null);

  const question = attempt.questions[index]!;
  const answer: Answer = attempt.answers.find((entry) => entry.questionId === question.id) ?? { questionId: question.id, choice: null, flagged: false, feedback: null };
  const unanswered = attempt.answers.filter((entry) => entry.choice === null).length;
  const answeredCount = total - unanswered;
  const flaggedCount = attempt.answers.filter((entry) => entry.flagged).length;

  const reload = useCallback(async () => {
    try {
      setAttempt(await api.getStudyPackAttempt(courseId, activityId, attempt.id));
    } catch (failure) {
      if (isApiError(failure, 401)) handleUnauthorized();
    }
  }, [courseId, activityId, attempt.id, setAttempt, handleUnauthorized]);

  const finish = useCallback(async () => {
    setPending(true);
    setError(null);
    try {
      setAttempt(await api.finishStudyPackAttempt(courseId, activityId, attempt.id, await getCsrfToken()));
    } catch (failure) {
      if (isApiError(failure, 401)) handleUnauthorized();
      setError(failure);
    } finally {
      setPending(false);
      setConfirming(false);
    }
  }, [courseId, activityId, attempt.id, setAttempt, getCsrfToken, handleUnauthorized]);

  const save = async (questionId: string, choice: number | null, flagged: boolean) => {
    setError(null);
    // Exam mode: show the choice at once; the server's copy wins if the save fails.
    if (!feedbackMode) {
      setAttempt((current) => current && { ...current, answers: current.answers.map((entry) => (entry.questionId === questionId ? { ...entry, choice, flagged } : entry)) });
    } else {
      setPending(true);
    }
    try {
      const outcome = await api.answerStudyPackAttempt(courseId, activityId, attempt.id, questionId, { choice, flagged }, await getCsrfToken());
      setAttempt(
        (current) =>
          current && {
            ...current,
            answers: current.answers.map((entry) => (entry.questionId === questionId ? outcome : entry)),
            answered: current.answers.filter((entry) => (entry.questionId === questionId ? outcome.choice !== null : entry.choice !== null)).length,
          },
      );
    } catch (failure) {
      if (isApiError(failure, 401)) handleUnauthorized();
      if (isApiError(failure, 409)) return void reload();
      setError(failure);
      if (!feedbackMode) void reload();
    } finally {
      setPending(false);
    }
  };

  const goTo = (next: number) => {
    moved.current = true;
    setIndex(Math.min(total - 1, Math.max(0, next)));
    setSelection(null);
    setMissing(false);
    setConfirming(false);
  };
  useEffect(() => {
    if (moved.current) heading.current?.focus();
  }, [index]);
  useEffect(() => {
    if (confirming) confirmButton.current?.focus();
  }, [confirming]);

  // Exam timer, on the server's clock.
  const [offset] = useState(() => Date.parse(attempt.now) - Date.now());
  const deadline = attempt.deadlineAt ? Date.parse(attempt.deadlineAt) : null;
  const [remaining, setRemaining] = useState(() => (deadline === null ? null : deadline - (Date.now() + offset)));
  const [announcement, setAnnouncement] = useState('');
  const finishing = useRef(false);
  useEffect(() => {
    if (deadline === null) return;
    const tick = () => {
      const left = deadline - (Date.now() + offset);
      setRemaining(left);
      if (left <= 0 && !finishing.current) {
        finishing.current = true;
        void finish();
      }
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [deadline, offset, finish]);
  const minutesLeft = remaining === null ? null : Math.ceil(remaining / 60000);
  useEffect(() => {
    if (minutesLeft !== null && ANNOUNCE_AT.has(minutesLeft)) setAnnouncement(e.minutesLeft(minutesLeft));
  }, [minutesLeft, e]);

  const nextUnanswered = () => {
    for (let step = 1; step <= total; step += 1) {
      const candidate = (index + step) % total;
      if (attempt.answers[candidate]?.choice === null) return candidate;
    }
    return null;
  };
  const checked = useRef(false);
  const check = async () => {
    if (selection === null) return setMissing(true);
    checked.current = true;
    await save(question.id, selection, answer.flagged);
  };
  // The checked answer replaces the options: move to the verdict, so nobody loses their place.
  const answeredNow = answer.feedback !== null;
  useEffect(() => {
    if (!answeredNow || !checked.current) return;
    checked.current = false;
    verdict.current?.focus();
  }, [answeredNow]);
  const stateOf = (entry: Answer) => {
    if (feedbackMode && entry.feedback) return entry.feedback.correct ? e.correctState : e.wrongState;
    return entry.choice === null ? e.notAnswered : e.answered;
  };

  return (
    <div className="space-y-4" data-testid="attempt-runner" data-mode={attempt.mode}>
      {remaining !== null ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-white px-4 py-2 ring-1 ring-slate-200">
          <p role="timer" className={cn('text-sm font-semibold tabular-nums', remaining < 5 * 60000 ? 'text-red-700' : 'text-slate-800')} data-testid="exam-timer">
            {e.timeLeft(clock(remaining))}
          </p>
          <p className="sr-only" aria-live="polite">
            {announcement}
          </p>
          <Button size="sm" variant="secondary" onClick={() => setConfirming(true)} disabled={pending}>
            {e.finish}
          </Button>
        </div>
      ) : null}

      <div className={cn('gap-5', palette && 'lg:grid lg:grid-cols-[minmax(0,1fr)_15rem]')}>
        <section aria-labelledby={`${id}-q`} className="space-y-4 rounded-3xl bg-white p-4 shadow-sm ring-1 ring-slate-200 sm:p-6" data-testid="attempt-question">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id={`${id}-q`} ref={heading} tabIndex={-1} className="text-sm font-semibold text-slate-600 focus:outline-none">
              {p.questionOf(index + 1, total)}
              {palette && question.moduleTitle ? (
                <>
                  <span className="sr-only"> · </span>
                  <span className="ml-2 font-normal text-slate-500" lang={language}>
                    {question.moduleTitle}
                  </span>
                </>
              ) : null}
            </h2>
            <span className="text-xs text-slate-500" data-testid="attempt-answered">
              {p.answeredOf(answeredCount, total)}
            </span>
            {!feedbackMode ? (
              <Button size="sm" variant={answer.flagged ? 'primary' : 'ghost'} aria-pressed={answer.flagged} onClick={() => void save(question.id, answer.choice, !answer.flagged)}>
                {answer.flagged ? `⚑ ${e.flagged}` : `⚐ ${e.flag}`}
              </Button>
            ) : null}
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-slate-100" aria-hidden="true">
            <div className="h-full rounded-full bg-brand-600" style={{ width: `${total ? Math.round((answeredCount / total) * 100) : 0}%` }} />
          </div>
          {feedbackMode && answer.feedback ? (
            <div className="space-y-4" data-testid="attempt-feedback">
              <QuestionText question={question} language={language} />
              <p ref={verdict} tabIndex={-1} className={cn('text-lg font-semibold focus:outline-none', answer.feedback.correct ? 'text-emerald-700' : 'text-amber-800')}>
                {answer.feedback.correct ? t.studyPacks.reader.correct : t.studyPacks.reader.incorrect}
              </p>
              <AnsweredOptions question={question} result={answer.feedback} choice={answer.choice} language={language} />
              <Link href={studyHref(courseId, question.activityId, 'read', `?section=${encodeURIComponent(question.sectionId)}`)} className="inline-block text-sm font-medium text-brand-700 hover:underline">
                {p.seeInReader}
              </Link>
            </div>
          ) : (
            <fieldset className="space-y-2.5" disabled={pending}>
              <legend className="mb-4">
                <QuestionText question={question} language={language} />
              </legend>
              {question.options.map((option, optionIndex) => (
                <label
                  key={optionIndex}
                  className="flex cursor-pointer items-center gap-3 rounded-xl border border-slate-300 bg-white px-3.5 py-3 text-slate-900 transition-colors hover:border-brand-700 has-[:checked]:border-brand-600 has-[:checked]:bg-brand-50/60 has-[:checked]:ring-1 has-[:checked]:ring-brand-600 sm:p-4"
                >
                  {/* A letter circle: the radio itself, drawn as a circle, with its letter laid over it. */}
                  <span className="relative flex h-8 w-8 shrink-0">
                    <input
                      type="radio"
                      name={`${id}-${question.id}`}
                      value={optionIndex}
                      checked={(feedbackMode ? selection : answer.choice) === optionIndex}
                      onChange={() => {
                        if (feedbackMode) {
                          setSelection(optionIndex);
                          setMissing(false);
                        } else {
                          void save(question.id, optionIndex, answer.flagged);
                        }
                      }}
                      className="peer h-8 w-8 cursor-pointer appearance-none rounded-full border border-slate-300 bg-white checked:border-brand-600 checked:bg-brand-600 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-700 disabled:cursor-default"
                    />
                    <span aria-hidden="true" className="pointer-events-none absolute inset-0 flex items-center justify-center text-sm font-semibold text-slate-700 peer-checked:text-white">
                      {OPTION_LETTERS[optionIndex]}
                    </span>
                  </span>
                  <span lang={language} className="min-w-0 break-words">
                    {option}
                  </span>
                </label>
              ))}
            </fieldset>
          )}
          {missing ? <p className="text-sm text-red-700">{p.chooseAnswer}</p> : null}
          {error ? <Alert tone="error">{describeApiError(error, locale)}</Alert> : null}

          <div className="flex flex-wrap items-center justify-between gap-2">
            {feedbackMode ? (
              answer.feedback ? (
                (() => {
                  const next = nextUnanswered();
                  return next === null ? (
                    <Button onClick={() => void finish()} disabled={pending}>
                      {p.seeScore}
                    </Button>
                  ) : (
                    <Button onClick={() => goTo(next)}>{p.next}</Button>
                  );
                })()
              ) : (
                <Button onClick={() => void check()} disabled={pending}>
                  {p.check}
                </Button>
              )
            ) : (
              <>
                <Button variant="secondary" onClick={() => goTo(index - 1)} disabled={index === 0}>
                  ← {e.previous}
                </Button>
                {index < total - 1 ? (
                  <Button onClick={() => goTo(index + 1)}>{e.next} →</Button>
                ) : (
                  <Button onClick={() => setConfirming(true)} disabled={pending}>
                    {e.finish}
                  </Button>
                )}
              </>
            )}
          </div>
        </section>

        {palette ? (
          <nav aria-label={e.palette} className="mt-5 rounded-3xl bg-white p-4 ring-1 ring-slate-200 lg:mt-0 lg:self-start" data-testid="exam-palette">
            <h2 className="eyebrow text-slate-500">{e.palette}</h2>
            <ol className="mt-3 grid grid-cols-8 gap-1.5 sm:grid-cols-10 lg:grid-cols-5">
              {attempt.answers.map((entry, entryIndex) => {
                const states = [stateOf(entry), ...(entry.flagged ? [e.flaggedState] : []), ...(entryIndex === index ? [e.current] : [])];
                const tone =
                  feedbackMode && entry.feedback
                    ? entry.feedback.correct
                      ? 'bg-emerald-600 text-white'
                      : 'bg-red-600 text-white'
                    : entry.choice !== null
                      ? 'bg-brand-600 text-white'
                      : 'bg-white text-slate-700 ring-1 ring-slate-300';
                return (
                  <li key={entry.questionId}>
                    <button
                      type="button"
                      onClick={() => goTo(entryIndex)}
                      aria-label={e.paletteItem(entryIndex + 1, states.join(', '))}
                      aria-current={entryIndex === index ? 'step' : undefined}
                      className={cn(
                        'relative flex h-9 w-full min-w-9 items-center justify-center rounded-lg text-xs font-semibold tabular-nums',
                        tone,
                        entryIndex === index && 'outline-2 outline-offset-2 outline-slate-900',
                      )}
                    >
                      {entryIndex + 1}
                      {entry.flagged ? <span aria-hidden="true" className="absolute -top-1 -right-1 h-2.5 w-2.5 rounded-full bg-amber-500 ring-2 ring-white" /> : null}
                    </button>
                  </li>
                );
              })}
            </ol>
            <p className="mt-3 text-xs text-slate-500">{e.paletteSummary(total - unanswered, total, flaggedCount)}</p>
            {feedbackMode ? (
              <Button className="mt-3 w-full" size="sm" variant="secondary" onClick={() => setConfirming(true)} disabled={pending}>
                {e.finish}
              </Button>
            ) : null}
          </nav>
        ) : null}
      </div>

      {confirming ? (
        <div role="alertdialog" aria-labelledby={`${id}-confirm`} aria-describedby={`${id}-confirm-text`} className="space-y-3 rounded-2xl border border-amber-300 bg-amber-50 p-4" data-testid="finish-confirm">
          <p id={`${id}-confirm`} className="font-semibold text-slate-900">
            {e.confirmHeading}
          </p>
          <p id={`${id}-confirm-text`} className="text-sm text-slate-700">
            {e.confirmText(unanswered, flaggedCount)}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button ref={confirmButton} onClick={() => void finish()} disabled={pending}>
              {e.confirm}
            </Button>
            <Button variant="secondary" onClick={() => setConfirming(false)}>
              {e.keepGoing}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** What is asked: how to read the question, and the document's words. */
function QuestionText({ question, language }: { question: StudyPackAttempt['questions'][number]; language: 'en' | 'es' }) {
  const { t } = useLocale();
  return (
    <>
      {t.studyPacks.questionFrames[question.kind] ? <span className="block text-sm text-slate-600">{t.studyPacks.questionFrames[question.kind]}</span> : null}
      <span lang={language} className="mt-1 block text-lg leading-snug font-semibold break-words text-slate-900 sm:text-xl">
        {question.prompt}
      </span>
      {question.team ? <span className="mt-1 block text-xs text-slate-500">{t.studyPacks.team.badge}</span> : null}
    </>
  );
}

/** The score of a finished attempt, the pass mark for a mock exam, the score per module, and every question to review. */
export function AttemptResult({
  courseId,
  attempt,
  language,
  again,
  onAgain,
  more,
}: {
  courseId: string;
  attempt: StudyPackAttempt;
  language: 'en' | 'es';
  again: string;
  onAgain: () => void;
  /** Where else to go from here, beside "again". */
  more?: ReactNode;
}) {
  const studyHref = useStudyHref();
  const { t } = useLocale();
  const p = t.studyPacks.practice;
  const e = t.studyPacks.exam;
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  const result = attempt.result;
  if (!result) return null;
  const mock = attempt.kind === 'mock';
  return (
    <section aria-labelledby={`${id}-heading`} className="space-y-5" data-testid="attempt-result">
      <div className="space-y-3 rounded-3xl bg-white p-5 shadow-sm ring-1 ring-slate-200 sm:p-6">
        <h2 id={`${id}-heading`} ref={heading} tabIndex={-1} className="text-xl font-bold text-brand-700 focus:outline-none">
          {mock ? e.resultHeading : p.scoreHeading}
        </h2>
        {attempt.timedOut ? <Alert tone="info">{e.timeUp}</Alert> : null}
        <p className="text-4xl font-bold text-slate-900 tabular-nums" data-testid="attempt-percent">
          {t.studyPacks.percent(result.percent)}
        </p>
        <p className="text-slate-700">{p.score(result.correctCount, result.total, result.percent)}</p>
        {mock && attempt.passPercent !== null ? (
          <Badge tone={result.passed ? 'success' : 'warning'}>{result.passed ? e.passed(attempt.passPercent) : e.notPassed(attempt.passPercent)}</Badge>
        ) : null}
        <p className="text-xs text-slate-500">{t.studyPacks.ungraded}</p>
        {mock ? (
          <div>
            <h3 className="eyebrow mt-2 text-slate-500">{e.byModule}</h3>
            <ul className="mt-2 space-y-1.5">
              {result.modules.map((module) => (
                <li key={`${module.activityId}:${module.moduleId}`} className="flex items-center gap-3 text-sm">
                  <span lang={module.title ? language : undefined} className="min-w-0 flex-1 break-words text-slate-800">
                    {module.title || t.studyPacks.examBankModule}
                  </span>
                  <span className="h-1.5 w-24 overflow-hidden rounded-full bg-slate-100" aria-hidden="true">
                    <span className="block h-full rounded-full bg-brand-600" style={{ width: `${module.total ? Math.round((module.correct / module.total) * 100) : 0}%` }} />
                  </span>
                  <span className="w-14 text-right tabular-nums text-slate-700">{e.moduleScore(module.correct, module.total)}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        <div className="flex flex-wrap gap-2 pt-2">
          <Button onClick={onAgain}>{again}</Button>
          {more}
        </div>
      </div>
      <details className="rounded-3xl bg-white p-5 ring-1 ring-slate-200" data-testid="attempt-review">
        <summary className="cursor-pointer font-semibold text-slate-900">{p.review}</summary>
        <ol className="mt-4 space-y-5">
          {attempt.questions.map((question, index) => {
            const answer = attempt.answers.find((entry) => entry.questionId === question.id);
            return (
              <li key={question.id} className="space-y-2 border-t border-slate-100 pt-4 first:border-0 first:pt-0">
                <p className="flex flex-wrap items-center gap-2 text-sm text-slate-600">
                  <span className="font-semibold">{p.questionOf(index + 1, attempt.questions.length)}</span>
                  {answer?.choice === null || !answer ? (
                    <Badge tone="neutral">{p.unanswered}</Badge>
                  ) : answer.feedback?.correct ? (
                    <Badge tone="success">{t.studyPacks.reader.correct}</Badge>
                  ) : (
                    <Badge tone="warning">{t.studyPacks.reader.incorrect}</Badge>
                  )}
                </p>
                <p lang={language} className="font-semibold break-words text-slate-900">
                  {question.prompt}
                </p>
                {answer?.feedback ? <AnsweredOptions question={question} result={answer.feedback} choice={answer.choice} language={language} /> : null}
                <Link href={studyHref(courseId, question.activityId, 'read', `?section=${encodeURIComponent(question.sectionId)}`)} className="inline-block text-sm font-medium text-brand-700 hover:underline">
                  {p.seeInReader}
                </Link>
              </li>
            );
          })}
        </ol>
      </details>
    </section>
  );
}
