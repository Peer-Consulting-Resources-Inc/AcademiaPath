'use client';

import { formatInZone } from '@/components/communications/communicationDisplay';
import { useLocale } from '@/components/i18n/LocaleProvider';
import type { HostedClass } from '@/lib/api/types';

/** AP-MEET-04: the upcoming classes a meeting account hosts, each in its own time zone (the API lists the next ones and counts them all). */
export function HostedClasses({ count, classes }: { count: number; classes: HostedClass[] }) {
  const { t, locale } = useLocale();
  return (
    <ul className="list-disc space-y-1 pl-5 text-sm" data-hosted-classes={count}>
      {classes.map((item) => (
        <li key={item.eventId} className="break-words">
          {item.title} · {item.course.code} · {formatInZone(item.startsAt, item.timeZone, locale)}
        </li>
      ))}
      {count > classes.length ? <li>{t.meetingAccount.more(count - classes.length)}</li> : null}
    </ul>
  );
}
