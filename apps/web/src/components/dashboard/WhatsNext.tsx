'use client';

import Link from 'next/link';
import { useEffect, useState, type ReactNode } from 'react';
import { formatEventWhen, formatInZone } from '@/components/communications/communicationDisplay';
import { isGoogleMeet, joinPhase } from '@/components/communications/joinWindow';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { Icon, type IconName } from '@/components/layout/Heritage';
import { useSession } from '@/components/session/SessionProvider';
import { continueHref } from '@/components/study/CourseStudyPacks';
import { studyHref } from '@/components/study/chrome';
import { buttonClasses } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { isApiError } from '@/lib/api/client';
import { api } from '@/lib/api/endpoints';
import type { Calendar, Course, StudyPackCourseSummaryItem } from '@/lib/api/types';

const UPCOMING_DAYS = 14;
/** Study pack summaries are loaded for at most this many courses (one request each). */
const COURSE_LIMIT = 8;

type Pack = StudyPackCourseSummaryItem & { courseId: string; courseCode: string };
type Data = { calendar: Calendar | null; packs: Pack[]; partial: boolean };

/**
 * AP-STUDY-04 the student home's "What's next", across the student's courses: the next live class (with Join once it
 * opens), the next deadline, the flashcards due today and the study pack module to continue. Display only: the API
 * decides what the student may see.
 */
