'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { describeApiError } from '@/components/session/useCsrfAction';
import { useSession } from '@/components/session/SessionProvider';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { isApiError } from '@/lib/api/client';
import { api } from '@/lib/api/endpoints';
import type { StudyPackAttempt, StudyPackAttemptSummary } from '@/lib/api/types';
import { AttemptResult, AttemptRunner } from './AttemptRunner';
import { StudyFrame, type StudyBase } from './chrome';

const STATE_TONES = { not_started: 'neutral', reading: 'brand', practising: 'gold', mastered: 'success' } as const;

/**
 * AP-STUDY-03 practice tests: choose a module, then one of its practice tests (about 10 questions), answered one at a
 * time with the server's explanation after each answer. The score is ungraded; a score of 80 % or more with every
 * section read masters the module.
 */
export function PracticeView({ courseId, activityId, initialModule, initialTest }: { courseId: string; activityId: string; initialModule: string | null; initialTest: string | null }) {
  return (
    <StudyFrame courseId={courseId} activityId={activityId} current="practice">
      {(base, refresh) => <Practice base={base} courseId={courseId} activityId={activityId} initialModule={initialModule} initialTest={initialTest} onFinished={refresh} />}
    </StudyFrame>
  );
}

function Practice({
  base,
  courseId,
  activityId,
  initialModule,
  initialTest,
  onFinished,
}: {
  base: StudyBase;
  courseId: string;
  activityId: string;
  initialModule: string | null;
  initialTest: string | null;
  onFinished: () => Promise<void>;
}) {
  const { t, locale } = useLocale();
  const p = t.studyPacks.practice;
  const { handleUnauthorized, getCsrfToken } = useSession();
  const modules = base.outline.modules;
  const language = base.outline.language;
  const moduleTitles = useMemo(() => new Map(modules.map((module) => [module.id, module.title])), [modules]);
  const testModule = initialTest ? modules.find((module) => module.practiceTests.some((test) => test.id === initialTest)) : undefined;
  const [moduleId, setModuleId] = useState(testModule?.id ?? (modules.some((module) => module.id === initialModule) ? initialModule! : (modules[0]?.id ?? '')));
  const [attempts, setAttempts] = useState<StudyPackAttemptSummary[] | null>(null);
  const [attempt, setAttempt] = useState<StudyPackAttempt | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const module = modules.find((entry) => entry.id === moduleId);
  const state = base.progress.modules.find((entry) => entry.moduleId === moduleId);

  const loadAttempts = useCallback(async () => {
    try {
      setAttempts((await api.listStudyPackAttempts(courseId, activityId, 'practice')).items);
    } catch (failure) {
      if (isApiError(failure, 401)) handleUnauthorized();
      setAttempts([]);
    }
  }, [courseId, activityId, handleUnauthorized]);
  useEffect(() => {
    void loadAttempts();
  }, [loadAttempts]);

  const setUrl = (query: Record<string, string | null>) => {
    const url = new URL(window.location.href);
    for (const [key, value] of Object.entries(query)) {
      if (value) url.searchParams.set(key, value);
      else url.searchParams.delete(key);
    }
    window.history.replaceState(window.history.state, '', url);
  };
  const start = useCallback(
    async (testId: string, restart = false) => {
      setPending(true);
      setError(null);
      try {
        setAttempt(await api.startStudyPackAttempt(courseId, activityId, { kind: 'practice', testId, ...(restart ? { restart: true } : {}) }, await getCsrfToken()));
        setUrl({ module: null, test: testId });
      } catch (failure) {
        if (isApiError(failure, 401)) handleUnauthorized();
        setError(failure);
      } finally {
        setPending(false);
      }
    },
    [courseId, activityId, getCsrfToken, handleUnauthorized],
  );
  // A link to a test (?test=m1-pt1) opens it straight away (resuming an unfinished attempt).
  const [opened, setOpened] = useState(false);
  useEffect(() => {
    if (opened || !testModule || !initialTest) return;
    setOpened(true);
    void start(initialTest);
  }, [opened, testModule, initialTest, start]);

  const finished = attempt?.status === 'finished';
  useEffect(() => {
    if (!finished) return;
    void onFinished();
    void loadAttempts();
  }, [finished, onFinished, loadAttempts]);

  const back = () => {
    setAttempt(null);
    setUrl({ test: null, module: moduleId });
  };

  if (attempt) {
    const test = module?.practiceTests.findIndex((entry) => entry.id === attempt.testId) ?? -1;
    return (
      <section aria-labelledby="practice-heading" className="mx-auto max-w-[760px] space-y-4" data-testid="practice">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 id="practice-heading" className="text-[1.5rem] leading-tight font-bold text-brand-700 sm:text-[1.9rem]">
            {p.test(test + 1)}
            <span className="mt-1 block text-sm font-normal text-slate-600" lang={language}>
              {moduleTitles.get(attempt.moduleId ?? '')}
            </span>
          </h1>
          <Button variant="ghost" size="sm" onClick={back}>
            ← {p.back}
          </Button>
        </div>
        {attempt.status === 'finished' ? (
          <AttemptResult courseId={courseId} activityId={activityId} attempt={attempt} language={language} moduleTitles={moduleTitles} again={p.again} onAgain={() => void start(attempt.testId!, true)} />
        ) : (
          <AttemptRunner key={attempt.id} courseId={courseId} activityId={activityId} attempt={attempt} setAttempt={setAttempt} language={language} moduleTitles={moduleTitles} palette={false} />
        )}
        {error ? <Alert tone="error">{describeApiError(error, locale)}</Alert> : null}
      </section>
    );
  }

  const best = (testId: string) => {
    const scores = (attempts ?? []).filter((entry) => entry.testId === testId && entry.status === 'finished' && entry.percent !== null).map((entry) => entry.percent!);
    return scores.length ? Math.max(...scores) : null;
  };
  const open = (testId: string) => (attempts ?? []).some((entry) => entry.testId === testId && entry.status === 'in_progress');

  return (
    <section aria-labelledby="practice-heading" className="mx-auto max-w-[760px] space-y-5" data-testid="practice">
      <div className="space-y-2">
        <h1 id="practice-heading" className="text-[1.75rem] leading-tight font-bold text-brand-700 sm:text-[2.1rem]">
          {p.heading}
        </h1>
        <p className="text-sm text-slate-600">{p.intro}</p>
        <p className="text-xs text-slate-500">{t.studyPacks.ungraded}</p>
        <p className="text-xs text-slate-500">{t.studyPacks.masteryHint}</p>
      </div>
      <label className="block text-sm font-medium text-slate-800">
        {t.studyPacks.chooseModule}
        <select
          value={moduleId}
          onChange={(event) => {
            setModuleId(event.target.value);
            setUrl({ module: event.target.value, test: null });
          }}
          className="mt-1 block w-full max-w-sm rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
        >
          {modules.map((entry) => (
            <option key={entry.id} value={entry.id} lang={language}>
              {entry.title}
            </option>
          ))}
        </select>
      </label>
      {module ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg font-semibold text-slate-900" lang={language}>
              {module.title}
            </h2>
            {state ? <Badge tone={STATE_TONES[state.state]}>{t.studyPacks.states[state.state]}</Badge> : null}
          </div>
          {module.practiceTests.length === 0 ? (
            <p className="text-sm text-slate-600">{p.none}</p>
          ) : (
            <ul className="grid gap-3 sm:grid-cols-2">
              {module.practiceTests.map((test, index) => {
                const score = best(test.id);
                const resumable = open(test.id);
                return (
                  <li key={test.id} className="flex flex-col gap-2 rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200" data-testid="practice-test">
                    <h3 className="font-semibold text-slate-900">{p.test(index + 1)}</h3>
                    <p className="text-sm text-slate-600">{p.questions(test.questionCount)}</p>
                    {score !== null ? <p className="text-sm text-slate-700">{p.best(score)}</p> : null}
                    <div className="mt-auto pt-1">
                      <Button size="sm" onClick={() => void start(test.id)} disabled={pending} aria-label={`${resumable ? p.resume : p.start}: ${p.test(index + 1)}`}>
                        {resumable ? p.resume : p.start}
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      ) : null}
      {error ? <Alert tone="error">{describeApiError(error, locale)}</Alert> : null}
    </section>
  );
}
