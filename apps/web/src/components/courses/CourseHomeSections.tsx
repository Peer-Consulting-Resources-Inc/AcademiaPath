'use client';

import Link from 'next/link';
import { useEffect } from 'react';
import { RecordingLinks } from '@/components/communications/CalendarViews';
import { formatEventWhen } from '@/components/communications/communicationDisplay';
import { lessonHref, SectionActivities } from '@/components/content/SectionActivities';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { LockedNotice, ProgressBar } from '@/components/progress/ProgressDisplay';
import { StudyPackOverview } from '@/components/study/CourseStudyPacks';
import { Badge } from '@/components/ui/Badge';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import type { Activity, ActivityProgress, CourseHome, CourseHomeSection } from '@/lib/api/types';
import { formatInZone } from '@/lib/timeZone';

const STATUS_TONES = { done: 'success', in_progress: 'brand', not_started: 'neutral' } as const;
/** Nobody edits here; a preview also has no completion to change. */
const READ_ONLY = { edit: false };
const isWork = (activity: Activity) => activity.type === 'quiz' || activity.type === 'assignment';

function SectionStatus({ section }: { section: CourseHomeSection }) {
  const { t } = useLocale();
  const h = t.courseHome;
  if (section.locked) return <Badge tone="warning">🔒 {t.progress.locked}</Badge>;
  if (!section.status) return null;
  return (
    <span data-section-status={section.status}>
      <Badge tone={STATUS_TONES[section.status]}>
        <span className="sr-only">{h.statusLabel}: </span>
        {section.status === 'done' ? '✓ ' : ''}
        {h.status[section.status]}
      </Badge>
    </span>
  );
}

/**
 * One card per section in course order: a certification course's chapters, or an academic course's sessions (which add
 * the class recordings staff linked to the section). Status, progress and content exactly as the API returns them.
 */
export function HomeSections({ kind, home, staff, onChanged }: { kind: 'chapter' | 'session'; home: CourseHome; staff: boolean; onChanged: () => Promise<void> }) {
  const { t, locale } = useLocale();
  const h = t.courseHome;
  // A link to one section (#section-…, from the calendar or an activity) opens at its card once it is on the page.
  useEffect(() => {
    if (window.location.hash.startsWith('#section-')) document.getElementById(window.location.hash.slice(1))?.scrollIntoView();
  }, []);
  const progress = new Map(home.progress?.sections.map((section) => [section.sectionId, section]) ?? []);
  return (
    <section aria-labelledby="sections-heading">
      <h2 id="sections-heading" className="text-xl font-semibold tracking-tight text-brand-600">
        {kind === 'chapter' ? h.chaptersHeading : h.sessionsHeading}
      </h2>
      {home.sections.length === 0 ? (
        <EmptyState className="mt-4" title={t.courses.noSections} description={t.courses.noSectionsDescription} />
      ) : (
        <ol className="mt-4 space-y-4">
          {home.sections.map((section, index) => {
            const mine = progress.get(section.id);
            const completion: Record<string, ActivityProgress> = Object.fromEntries(section.completion.map((entry) => [entry.activityId, entry]));
            const materials = section.activities.filter((activity) => !isWork(activity));
            const work = section.activities.filter(isWork);
            const list = (heading: string, items: Activity[], folders = section.folders) => (
              <div>
                <h4 className="text-sm font-semibold text-slate-800">{heading}</h4>
                <SectionActivities
                  courseId={home.courseId}
                  sectionId={section.id}
                  sectionTitle={section.title}
                  items={items}
                  folders={folders}
                  abilities={READ_ONLY}
                  completion={completion}
                  studentView={staff}
                  dueZone={home.timeZone}
                  label={`${heading}: ${section.title}`}
                  onChanged={onChanged}
                />
              </div>
            );
            return (
              <Card as="li" key={section.id} id={`section-${section.id}`} className="scroll-mt-24 space-y-4" data-home-section={kind} data-section-locked={section.locked ? 'true' : undefined}>
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs font-semibold tracking-wide text-slate-500 uppercase">{kind === 'chapter' ? h.chapter(index + 1) : h.session(index + 1)}</p>
                    <SectionStatus section={section} />
                  </div>
                  <h3 className="mt-1 text-lg font-semibold break-words text-slate-900">{section.title}</h3>
                  {section.summary ? <p className="mt-1 text-sm whitespace-pre-line text-slate-600">{section.summary}</p> : null}
                </div>
                {mine && mine.percent !== null ? <ProgressBar figures={mine} label={t.progress.progressOf(section.title)} compact /> : null}
                {section.locked && mine ? <LockedNotice requiredSections={mine.requiredSections} /> : null}
                {section.studyPack ? <StudyPackOverview courseId={home.courseId} item={section.studyPack} embedded /> : null}
                {materials.length ? list(h.materials, materials) : null}
                {kind === 'session'
                  ? section.classes.map((session) => (
                      <div key={session.eventId} className="text-sm" data-class-recordings={session.number}>
                        <p className="font-medium break-words text-slate-900">{h.classOf(session.number, session.title)}</p>
                        <p className="mb-1 text-xs text-slate-500">{formatEventWhen(session, locale, t.communications.calendar.allDay)}</p>
                        <RecordingLinks recordings={session.recordings} />
                      </div>
                    ))
                  : null}
                {work.length ? list(h.activities, work, []) : null}
                {!section.locked && !section.activities.length && !section.studyPack && !section.classes.length ? <p className="text-sm text-slate-500">{h.empty}</p> : null}
              </Card>
            );
          })}
        </ol>
      )}
    </section>
  );
}

/** The final evaluation of an academic course, in one card at the end (each item also stays in its session). */
export function ClosingCard({ home, staff }: { home: CourseHome; staff: boolean }) {
  const { t, locale } = useLocale();
  const h = t.courseHome;
  const all = home.sections.flatMap((section) => section.activities.map((activity) => ({ activity, section })));
  const items = home.closingActivityIds.flatMap((id) => all.find((entry) => entry.activity.id === id) ?? []);
  if (!items.length) return null;
  return (
    <Card as="section" aria-labelledby="closing-heading" className="space-y-3" data-testid="course-closing">
      <div>
        <h2 id="closing-heading" className="text-lg font-semibold text-brand-600">
          {h.closing}
        </h2>
        <p className="mt-1 text-sm text-slate-600">{h.closingIntro}</p>
      </div>
      <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200">
        {items.map(({ activity, section }) => {
          const done = section.completion.find((entry) => entry.activityId === activity.id);
          const { content } = activity;
          return (
            <li key={activity.id} className="space-y-1 px-4 py-3" data-closing-activity={activity.title}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Link href={lessonHref(home.courseId, activity.id, staff)} className="min-w-0 font-medium break-words text-brand-700 hover:underline">
                  {activity.title}
                </Link>
                {done ? <Badge tone={done.completed ? 'success' : 'neutral'}>{done.completed ? `✓ ${t.progress.completed}` : t.progress.notCompleted}</Badge> : null}
              </div>
              <p className="text-xs text-slate-600">
                {[
                  t.activityType[activity.type],
                  section.title,
                  'totalPoints' in content ? h.points(content.totalPoints) : null,
                  'dueAt' in content ? h.due(formatInZone(content.dueAt, home.timeZone, locale)) : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
              {'rubric' in content && content.rubric.length ? (
                <p className="text-xs text-slate-600">
                  <span className="font-semibold">{h.rubric}:</span> {content.rubric.map((criterion) => `${criterion.title} (${h.points(criterion.maxPoints)})`).join(', ')}
                </p>
              ) : null}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
