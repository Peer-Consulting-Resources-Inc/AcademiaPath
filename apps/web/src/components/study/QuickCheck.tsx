'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { describeApiError } from '@/components/session/useCsrfAction';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import type { StudyPackAnswerResult, StudyPackStudentQuestion } from '@/lib/api/types';
import { AnsweredOptions, OPTION_LETTERS } from './shared';

/**
 * AP-STUDY-02 quick check: one question from the section, answered with one tap (AP-REBUILD-01 C1). The answer key is
 * never sent to the browser: the server checks the chosen option and returns correctness and an explanation for every
 * option. Nothing is graded or stored.
 */
export function QuickCheck({
  question,
  language,
  check,
  onAnswered,
}: {
  question: StudyPackStudentQuestion;
  language: 'en' | 'es';
  check: (choice: number) => Promise<StudyPackAnswerResult>;
  /** AP-STUDY-04: called once an answer is checked (the reader marks the section as read). */
  onAnswered?: () => void;
}) {
  const { t, locale } = useLocale();
  const r = t.studyPacks.reader;
  const id = useId();
  const [answered, setAnswered] = useState<{ choice: number; result: StudyPackAnswerResult } | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const verdict = useRef<HTMLParagraphElement>(null);
  const first = useRef<HTMLButtonElement>(null);
  const retried = useRef(false);

  // The options are replaced by the answer (and the other way round): keyboard and screen reader users stay in place.
  useEffect(() => {
    if (answered) verdict.current?.focus();
    else if (retried.current) first.current?.focus();
  }, [answered]);

  const choose = async (choice: number) => {
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      setAnswered({ choice, result: await check(choice) });
      onAnswered?.();
    } catch (failure) {
      setError(failure);
    } finally {
      setPending(false);
    }
  };

  return (
    <section aria-labelledby={`${id}-heading`} className="rounded-2xl border border-brand-200 bg-brand-50/60 p-5 sm:p-7" data-testid="quick-check">
      <h2 id={`${id}-heading`} className="eyebrow !text-brand-700">
        {r.quickCheck}
      </h2>
      <p id={`${id}-question`} className="mt-2">
        {t.studyPacks.questionFrames[question.kind] ? <span className="block text-sm text-slate-600">{t.studyPacks.questionFrames[question.kind]}</span> : null}
        <span lang={language} className="mt-1 block text-lg leading-snug font-semibold break-words text-slate-900">
          {question.prompt}
        </span>
        {question.team ? <span className="mt-1 block text-xs text-slate-500">{t.studyPacks.team.badge}</span> : null}
      </p>
      {answered ? (
        <div className="mt-4 space-y-4">
          <p ref={verdict} tabIndex={-1} className={`text-lg font-semibold focus:outline-none ${answered.result.correct ? 'text-emerald-700' : 'text-amber-800'}`}>
            {answered.result.correct ? r.correct : r.incorrect}
          </p>
          <AnsweredOptions question={question} result={answered.result} choice={answered.choice} language={language} />
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              retried.current = true;
              setAnswered(null);
            }}
          >
            {r.tryAgain}
          </Button>
        </div>
      ) : (
        <>
          <p className="mt-1 text-sm text-slate-600">{r.tapToAnswer}</p>
          <ol className="mt-4 space-y-2.5" aria-labelledby={`${id}-question`}>
            {question.options.map((option, index) => (
              <li key={index}>
                <button
                  ref={index === 0 ? first : undefined}
                  type="button"
                  onClick={() => void choose(index)}
                  aria-disabled={pending}
                  className="flex w-full items-center gap-3 rounded-xl border border-slate-300 bg-white p-3.5 text-left text-slate-900 transition-colors hover:border-brand-700 hover:bg-brand-50 aria-disabled:opacity-60 sm:p-4"
                >
                  <span aria-hidden="true" className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-slate-300 text-sm font-semibold text-slate-600">
                    {OPTION_LETTERS[index]}
                  </span>
                  <span lang={language} className="min-w-0 break-words">
                    {option}
                  </span>
                </button>
              </li>
            ))}
          </ol>
        </>
      )}
      {error ? (
        <Alert tone="error" className="mt-3">
          {describeApiError(error, locale)}
        </Alert>
      ) : null}
    </section>
  );
}
