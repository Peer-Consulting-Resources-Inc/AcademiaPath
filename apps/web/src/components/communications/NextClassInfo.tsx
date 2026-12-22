'use client';

import { useLocale } from '@/components/i18n/LocaleProvider';
import { buttonClasses } from '@/components/ui/Button';
import type { CalendarEvent } from '@/lib/api/types';
import { formatEventWhen } from './communicationDisplay';
import { isGoogleMeet, joinPhase } from './joinWindow';

/** The next live class: its title, when it is, and Join once it opens (home "What's next" and the course home). */
export function NextClassInfo({ event, now, withCourse = false }: { event: CalendarEvent; now: Date; withCourse?: boolean }) {
  const { t, locale } = useLocale();
  const s = t.communications.calendar.session;
  const joinUrl = event.session?.joinUrl?.startsWith('https://') ? event.session.joinUrl : null;
  return (
    <>
      <p className="font-medium break-words text-slate-900">{event.title}</p>
      <p className="text-xs text-slate-500">
        {withCourse && event.course?.code ? `${event.course.code} · ` : ''}
        {formatEventWhen(event, locale, t.communications.calendar.allDay)}
      </p>
      {joinUrl && joinPhase(event, now) === 'open' ? (
        <a href={joinUrl} target="_blank" rel="noopener noreferrer" className={buttonClasses({ size: 'sm' })} data-join-class>
          {isGoogleMeet(joinUrl) ? s.joinMeet : s.join}
          <span className="sr-only"> {s.external}</span>
        </a>
      ) : joinUrl ? (
        <p className="text-xs text-slate-500">{event.allDay ? s.joinLaterAllDay : s.joinLater}</p>
      ) : null}
    </>
  );
}
