'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { Badge } from '@/components/ui/Badge';
import { Card } from '@/components/ui/Card';
import { api } from '@/lib/api/endpoints';
import type { Announcement } from '@/lib/api/types';
import { announcementDate } from './communicationDisplay';

const SHOWN = 2;
const EXCERPT = 160;

/**
 * AP-UI-02: the latest two course announcements at the top of the course home, with "See all" linking to the course's
 * announcements page (which left the sidebar). Students only ever receive what is published to them; staff see the
 * published ones here (drafts and schedules stay on the announcements page).
 */
export function CourseHomeAnnouncements({ courseId }: { courseId: string }) {
  const { t, locale } = useLocale();
  const a = t.communications.announcements;
  const [items, setItems] = useState<Announcement[] | null>(null);
  const load = useCallback(async () => {
    try {
      setItems((await api.listCourseAnnouncements(courseId, { status: 'published' })).items.slice(0, SHOWN));
    } catch {
      setItems([]);
    }
  }, [courseId]);
  useEffect(() => {
    void load();
  }, [load]);

  return (
    <Card as="section" aria-labelledby="course-announcements-heading" className="space-y-3" data-course-home-announcements>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="course-announcements-heading" className="text-lg font-semibold text-brand-600">
          {a.courseTitle}
        </h2>
        <Link href={`/courses/${courseId}/announcements`} className="text-sm font-semibold text-brand-700 hover:underline">
          {a.seeAll}
          <span className="sr-only"> ({a.courseTitle})</span>
        </Link>
      </div>
      {items === null ? (
        <p className="text-sm text-slate-600">{a.loading}</p>
      ) : items.length === 0 ? (
        <p className="text-sm text-slate-600">{a.none}</p>
      ) : (
        <ul className="divide-y divide-slate-200">
          {items.map((item) => (
            <li key={item.id} className="py-2" data-course-home-announcement={item.title}>
              <div className="flex flex-wrap items-center gap-2">
                <p className="font-semibold break-words text-slate-900">{item.title}</p>
                {item.pinned ? <Badge tone="brand">{a.pinned}</Badge> : null}
                {!item.read ? <Badge tone="warning">{a.unreadBadge}</Badge> : null}
              </div>
              <p className="text-xs text-slate-500">{announcementDate(item, locale)}</p>
              <p className="mt-1 text-sm break-words text-slate-700">{item.body.length > EXCERPT ? `${item.body.slice(0, EXCERPT).trimEnd()}…` : item.body}</p>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
