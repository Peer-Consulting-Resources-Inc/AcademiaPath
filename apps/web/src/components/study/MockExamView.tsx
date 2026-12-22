'use client';

import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { describeApiError } from '@/components/session/useCsrfAction';
import { useSession } from '@/components/session/SessionProvider';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { isApiError } from '@/lib/api/client';
import { api } from '@/lib/api/endpoints';
import type { StudyPackAttempt, StudyPackAttemptSummary } from '@/lib/api/types';
import { AttemptResult, AttemptRunner } from './AttemptRunner';
import { StudyFrame, type StudyBase } from './chrome';

type Mode = 'exam' | 'practice';

/**
 * AP-STUDY-03 mock exam: questions drawn from every module (the course team sets how many), one at a time with a
 * question palette. Exam mode is timed with the pass mark and shows answers at the end; practice mode is untimed and
 * checks each answer straight away. Ungraded.
 */
export function MockExamView({ courseId, activityId, embedded = false }: { courseId: string; activityId: string; embedded?: boolean }) {
  return (
    <StudyFrame courseId={courseId} activityId={activityId} current="exam" embedded={embedded}>
      {(base, refresh) => <MockExam embedded={embedded} base={base} courseId={courseId} activityId={activityId} onFinished={refresh} />}
    </StudyFrame>
  );
}

function MockExam({ embedded, base, courseId, activityId, onFinished }: { embedded: boolean; base: StudyBase; courseId: string; activityId: string; onFinished: () => Promise<void> }) {
  const { t, locale } = useLocale();
  const e = t.studyPacks.exam;
  const id = useId();
  const { handleUnauthorized, getCsrfToken } = useSession();
  const { mockExam, language } = base.outline;
  // AP-STUDY-07B: the mock-exam bank's questions come under the pseudo-module "exam".
  const moduleTitles = useMemo(() => new Map([...base.outline.modules.map((module) => [module.id, module.title] as const), ['exam', t.studyPacks.examBankModule] as const]), [base.outline.modules, t]);
  const [mode, setMode] = useState<Mode>('exam');
  const [attempts, setAttempts] = useState<StudyPackAttemptSummary[] | null>(null);
  const [attempt, setAttempt] = useState<StudyPackAttempt | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const loadAttempts = useCallback(async () => {
    try {
      setAttempts((await api.listStudyPackAttempts(courseId, activityId, 'mock')).items);
    } catch (failure) {
      if (isApiError(failure, 401)) handleUnauthorized();
      setAttempts([]);
    }
  }, [courseId, activityId, handleUnauthorized]);
  useEffect(() => {
    void loadAttempts();
  }, [loadAttempts]);

  const start = async (chosen: Mode, restart = false) => {
    setPending(true);
    setError(null);
    try {
      setAttempt(await api.startStudyPackAttempt(courseId, activityId, { kind: 'mock', mode: chosen, ...(restart ? { restart: true } : {}) }, await getCsrfToken()));
    } catch (failure) {
      if (isApiError(failure, 401)) handleUnauthorized();
      setError(failure);
    } finally {
      setPending(false);
    }
  };

  const finished = attempt?.status === 'finished';
  useEffect(() => {
    if (!finished) return;
    void onFinished();
    void loadAttempts();
  }, [finished, onFinished, loadAttempts]);

  const Title = embedded ? 'h2' : 'h1';
  const header = (
    <div className="space-y-2">
      <Title id={`${id}-heading`} className={`leading-tight font-bold text-brand-700 ${embedded ? 'text-xl' : 'text-[1.75rem] sm:text-[2.1rem]'}`}>
        {e.heading}
      </Title>
      <p className="text-sm text-slate-700">{e.intro(mockExam.questionCount, mockExam.timeLimitMinutes, mockExam.passPercent)}</p>
      <p className="text-xs text-slate-500">{t.studyPacks.ungraded}</p>
    </div>
  );

  if (attempt) {
    return (
      <section aria-labelledby={`${id}-heading`} className="mx-auto max-w-[1040px] space-y-4" data-testid="mock-exam">
        {header}
        {attempt.status === 'finished' ? (
          <AttemptResult courseId={courseId} activityId={activityId}
            attempt={attempt}
            language={language}
            moduleTitles={moduleTitles}
            again={e.again}
            onAgain={() => {
              setMode(attempt.mode);
              setAttempt(null);
            }}
          />
        ) : (
          <AttemptRunner key={attempt.id} courseId={courseId} activityId={activityId} attempt={attempt} setAttempt={setAttempt} language={language} moduleTitles={moduleTitles} palette />
        )}
        {error ? <Alert tone="error">{describeApiError(error, locale)}</Alert> : null}
      </section>
    );
  }

  const open = (attempts ?? []).find((entry) => entry.status === 'in_progress' && entry.mode === mode) ?? null;
  const last = (attempts ?? []).find((entry) => entry.status === 'finished') ?? null;
  return (
    <section aria-labelledby={`${id}-heading`} className="mx-auto max-w-[760px] space-y-5" data-testid="mock-exam">
      {header}
      {mockExam.questionCount === 0 ? (
        <p className="rounded-2xl bg-white p-6 text-slate-700 ring-1 ring-slate-200">{e.noQuestions}</p>
      ) : (
        <div className="space-y-4 rounded-3xl bg-white p-5 shadow-sm ring-1 ring-slate-200 sm:p-6">
          <fieldset className="space-y-2">
            <legend className="text-sm font-semibold text-slate-900">{e.modeHeading}</legend>
            {(['exam', 'practice'] as const).map((value) => (
              <label
                key={value}
                className="flex cursor-pointer items-start gap-3 rounded-xl border border-slate-200 px-3 py-3 has-[:checked]:border-brand-600 has-[:checked]:bg-brand-50/50 has-[:checked]:ring-1 has-[:checked]:ring-brand-600"
              >
                <input type="radio" name={`${id}-mode`} value={value} checked={mode === value} onChange={() => setMode(value)} className="mt-1" />
                <span>
                  <span className="block font-semibold text-slate-900">{value === 'exam' ? e.examMode : e.practiceMode}</span>
                  <span className="block text-sm text-slate-600">{value === 'exam' ? e.examModeHint : e.practiceModeHint}</span>
                </span>
              </label>
            ))}
          </fieldset>
          <div className="flex flex-wrap gap-2">
            {open ? (
              <>
                <Button onClick={() => void start(mode)} disabled={pending}>
                  {e.resume} ({open.answered} / {open.total})
                </Button>
                <Button variant="secondary" onClick={() => void start(mode, true)} disabled={pending}>
                  {e.startOver}
                </Button>
              </>
            ) : (
              <Button onClick={() => void start(mode)} disabled={pending || attempts === null}>
                {e.start}
              </Button>
            )}
          </div>
          {last && last.percent !== null && last.passPercent !== null ? (
            <p className="text-sm text-slate-600" data-testid="mock-last-result">
              {e.resultHeading}: {t.studyPacks.percent(last.percent)} · {last.passed ? e.passed(last.passPercent) : e.notPassed(last.passPercent)}
            </p>
          ) : null}
        </div>
      )}
      <p className="text-xs text-slate-500">{t.studyPacks.masteryHint}</p>
      {error ? <Alert tone="error">{describeApiError(error, locale)}</Alert> : null}
    </section>
  );
}