export function WhatsNext({ courses }: { courses: Course[] }) {
  const { t, locale } = useLocale();
  const w = t.dashboard.whatsNext;
  const s = t.communications.calendar.session;
  const { handleUnauthorized } = useSession();
  const [state, setState] = useState<{ status: 'loading' } | { status: 'ready'; data: Data }>({ status: 'loading' });
  const [now] = useState(() => new Date());
  const courseKey = courses.map((course) => course.id).join(',');

  useEffect(() => {
    let active = true;
    const shown = courses.slice(0, COURSE_LIMIT);
    const onError = (failure: unknown) => {
      if (isApiError(failure, 401)) handleUnauthorized();
      return null;
    };
    Promise.all([
      api.myCalendar({ from: now.toISOString(), to: new Date(now.getTime() + UPCOMING_DAYS * 86_400_000).toISOString() }).catch(onError),
      ...shown.map((course) =>
        api.myCourseStudyPacks(course.id).then(
          (summary) => summary.items.map((item) => ({ ...item, courseId: course.id, courseCode: course.code })),
          onError,
        ),
      ),
    ]).then(([calendar, ...lists]) => {
      if (!active) return;
      const packs = (lists as Array<Pack[] | null>).flatMap((list) => list ?? []);
      const partial = calendar === null || lists.some((list) => list === null);
      setState({ status: 'ready', data: { calendar: calendar as Calendar | null, packs, partial } });
    });
    return () => {
      active = false;
    };
    // The course list is compared by id.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [courseKey, handleUnauthorized, now]);

  if (state.status === 'loading') {
    return (
      <p role="status" className="text-sm text-slate-600">
        {t.common.loading}
      </p>
    );
  }
  const { calendar, packs, partial } = state.data;
  const nextClass =
    calendar?.events
      // Course events are the course's live classes (the course navigation's "Live classes"); institution events are not.
      .filter((event) => event.scope === 'course' && event.status !== 'cancelled' && joinPhase(event, now) !== 'ended')
      .sort((a, b) => a.startsAt.localeCompare(b.startsAt))[0] ?? null;
  const joinUrl = nextClass?.session?.joinUrl?.startsWith('https://') ? nextClass.session.joinUrl : null;
  const joinOpen = nextClass ? joinPhase(nextClass, now) === 'open' : false;
  const nextDue = calendar?.dueDates.filter((due) => Date.parse(due.dueAt) >= now.getTime()).sort((a, b) => a.dueAt.localeCompare(b.dueAt))[0] ?? null;
  const due = packs.reduce((sum, pack) => sum + pack.dueCards, 0);
  const mostDue = [...packs].sort((a, b) => b.dueCards - a.dueCards)[0];
  const current = packs.find((pack) => pack.started && pack.masteredCount < pack.moduleCount) ?? packs.find((pack) => pack.masteredCount < pack.moduleCount) ?? packs[0];
  const currentModule = current?.continue ? current.modules.find((module) => module.id === current.continue!.moduleId) : undefined;

  return (
    <section aria-labelledby="whats-next-heading" className="space-y-3" data-testid="whats-next">
      <div>
        <h2 id="whats-next-heading" className="text-[1.4rem] font-semibold text-brand-600">
          {w.heading}
        </h2>
        <p className="mt-1 text-sm text-slate-600">{w.intro}</p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Tile icon="calendar" title={w.nextClass} testId="next-class">
          {nextClass ? (
            <>
              <p className="font-medium break-words text-slate-900">{nextClass.title}</p>
              <p className="text-xs text-slate-500">
                {nextClass.course?.code ? `${nextClass.course.code} · ` : ''}
                {formatEventWhen(nextClass, locale, t.communications.calendar.allDay)}
              </p>
              {joinUrl && joinOpen ? (
                <a href={joinUrl} target="_blank" rel="noopener noreferrer" className={buttonClasses({ size: 'sm' })} data-join-class>
                  {isGoogleMeet(joinUrl) ? s.joinMeet : s.join}
                  <span className="sr-only"> {s.external}</span>
                </a>
              ) : joinUrl ? (
                <p className="text-xs text-slate-500">{nextClass.allDay ? s.joinLaterAllDay : s.joinLater}</p>
              ) : null}
            </>
          ) : (
            <p className="text-sm text-slate-600">{w.noClass}</p>
          )}
        </Tile>
        <Tile icon="document" title={w.nextDeadline} testId="next-deadline">
          {nextDue && calendar ? (
            <>
              <p className="font-medium break-words text-slate-900">{nextDue.title}</p>
              <p className="text-xs text-slate-500">
                {nextDue.course?.code ? `${nextDue.course.code} · ` : ''}
                {formatInZone(nextDue.dueAt, calendar.timeZone, locale)}
              </p>
              {nextDue.course ? (
                <Link href={`/courses/${nextDue.course.id}/activities/${nextDue.activityId}`} className={buttonClasses({ variant: 'secondary', size: 'sm' })}>
                  {w.openActivity}
                  <span className="sr-only">: {nextDue.title}</span>
                </Link>
              ) : null}
            </>
          ) : (
            <p className="text-sm text-slate-600">{w.noDeadline}</p>
          )}
        </Tile>
        <Tile icon="layers" title={w.flashcards} testId="flashcards-due">
          {due && mostDue ? (
            <>
              <p className="text-2xl font-bold text-brand-700" data-due-cards={due}>
                {w.cards(due)}
              </p>
              <Link href={studyHref(mostDue.courseId, mostDue.activityId, 'flashcards')} className={buttonClasses({ size: 'sm' })}>
                {w.review}
                <span className="sr-only">: {mostDue.title}</span>
              </Link>
            </>
          ) : (
            <p className="text-sm text-slate-600">{packs.length ? w.noFlashcards : w.noModule}</p>
          )}
        </Tile>
        <Tile icon="book" title={w.continueModule} testId="continue-module">
          {current ? (
            <>
              <p lang={current.language} className="font-medium break-words text-slate-900">
                {currentModule ? w.moduleOf(currentModule.title, current.title) : current.title}
              </p>
              <p className="text-xs text-slate-500">
                {current.courseCode} · {t.studyPacks.home.mastered(current.masteredCount, current.moduleCount)}
              </p>
              <Link href={continueHref(current.courseId, current)} className={buttonClasses({ size: 'sm' })}>
                {current.started ? t.studyPacks.home.continue : t.studyPacks.home.start}
                <span className="sr-only">: {current.title}</span>
              </Link>
            </>
          ) : (
            <p className="text-sm text-slate-600">{w.noModule}</p>
          )}
        </Tile>
      </div>
      {partial ? <p className="text-xs text-slate-500">{w.loadError}</p> : null}
    </section>
  );
}

function Tile({ icon, title, testId, children }: { icon: IconName; title: string; testId: string; children: ReactNode }) {
  return (
    <Card as="article" className="flex flex-col items-start gap-2" data-testid={testId}>
      <h3 className="flex items-center gap-2 text-sm font-semibold tracking-wide text-slate-600 uppercase">
        <Icon name={icon} className="h-4.5 w-4.5 shrink-0 text-gold-600" />
        {title}
      </h3>
      {children}
    </Card>
  );
}
