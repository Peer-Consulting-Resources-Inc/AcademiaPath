'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { describeApiError } from '@/components/session/useCsrfAction';
import { useSession } from '@/components/session/SessionProvider';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Button, buttonClasses } from '@/components/ui/Button';
import { isApiError } from '@/lib/api/client';
import { api } from '@/lib/api/endpoints';
import type { StudyPackAttempt } from '@/lib/api/types';
import { AttemptResult, AttemptRunner } from './AttemptRunner';
import { StudyFrame, useCourseStudyHref, type StudyBase } from './chrome';
import { STATE_TONES } from './CourseStudyPacks';

/**
 * AP-STUDY-03 practice, by module (AP-REBUILD-01 C1): up to 10 questions on the module, answered one at a time with the
 * server's explanation of every option. A link that names the module (`?module=…`) or one of its practice tests
 * (`?test=…`) opens the questions at once, continuing an unfinished practice. The score is ungraded; 80 % or more with
 * every section read masters the module.
 */
export function PracticeView({ courseId, activityId, open, testId }: { courseId: string; activityId: string; open: boolean; testId: string | null }) {
  return (
    <StudyFrame courseId={courseId} activityId={activityId} current="practice">
      {(base, refresh) => <Practice base={base} courseId={courseId} activityId={activityId} open={open} testId={testId} onFinished={refresh} />}
    </StudyFrame>
  );
}

function Practice({
  base,
  courseId,
  activityId,
  open,
  testId,
  onFinished,
}: {
  base: StudyBase;
  courseId: string;
  activityId: string;
  open: boolean;
  testId: string | null;
  onFinished: () => Promise<void>;
}) {
  const { t, locale } = useLocale();
  const p = t.studyPacks.practice;
  const { handleUnauthorized, getCsrfToken } = useSession();
  const chooseHref = useCourseStudyHref()(courseId, 'practice');
  const module = base.outline.modules[0]!;
  const language = base.outline.language;
  const state = base.progress.modules.find((entry) => entry.moduleId === module.id);
  const count = module.practiceQuestionCount;
  const known = testId !== null && module.practiceTests.some((test) => test.id === testId);
  const [attempt, setAttempt] = useState<StudyPackAttempt | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const start = useCallback(
    async (restart = false) => {
      setPending(true);
      setError(null);
      const again = restart ? { restart: true } : {};
      try {
        setAttempt(await api.startStudyPackAttempt(courseId, activityId, known ? { kind: 'practice', testId: testId!, ...again } : { kind: 'practice', moduleId: module.id, ...again }, await getCsrfToken()));
      } catch (failure) {
        if (isApiError(failure, 401)) handleUnauthorized();
        setError(failure);
      } finally {
        setPending(false);
      }
    },
    [courseId, activityId, module.id, known, testId, getCsrfToken, handleUnauthorized],
  );
  const opened = useRef(false);
  const direct = count > 0 && (open || known);
  useEffect(() => {
    if (opened.current || !direct) return;
    opened.current = true;
    void start();
  }, [direct, start]);

  const finished = attempt?.status === 'finished';
  useEffect(() => {
    if (!finished) return;
    // Reloading the page of a finished practice does not start another one.
    const url = new URL(window.location.href);
    for (const key of ['module', 'test']) url.searchParams.delete(key);
    window.history.replaceState(null, '', url);
    void onFinished();
  }, [finished, onFinished]);

  const another = (
    <Link href={chooseHref} className={buttonClasses({ variant: 'secondary' })}>
      {p.back}
    </Link>
  );
  return (
    <section aria-labelledby="practice-heading" className="mx-auto max-w-[760px] space-y-6" data-testid="practice">
      <header className="space-y-2">
        <p className="eyebrow text-slate-500">{p.heading}</p>
        <h1 id="practice-heading" lang={language} className="text-[1.6rem] leading-tight font-bold break-words text-brand-600 sm:text-[2.1rem]">
          {module.title}
        </h1>
      </header>
      {attempt ? (
        attempt.status === 'finished' ? (
          <AttemptResult courseId={courseId} attempt={attempt} language={language} again={p.again} onAgain={() => void start(true)} more={another} />
        ) : (
          <AttemptRunner key={attempt.id} courseId={courseId} activityId={activityId} attempt={attempt} setAttempt={setAttempt} language={language} palette={false} />
        )
      ) : direct && !error ? (
        <p role="status" className="text-sm text-slate-600">
          {t.common.loading}
        </p>
      ) : (
        <div className="space-y-4 rounded-2xl bg-white p-5 shadow-panel ring-1 ring-slate-200 sm:p-7">
          {count ? (
            <>
              <p className="flex flex-wrap items-center gap-x-3 gap-y-2 text-slate-800">
                <span className="font-semibold">{p.questions(count)}</span>
                {state ? <Badge tone={STATE_TONES[state.state]}>{t.studyPacks.states[state.state]}</Badge> : null}
                {state && state.bestPracticePercent !== null ? <span className="text-sm text-slate-600">{p.best(state.bestPracticePercent)}</span> : null}
              </p>
              <p className="text-sm text-slate-600">{p.howItWorks}</p>
              <div className="flex flex-wrap gap-2">
                <Button onClick={() => void start()} disabled={pending}>
                  {p.start}
                </Button>
                {another}
              </div>
            </>
          ) : (
            <>
              <p className="text-slate-700">{p.none}</p>
              {another}
            </>
          )}
        </div>
      )}
      {error ? <Alert tone="error">{describeApiError(error, locale)}</Alert> : null}
      <p className="text-xs text-slate-500">
        {t.studyPacks.ungraded} {t.studyPacks.masteryHint}
      </p>
    </section>
  );
}
