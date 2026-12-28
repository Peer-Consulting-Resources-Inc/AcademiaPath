'use client';

import Link from 'next/link';
import { lessonHref } from '@/components/content/contentDisplay';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { useCsrfAction } from '@/components/session/useCsrfAction';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { api } from '@/lib/api/endpoints';
import type { Activity, ModuleDocumentItem, Section } from '@/lib/api/types';

/**
 * AP-REBUILD-01: what was still "in review" when an administrator turned the review off, each published with one click by
 * anyone who may edit the course's content. Shown only while there is something left.
 */
export function ReadyToPublish({
  courseId,
  sections,
  activities,
  moduleDocuments,
  onPublished,
}: {
  courseId: string;
  sections: Section[];
  activities: Record<string, Activity[]>;
  moduleDocuments: ModuleDocumentItem[];
  onPublished: () => Promise<void>;
}) {
  const { t } = useLocale();
  const w = t.publishing.waiting;
  const { run, pending, result } = useCsrfAction();
  // A module's document waits when the document or its study content does; publishing covers both.
  const modules = new Set(moduleDocuments.filter((item) => item.main.state === 'in_review').map((item) => item.main.activityId));
  const items = sections.flatMap((section) =>
    (activities[section.id] ?? []).filter((activity) => activity.review?.status === 'submitted' || modules.has(activity.id)).map((activity) => ({ activity, section })),
  );
  if (!items.length && !result) return null;
  const publish = async (activity: Activity) => {
    if (await run((csrf) => api.publishActivity(courseId, activity.id, csrf), (saved) => t.publishing.panel.publishedItem(saved.title))) await onPublished();
  };
  return (
    <Card as="section" aria-labelledby="ready-to-publish-heading" className="space-y-3" data-ready-to-publish={items.length}>
      <h2 id="ready-to-publish-heading" className="text-lg font-semibold text-brand-600">
        {w.heading}
      </h2>
      {items.length ? <p className="text-sm text-slate-600">{w.intro}</p> : null}
      {result ? <Alert tone={result.tone}>{result.message}</Alert> : null}
      <ul className="space-y-2 empty:hidden">
        {items.map(({ activity, section }) => (
          <li key={activity.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <span className="min-w-0 break-words">
              <Link href={lessonHref(courseId, activity.id)} className="font-medium text-brand-700 hover:underline">
                {activity.title}
              </Link>
              <span className="text-slate-500"> · {section.title}</span>
            </span>
            <Button size="sm" disabled={pending} onClick={() => void publish(activity)}>
              {w.publish}
              <span className="sr-only">: {activity.title}</span>
            </Button>
          </li>
        ))}
      </ul>
    </Card>
  );
}
