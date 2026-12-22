'use client';

import Link from 'next/link';
import { useEffect, useId, useState, type FormEvent } from 'react';
import { lessonHref } from '@/components/content/SectionActivities';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { useSession } from '@/components/session/SessionProvider';
import { useCsrfAction } from '@/components/session/useCsrfAction';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { isApiError } from '@/lib/api/client';
import { api } from '@/lib/api/endpoints';
import type { ExamFacts, ExamFactsInput } from '@/lib/api/types';

const FIELDS = [
  { key: 'questionCount', label: 'questions', min: 1, max: 500 },
  { key: 'timeLimitMinutes', label: 'minutes', min: 1, max: 600 },
  { key: 'passPercent', label: 'passMark', min: 1, max: 100 },
  { key: 'answersPerQuestion', label: 'answers', min: 2, max: 10 },
] as const;
type Values = Record<(typeof FIELDS)[number]['key'], string>;
const EMPTY: Values = { questionCount: '', timeLimitMinutes: '', passPercent: '', answersPerQuestion: '4' };

/**
 * AP-PROG-02 the exam facts of a certification course, for its content editors: they come from the approved mock exam,
 * or are set here when the course has none. The API checks the rule and the values.
 */
export function ExamFactsCard({ courseId }: { courseId: string }) {
  const { t } = useLocale();
  const h = t.courseHome;
  const id = useId();
  const { handleUnauthorized } = useSession();
  const { run, pending, result } = useCsrfAction();
  const [facts, setFacts] = useState<ExamFacts['examFacts'] | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const [values, setValues] = useState<Values>(EMPTY);
  const [invalid, setInvalid] = useState(false);

  useEffect(() => {
    let active = true;
    api.examFacts(courseId).then(
      ({ examFacts }) => {
        if (!active) return;
        setFacts(examFacts);
        if (examFacts) setValues(Object.fromEntries(FIELDS.map(({ key }) => [key, String(examFacts[key])])) as Values);
      },
      (error: unknown) => {
        if (isApiError(error, 401)) handleUnauthorized();
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [courseId, handleUnauthorized]);

  const valid = ({ key, min, max }: (typeof FIELDS)[number]) => /^\d{1,3}$/.test(values[key].trim()) && Number(values[key]) >= min && Number(values[key]) <= max;
  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!FIELDS.every(valid)) return setInvalid(true);
    setInvalid(false);
    const saved = await run((csrf) => api.setExamFacts(courseId, Object.fromEntries(FIELDS.map(({ key }) => [key, Number(values[key])])) as ExamFactsInput, csrf), () => h.factsSaved);
    if (saved) setFacts(saved.examFacts);
  };

  if (failed) return <Alert tone="error">{h.factsLoadError}</Alert>;
  if (facts === undefined) return null;
  const mock = facts?.mockExam ?? null;
  return (
    <Card as="section" aria-labelledby={`${id}-heading`} className="space-y-3" data-testid="exam-facts-editor">
      <div>
        <h2 id={`${id}-heading`} className="text-lg font-semibold text-brand-600">
          {h.factsHeading}
        </h2>
        <p className="mt-1 text-sm text-slate-600">
          {h.factsIntro} {mock ? h.factsFromMock(mock.title) : h.factsNone}
        </p>
      </div>
      {facts && mock ? (
        <>
          <dl className="flex flex-wrap gap-x-8 gap-y-2 text-sm">
            {FIELDS.map(({ key, label }) => (
              <div key={key}>
                <dt className="text-slate-500">{h[label]}</dt>
                <dd className="font-semibold text-slate-900">{key === 'passPercent' ? h.percent(facts[key]) : facts[key]}</dd>
              </div>
            ))}
          </dl>
          <Link href={lessonHref(courseId, mock.activityId)} className="inline-block text-sm font-semibold text-brand-700 hover:underline">
            {h.factsOpenDocument}
            <span className="sr-only">: {mock.title}</span>
          </Link>
        </>
      ) : (
        <form noValidate onSubmit={save} className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {FIELDS.map((field) => (
              <label key={field.key} className="text-sm font-medium text-slate-800">
                {h[field.label]}
                {field.key === 'passPercent' ? ' (%)' : ''}
                <input
                  type="number"
                  inputMode="numeric"
                  min={field.min}
                  max={field.max}
                  step={1}
                  value={values[field.key]}
                  aria-invalid={invalid && !valid(field) ? true : undefined}
                  aria-describedby={invalid && !valid(field) ? `${id}-error` : undefined}
                  onChange={(event) => setValues((current) => ({ ...current, [field.key]: event.target.value }))}
                  className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-sm"
                />
              </label>
            ))}
          </div>
          {invalid ? (
            <p id={`${id}-error`} role="alert" className="text-sm text-red-700">
              {h.factsInvalid}
            </p>
          ) : null}
          <Button type="submit" size="sm" disabled={pending}>
            {t.common.save}
          </Button>
        </form>
      )}
      {result ? <Alert tone={result.tone}>{result.message}</Alert> : null}
    </Card>
  );
}
