'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { contentAbilities } from '@/components/content/contentDisplay';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { LiveClassTabs } from '@/components/layout/CourseTabs';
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
import { formatEventWhen } from './communicationDisplay';
import { playsInApp } from './joinWindow';
import { RecordingPlayer } from './RecordingPlayer';

type Load = { status: 'loading' } | { status: 'not-found' } | { status: 'error'; error: unknown } | { status: 'ready'; course: Course; data: CourseRecordings };

/** AP-MEET-08: one class recording, playing inside the course, with the recordings before and after it. */
export function CourseRecordingPlayerView({ courseId, recordingId }: { courseId: string; recordingId: string }) {
  return <RequireAuth>{(user) => <RecordingPage courseId={courseId} recordingId={recordingId} user={user} />}</RequireAuth>;
}

function RecordingPage({ courseId, recordingId, user }: { courseId: string; recordingId: string; user: CurrentUser }) {
  const { t, locale } = useLocale();
  const r = t.communications.recordings;
  const c = t.communications.calendar;
  const { handleUnauthorized } = useSession();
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
        {r.player.loading}
      </p>
    );
  }
  if (state.status === 'error') return <Alert tone="error">{describeApiError(state.error, locale)}</Alert>;
  const all = state.status === 'ready' ? state.data.items.flatMap((session) => session.recordings.map((recording) => ({ session, recording }))) : [];
  const found = all.find((entry) => entry.recording.id === recordingId);
  if (state.status === 'not-found' || !found) return <EmptyState titleAs="h1" title={t.assignments.book.notAvailableTitle} description={t.assignments.book.notAvailableDescription} />;
  const { course } = state;
  const { session, recording } = found;
  // The recordings that play here, in class order.
  const here = all.filter((entry) => playsInApp(entry.recording.url));
  const index = here.indexOf(found);
  const around = index < 0 ? [] : [{ entry: here[index - 1], label: r.player.previous, kind: 'previous' }, { entry: here[index + 1], label: r.player.next, kind: 'next' }];
  return (
    <div className="space-y-6">
      <PageHeader
        title={session.title}
        kicker={course.code}
        description={formatEventWhen(session, locale, c.allDay)}
        breadcrumbLabel={t.common.breadcrumb}
        breadcrumbs={[
          { label: t.nav.myCourses, href: '/courses' },
          { label: course.title, href: `/courses/${courseId}` },
          { label: r.title, href: `/courses/${courseId}/recordings` },
          { label: session.title },
        ]}
      />
      <LiveClassTabs courseId={courseId} />
      <Card className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone="gold">{c.session.number(session.number)}</Badge>
          {recording.visibleToStudents ? null : <Badge tone="warning">{c.session.recordingHidden}</Badge>}
          <h2 className="font-semibold break-words text-slate-900">{recording.title}</h2>
        </div>
        {index < 0 ? (
          // A pasted link keeps opening where it is hosted.
          <RecordingLinks recordings={[recording]} />
        ) : (
          <RecordingPlayer key={recording.id} eventId={session.eventId} recordingId={recording.id} userId={user.id} title={`${session.title}: ${recording.title}`} staff={contentAbilities(user, course.viewerRole).viewAllCommunications} />
        )}
      </Card>
      <nav aria-label={r.player.others} className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
        {around.map(({ entry, label, kind }) =>
          entry ? (
            <Link key={kind} href={entry.recording.url} className={buttonClasses({ variant: 'secondary', className: 'justify-start text-left' })} data-recording-nav={kind}>
              <span>
                {label}: <span className="font-normal break-words">{entry.session.title}</span>
              </span>
            </Link>
          ) : null,
        )}
        <Link href={`/courses/${courseId}/recordings#recordings-session-${session.eventId}`} className={buttonClasses({ variant: 'secondary' })} data-recording-nav="back">
          {r.player.back}
        </Link>
      </nav>
    </div>
  );
}
