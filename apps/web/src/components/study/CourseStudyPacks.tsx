'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { useSession } from '@/components/session/SessionProvider';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { buttonClasses } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { isApiError } from '@/lib/api/client';
import { api } from '@/lib/api/endpoints';
import type { StudyPackCourseSummaryItem } from '@/lib/api/types';
import { studyHref } from './chrome';

export const STATE_TONES = { not_started: 'neutral', reading: 'brand', practising: 'gold', mastered: 'success' } as const;

/** Where Start/Continue opens the reader: the section to continue at (the reader's own resume otherwise). */
export const continueHref = (courseId: string, item: StudyPackCourseSummaryItem) =>
  studyHref(courseId, item.activityId, 'read', item.continue ? `?section=${encodeURIComponent(item.continue.sectionId)}` : '');

/**
 * AP-STUDY-04 the course home's module overview, for each approved study pack the student may read: each module's
 * number, title, reading time and state (Not started · Reading · Practising · Mastered), the overall "2 / 7 modules
 * mastered" bar, Start/Continue, and the flashcards, practice tests and mock exam. The student's own figures only.
 */
export function CourseStudyPacks({ courseId }: { courseId: string }) {
  const { t } = useLocale();
  const h = t.studyPacks.home;
  const { handleUnauthorized } = useSession();
  const [state, setState] = useState<{ status: 'loading' } | { status: 'error' } | { status: 'ready'; items: StudyPackCourseSummaryItem[] }>({ status: 'loading' });
  useEffect(() => {
    let active = true;
    api.myCourseStudyPacks(courseId).then(
      (summary) => active && setState({ status: 'ready', items: summary.items }),
      (failure: unknown) => {
        if (isApiError(failure, 401)) handleUnauthorized();
        if (active) setState({ status: 'error' });
      },
    );
    return () => {
      active = false;
    };
  }, [courseId, handleUnauthorized]);

  if (state.status === 'loading') return null;
  if (state.status === 'error') return <Alert tone="error">{h.loadError}</Alert>;
  if (!state.items.length) return null;
  return (
    <section aria-labelledby="study-packs-heading" className="space-y-4" data-testid="course-study-packs">
      <div>
        <h2 id="study-packs-heading" className="text-xl font-semibold tracking-tight text-brand-600">
          {h.heading}
        </h2>
        <p className="mt-1 text-sm text-slate-600">{h.intro}</p>
      </div>
      {state.items.map((item) => (
        <StudyPackOverview key={item.activityId} courseId={courseId} item={item} />
      ))}
    </section>
  );
}

export function StudyPackOverview({ courseId, item }: { courseId: string; item: StudyPackCourseSummaryItem }) {
  const { t } = useLocale();
  const h = t.studyPacks.home;
  const percent = item.moduleCount ? Math.round((item.masteredCount / item.moduleCount) * 100) : 0;
  const headingId = `study-pack-${item.activityId}`;
  return (
    <Card as="article" aria-labelledby={headingId} className="space-y-4" data-study-pack={item.activityId}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <h3 id={headingId} className="text-lg font-semibold break-words text-slate-900">
            {item.title}
          </h3>
          <Badge tone="brand" wrap>
            {t.studyPacks.label}
          </Badge>
        </div>
        <Link href={continueHref(courseId, item)} className={buttonClasses({ size: 'sm' })} data-testid="study-pack-continue">
          {item.started ? h.continue : h.start}
          <span className="sr-only">: {item.title}</span>
        </Link>
      </div>
      <div className="space-y-1">
        <div
          role="progressbar"
          aria-label={h.mastered(item.masteredCount, item.moduleCount)}
          aria-valuemin={0}
          aria-valuemax={item.moduleCount}
          aria-valuenow={item.masteredCount}
          className="h-2.5 w-full overflow-hidden rounded-full bg-parchment ring-1 ring-slate-200/70 ring-inset"
        >
          <div className={`h-full rounded-full ${percent === 100 ? 'bg-emerald-600' : 'bg-brand-600'}`} style={{ width: `${percent}%` }} />
        </div>
        <p className="flex flex-wrap justify-between gap-x-3 text-sm text-slate-600">
          <span className="font-medium text-slate-800" data-testid="study-pack-mastered">
            {h.mastered(item.masteredCount, item.moduleCount)}
          </span>
          <span>{t.studyPacks.reader.sectionsRead(item.readCount, item.sectionCount)}</span>
        </p>
      </div>
      <ol className="divide-y divide-slate-200/70 rounded-xl ring-1 ring-slate-200" aria-label={h.modulesOf(item.title)}>
        {item.modules.map((module) => (
          <li key={module.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5" data-module={module.id} data-state={module.state}>
            <span className="w-full text-xs font-semibold tracking-wide text-slate-500 uppercase sm:w-24">{h.moduleNumber(module.number)}</span>
            {/* On phones the title takes its own line; the reading time, best score and state follow below it. */}
            <span lang={item.language} className="min-w-0 basis-full font-medium break-words text-slate-900 sm:flex-1 sm:basis-0">
              {module.title}
            </span>
            <span className="text-xs text-slate-500">{t.studyPacks.reader.minutes(module.readingMinutes)}</span>
            {module.bestPracticePercent !== null ? <span className="text-xs text-slate-500">{h.bestScore(module.bestPracticePercent)}</span> : null}
            <Badge tone={STATE_TONES[module.state]}>{t.studyPacks.states[module.state]}</Badge>
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap gap-2">
        <Link href={studyHref(courseId, item.activityId, 'flashcards')} className={buttonClasses({ variant: 'secondary', size: 'sm' })}>
          {h.reviewCards}
          {item.dueCards ? <span className="ml-1.5 rounded-full bg-brand-600 px-1.5 text-xs font-bold text-white">{item.dueCards}</span> : null}
          <span className="sr-only">: {h.dueCards(item.dueCards)}</span>
        </Link>
        <Link href={studyHref(courseId, item.activityId, 'practice')} className={buttonClasses({ variant: 'secondary', size: 'sm' })}>
          {h.practice}
        </Link>
        <Link href={studyHref(courseId, item.activityId, 'exam')} className={buttonClasses({ variant: 'secondary', size: 'sm' })}>
          {h.mockExam}
        </Link>
      </div>
    </Card>
  );
}
