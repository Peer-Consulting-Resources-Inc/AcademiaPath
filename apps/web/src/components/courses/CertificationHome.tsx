'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { CourseHomeAnnouncements } from '@/components/communications/CourseHomeAnnouncements';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { studyHref } from '@/components/study/chrome';
import { MockExamView } from '@/components/study/MockExamView';
import { TutorConversation, useTutorConversation } from '@/components/tutor/TutorView';
import { Badge } from '@/components/ui/Badge';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { cn } from '@/lib/cn';
import type { Course, CourseHome } from '@/lib/api/types';
import { CheatSheetTab } from './CheatSheetTab';
import { HomeSections } from './CourseHomeSections';

const TABS = ['overview', 'cheat-sheet', 'chapters', 'mock-exam', 'assistant'] as const;
type Tab = (typeof TABS)[number];
const isTab = (value: string | null): value is Tab => TABS.includes(value as Tab);

/**
 * AP-PROG-02 the exam-prep course home: one row of tabs, each its own address (`?tab=…`), so a tab can be linked,
 * reloaded and opened with the Back button.
 */
export function CertificationHome({ course, home, staff, tutor, tab, onChanged }: { course: Course; home: CourseHome; staff: boolean; tutor: boolean; tab: string | null; onChanged: () => Promise<void> }) {
  const { t } = useLocale();
  const h = t.courseHome;
  const router = useRouter();
  const current: Tab = isTab(tab) ? tab : 'overview';
  const href = (target: Tab) => `/courses/${course.id}?${staff ? 'view=student&' : ''}tab=${target}`;

  // A link to one section (#section-…) without a tab opens Chapters, where the sections are.
  const chapters = href('chapters');
  useEffect(() => {
    if (!isTab(tab) && window.location.hash.startsWith('#section-')) router.replace(`${chapters}${window.location.hash}`);
  }, [tab, chapters, router]);

  const row = useRef<HTMLUListElement>(null);
  useEffect(() => {
    // On phones the row scrolls sideways: keep the open tab in sight without moving the page.
    const list = row.current;
    const active = list?.querySelector<HTMLElement>('[aria-current="page"]');
    if (list && active) list.scrollLeft = active.offsetLeft - (list.clientWidth - active.offsetWidth) / 2;
  }, [current]);

  return (
    <div className="space-y-6">
      <nav aria-label={h.tabsLabel} data-testid="course-home-tabs">
        <ul ref={row} className="relative flex gap-1 overflow-x-auto border-b border-slate-200">
          {TABS.map((entry) => (
            <li key={entry} className="shrink-0">
              <Link
                href={href(entry)}
                scroll={false}
                aria-current={entry === current ? 'page' : undefined}
                className={cn(
                  'inline-flex min-h-11 items-center border-b-2 px-3 text-sm font-semibold whitespace-nowrap transition-colors',
                  entry === current ? 'border-brand-700 text-brand-700' : 'border-transparent text-slate-600 hover:border-slate-300 hover:text-slate-900',
                )}
              >
                {h.tabs[entry]}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      <div data-home-tab={current}>
        {current === 'overview' ? <Overview home={home} staff={staff} /> : null}
        {current === 'cheat-sheet' ? <CheatSheetTab courseId={home.courseId} /> : null}
        {current === 'chapters' ? <HomeSections kind="chapter" home={home} staff={staff} onChanged={onChanged} /> : null}
        {current === 'mock-exam' ? <MockExamTab home={home} /> : null}
        {current === 'assistant' ? <AssistantTab courseId={home.courseId} allowed={tutor} /> : null}
      </div>
    </div>
  );
}

function Overview({ home, staff }: { home: CourseHome; staff: boolean }) {
  const { t } = useLocale();
  const h = t.courseHome;
  const { examFacts: facts, tackle, confusedPairs } = home;
  const source = (activityId: string, sectionId: string, title: string) => (
    <Link href={studyHref(home.courseId, activityId, 'read', `?section=${encodeURIComponent(sectionId)}`)} className="text-sm font-semibold text-brand-700 hover:underline">
      {h.readSection}
      <span className="sr-only">: {title}</span>
    </Link>
  );
  return (
    <div className="space-y-6">
      {facts ? (
        <section aria-labelledby="exam-facts-heading" data-testid="exam-facts">
          <h2 id="exam-facts-heading" className="text-xl font-semibold tracking-tight text-brand-600">
            {h.factsHeading}
          </h2>
          <dl className="mt-3 grid grid-cols-2 gap-3 lg:grid-cols-4">
            {(
              [
                ['questionCount', h.questions, String(facts.questionCount)],
                ['timeLimitMinutes', h.minutes, String(facts.timeLimitMinutes)],
                ['passPercent', h.passMark, h.percent(facts.passPercent)],
                ['answersPerQuestion', h.answers, String(facts.answersPerQuestion)],
              ] as const
            ).map(([key, label, value]) => (
              <Card key={key} className="flex flex-col-reverse justify-end gap-1" data-exam-fact={key}>
                <dt className="text-sm text-slate-600">{label}</dt>
                <dd className="text-3xl leading-none font-bold text-brand-700">{value}</dd>
              </Card>
            ))}
          </dl>
        </section>
      ) : staff ? (
        <p className="text-sm text-slate-600">{h.factsMissing}</p>
      ) : null}
      {tackle.length ? (
        <Disclosure title={h.tackle} testId="tackle">
          <ul className="space-y-4">
            {tackle.map((entry) => (
              <li key={`${entry.activityId}-${entry.sectionId}`} className="space-y-2">
                <h3 lang={entry.language} className="font-semibold break-words text-slate-900">
                  {entry.title}
                </h3>
                <ul lang={entry.language} className="list-disc space-y-1 pl-5 text-slate-800">
                  {entry.items.map((item, index) => (
                    <li key={index}>{item}</li>
                  ))}
                </ul>
                {source(entry.activityId, entry.sectionId, entry.title)}
              </li>
            ))}
          </ul>
        </Disclosure>
      ) : null}
      {confusedPairs.length ? (
        <Disclosure title={h.pairs} testId="confused-pairs">
          <ul className="space-y-4">
            {confusedPairs.map((pair) => {
              const title = pair.items.map((item) => item.title).join(' / ');
              return (
                <li key={`${pair.activityId}-${pair.id}`} className="space-y-2">
                  <dl lang={pair.language} className="grid gap-3 sm:grid-cols-2">
                    {pair.items.map((item) => (
                      <div key={item.title} className="rounded-lg bg-slate-50 p-3 ring-1 ring-slate-200">
                        <dt className="font-semibold break-words text-slate-900">{item.title}</dt>
                        <dd className="mt-1 text-sm text-slate-700">{item.text}</dd>
                      </div>
                    ))}
                  </dl>
                  {source(pair.activityId, pair.sectionId, title)}
                </li>
              );
            })}
          </ul>
        </Disclosure>
      ) : null}
      <CourseHomeAnnouncements courseId={home.courseId} />
    </div>
  );
}

/** A section that is closed until the student opens it. */
function Disclosure({ title, testId, children }: { title: string; testId: string; children: ReactNode }) {
  return (
    <Card padding="none">
      <details data-testid={testId}>
        <summary className="cursor-pointer px-5 py-4">
          <h2 className="inline text-lg font-semibold">{title}</h2>
        </summary>
        <div className="border-t border-slate-200 px-5 py-4">{children}</div>
      </details>
    </Card>
  );
}

/** The existing mock exam (AP-STUDY-03) of the course's approved study packs; with several, the student picks one. */
function MockExamTab({ home }: { home: CourseHome }) {
  const { t } = useLocale();
  const h = t.courseHome;
  const packs = home.sections.flatMap((section) => section.studyPack ?? []);
  const [chosen, setChosen] = useState<string | null>(null);
  const activityId = chosen ?? home.examFacts?.mockExam?.activityId ?? packs[0]?.activityId;
  if (!activityId) return <EmptyState titleAs="h2" title={h.tabs['mock-exam']} description={h.mockEmpty} />;
  return (
    <div className="space-y-4">
      {packs.length > 1 ? (
        <label className="block max-w-xl text-sm font-medium text-slate-800">
          {h.mockChoose}
          <select value={activityId} onChange={(event) => setChosen(event.target.value)} className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-sm">
            {packs.map((pack) => (
              <option key={pack.activityId} value={pack.activityId}>
                {pack.title}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <MockExamView key={activityId} courseId={home.courseId} activityId={activityId} embedded />
    </div>
  );
}

/** The guided study assistant (rule-based, no generative AI), for the whole course and labelled as on its own page. */
function AssistantTab({ courseId, allowed }: { courseId: string; allowed: boolean }) {
  const { t } = useLocale();
  const noop = useCallback(() => undefined, []);
  const conversation = useTutorConversation({ courseId, allowed, lessonId: null, onLessonUnavailable: noop });
  if (!allowed) return <EmptyState titleAs="h2" title={t.tutor.heading} description={t.tutor.unavailable} />;
  return (
    <div className="space-y-4" data-testid="course-assistant">
      <div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-xl font-semibold tracking-tight text-brand-600">{t.tutor.heading}</h2>
          <Badge tone="warning" wrap>
            {t.tutor.badge}
          </Badge>
        </div>
        <p className="mt-2 max-w-3xl text-sm text-slate-600">{t.tutor.note}</p>
      </div>
      <TutorConversation courseId={courseId} conversation={conversation} />
    </div>
  );
}
