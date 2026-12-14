'use client';

import { useId, useState } from 'react';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { describeApiError } from '@/components/session/useCsrfAction';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import type { StudyPackAnswerResult, StudyPackStudentQuestion } from '@/lib/api/types';
import { sourceLabel } from './shared';

const LETTERS = ['A', 'B', 'C', 'D'];

/**
 * AP-STUDY-02 quick check: one question from the section. The answer key is never sent to the browser: the server
 * checks the chosen option and returns correctness and an explanation for every option. Nothing is graded or stored.
 */
export function QuickCheck({
  question,
  language,
  check,
}: {
  question: StudyPackStudentQuestion;
  language: 'en' | 'es';
  check: (choice: number) => Promise<StudyPackAnswerResult>;
}) {
  const { t, locale } = useLocale();
  const r = t.studyPacks.reader;
  const id = useId();
  const [choice, setChoice] = useState<number | null>(null);
  const [result, setResult] = useState<StudyPackAnswerResult | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [missing, setMissing] = useState(false);

  const submit = async () => {
    if (choice === null) return setMissing(true);
    setPending(true);
    setError(null);
    try {
      setResult(await check(choice));
    } catch (failure) {
      setError(failure);
    } finally {
      setPending(false);
    }
  };

  return (
    <section aria-labelledby={`${id}-heading`} className="rounded-2xl border border-brand-100 bg-brand-50/40 p-4 sm:p-5" data-testid="quick-check">
      <h3 id={`${id}-heading`} className="eyebrow text-brand-700">
        {r.quickCheck}
      </h3>
      <fieldset className="mt-2 space-y-2" disabled={pending || result !== null}>
        <legend className="text-sm text-slate-600">
          {t.studyPacks.questionFrames[question.kind]}
          <span lang={language} className="mt-1 block text-base font-semibold break-words text-slate-900">
            {question.prompt}
          </span>
        </legend>
        {question.options.map((option, index) => (
          <label
            key={index}
            className="flex cursor-pointer items-start gap-3 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800 has-[:checked]:border-brand-600 has-[:checked]:ring-1 has-[:checked]:ring-brand-600"
          >
            <input
              type="radio"
              name={`${id}-choice`}
              value={index}
              checked={choice === index}
              onChange={() => {
                setChoice(index);
                setMissing(false);
              }}
              className="mt-1"
            />
            <span>
              <span className="font-semibold">{LETTERS[index]}. </span>
              <span lang={language} className="break-words">
                {option}
              </span>
            </span>
          </label>
        ))}
      </fieldset>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {result ? (
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              setResult(null);
              setChoice(null);
            }}
          >
            {r.tryAgain}
          </Button>
        ) : (
          <Button size="sm" onClick={() => void submit()} disabled={pending}>
            {r.checkAnswer}
          </Button>
        )}
        {missing ? <p className="text-sm text-red-700">{r.chooseAnswer}</p> : null}
      </div>
      {error ? (
        <Alert tone="error" className="mt-3">
          {describeApiError(error, locale)}
        </Alert>
      ) : null}
      <div aria-live="polite">
        {result ? (
          <div className="mt-3 space-y-2">
            <p className={result.correct ? 'font-semibold text-emerald-800' : 'font-semibold text-amber-800'}>{result.correct ? r.correct : r.incorrect}</p>
            <ol className="space-y-2">
              {result.explanations.map((explanation, index) => (
                <li key={index} className="rounded-xl bg-white p-3 text-sm ring-1 ring-slate-200">
                  <p className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold">
                      {LETTERS[index]}. <span lang={language}>{question.options[index]}</span>
                    </span>
                    {index === result.correctIndex ? <Badge tone="success">{r.correctAnswer}</Badge> : null}
                    {index === choice ? <Badge tone={index === result.correctIndex ? 'success' : 'warning'}>{r.yourAnswer}</Badge> : null}
                  </p>
                  <p lang={language} className="mt-1 break-words text-slate-700">
                    {explanation.quote}
                  </p>
                  <p className="mt-1 text-xs text-slate-500">{t.studyPacks.source(sourceLabel(t, explanation.source.label))}</p>
                </li>
              ))}
            </ol>
          </div>
        ) : null}
      </div>
    </section>
  );
}
