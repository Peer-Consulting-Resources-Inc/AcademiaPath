'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { contentAbilities } from '@/components/content/contentDisplay';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { RequireAuth } from '@/components/session/RequireAuth';
import { useSession } from '@/components/session/SessionProvider';
import { describeApiError } from '@/components/session/useCsrfAction';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { buttonClasses } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { PageHeader } from '@/components/ui/PageHeader';
import { isApiError } from '@/lib/api/client';
import { api } from '@/lib/api/endpoints';
import type { Course, CourseRecordings, CurrentUser } from '@/lib/api/types';
import { RecordingLinks } from './CalendarViews';
import { EventStatusBadge, formatEventWhen } from './communicationDisplay';
import { LiveClassTabs } from '@/components/layout/CourseTabs';

type Load = { status: 'loading' } | { status: 'not-found' } | { status: 'error'; error: unknown } | { status: 'ready'; course: Course; data: CourseRecordings };

/** AP-MEET-01: the course's Class recordings page (sessions with recordings the caller may see, in session order). */
export function CourseRecordingsView({ courseId }: { courseId: string }) {
  return <RequireAuth>{(user) => <CourseRecordingsPage courseId={courseId} user={user} />}</RequireAuth>;
}

function CourseRecordingsPage({ courseId, user }: { courseId: string; user: CurrentUser }) {
  const { t, locale } = useLocale();
  const r = t.communications.recordings;
  const c = t.communications.calendar;
  const { handleUnauthorized } = useSession();
  // AP-MEET-03: the API sent the browser back because a Teams recording could not be opened.
  const unavailable = useSearchParams().get('recording') === 'unavailable';
  const [state, setState] = useState<Load>({ status: 'loading' });
  const load = useCallback(async () => {
    try {
      const [course, data] = await Promise.all([api.getCourse(courseId), api.courseRecordings(courseId)]);
      setState({ status: 'ready', course, data });
    } catch (error) {
      if (isApiError(error, 401)) handleUnauthorized();
      else if (isApiError(error, 404) || isApiError(error, 400)) setState({ status: 'not-found' });
      else setState({ status: 'error', error });
    }
  }, [courseId, handleUnauthorized]);
  useEffect(() => {
    void load();
  }, [load]);

  if (state.status === 'loading') {
    return (
      <p role="status" className="text-sm text-slate-600">
        {r.loading}
      </p>
    );
  }
  if (state.status === 'not-found') return <EmptyState titleAs="h1" title={t.assignments.book.notAvailableTitle} description={t.assignments.book.notAvailableDescription} />;
  if (state.status === 'error') return <Alert tone="error">{describeApiError(state.error, locale)}</Alert>;
  const { course, data } = state;
  const abilities = contentAbilities(user, course.viewerRole);
  return (
    <div className="space-y-6">
      <PageHeader
        title={r.title}
        kicker={course.code}
        description={r.intro}
        breadcrumbLabel={t.common.breadcrumb}
        breadcrumbs={[{ label: t.nav.myCourses, href: '/courses' }, { label: course.title, href: `/courses/${courseId}` }, { label: r.title }]}
      />
      <LiveClassTabs courseId={courseId} />
      {unavailable ? (
        <div data-recording-unavailable>
          <Alert tone="error">{abilities.manageCommunications ? r.unavailableStaff : r.unavailable}</Alert>
        </div>
      ) : null}
      {abilities.manageCommunications ? (
        <Alert tone="info">
          <span className="block">{r.staffIntro}</span>
          <Link href={`/courses/${courseId}/calendar`} className={buttonClasses({ size: 'sm', variant: 'secondary', className: 'mt-2' })}>
            {r.openCalendar}
          </Link>
        </Alert>
      ) : null}
      {data.items.length === 0 ? (
        <Card>
          <p className="text-sm text-slate-600" data-recordings-empty>
            {r.none}
          </p>
        </Card>
      ) : (
        <ol className="space-y-4" data-course-recordings={data.items.length}>
          {data.items.map((session) => (
            <li key={session.eventId} data-recordings-session={session.number}>
              <Card as="section" aria-labelledby={`recordings-session-${session.eventId}`} className="space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone="gold">{c.session.number(session.number)}</Badge>
                  <Badge tone="neutral">{c.session.modes[session.deliveryMode]}</Badge>
                  {session.status !== 'published' ? <EventStatusBadge status={session.status} /> : null}
                </div>
                <h2 id={`recordings-session-${session.eventId}`} className={`font-semibold break-words text-slate-900 ${session.status === 'cancelled' ? 'line-through' : ''}`}>
                  {session.title}
                </h2>
                <p className="text-sm text-slate-600" data-recordings-when>
                  {formatEventWhen(session, locale, c.allDay)}
                </p>
                <p className="text-sm break-words text-slate-700" data-recordings-units>
                  <span className="font-medium text-slate-800">{r.units}:</span> {session.units.length ? session.units.map((unit) => unit.title).join(', ') : r.noUnits}
                </p>
                <div className="text-sm">
                  <RecordingLinks recordings={session.recordings} />
                </div>
              </Card>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
