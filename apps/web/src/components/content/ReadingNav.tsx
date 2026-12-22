'use client';

import Link from 'next/link';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { buttonClasses } from '@/components/ui/Button';
import type { ActivityPosition } from '@/lib/api/types';
import { lessonHref } from './SectionActivities';

type Neighbour = NonNullable<ActivityPosition['next']>;
/** `studentView`: the staff preview, kept from page to page. */
type Props = { courseId: string; sectionId: string; position: ActivityPosition | null; studentView: boolean };

/**
 * AP-PROG-02 the reading view's bar: back to the course at this activity's section, where the activity stands in the
 * course, and the previous and next activities across the section order (from the API: only what this person may open).
 */
export function ReadingBar({ courseId, sectionId, position, studentView }: Props) {
  const { t } = useLocale();
  const h = t.courseHome;
  const step = (target: Neighbour | null, direction: 'previous' | 'next') =>
    target ? (
      <Link href={lessonHref(courseId, target.activityId, studentView)} rel={direction === 'previous' ? 'prev' : 'next'} className={buttonClasses({ variant: 'secondary', size: 'sm', className: 'shrink-0' })} data-reading-step={direction}>
        {direction === 'previous' ? <span aria-hidden="true">←</span> : null}
        <span className="sr-only sm:not-sr-only">{h[direction]}</span>
        <span className="sr-only">: {target.title}</span>
        {direction === 'next' ? <span aria-hidden="true">→</span> : null}
      </Link>
    ) : null;
  return (
    <nav
      aria-label={h.readingNav}
      className="sticky top-[5.5rem] z-30 flex items-center gap-2 rounded-2xl bg-white/95 px-3 py-2 shadow-lg ring-1 ring-slate-200 backdrop-blur"
      data-testid="reading-bar"
    >
      <Link href={`/courses/${courseId}${studentView ? '?view=student' : ''}#section-${sectionId}`} className={buttonClasses({ variant: 'ghost', size: 'sm', className: 'shrink-0' })}>
        <span aria-hidden="true">↑</span>
        <span className="sr-only sm:not-sr-only">{h.backToCourse}</span>
      </Link>
      <div className="min-w-0 flex-1">
        {position ? (
          <>
            <p className="truncate text-sm font-semibold text-slate-900">{position.sectionTitle}</p>
            <p className="text-xs text-slate-600">{h.position(position.position, position.total)}</p>
          </>
        ) : null}
      </div>
      {step(position?.previous ?? null, 'previous')}
      {step(position?.next ?? null, 'next')}
    </nav>
  );
}

/** The same steps at the end of the activity, with the titles. */
export function ReadingSteps({ courseId, position, studentView }: Omit<Props, 'sectionId'>) {
  const { t } = useLocale();
  const h = t.courseHome;
  if (!position) return null;
  const { previous, next } = position;
  const card = 'flex min-w-0 flex-col gap-1 rounded-2xl bg-white p-4 shadow-panel ring-1 ring-slate-200 transition-colors hover:ring-brand-600';
  return (
    <nav aria-label={h.readingNavEnd} className="grid gap-3 sm:grid-cols-2" data-testid="reading-steps">
      {previous ? (
        <Link href={lessonHref(courseId, previous.activityId, studentView)} rel="prev" className={card}>
          <span className="text-xs font-semibold text-slate-500">
            <span aria-hidden="true">← </span>
            {h.previous}
          </span>
          <span className="font-semibold break-words text-brand-700">{previous.title}</span>
        </Link>
      ) : null}
      {next ? (
        <Link href={lessonHref(courseId, next.activityId, studentView)} rel="next" className={`${card} sm:col-start-2 sm:text-right`}>
          <span className="text-xs font-semibold text-slate-500">
            {h.next}
            <span aria-hidden="true"> →</span>
          </span>
          <span className="font-semibold break-words text-brand-700">{next.title}</span>
        </Link>
      ) : (
        <p className="self-center text-sm text-slate-600 sm:col-start-2 sm:text-right">{h.lastOne}</p>
      )}
    </nav>
  );
}
