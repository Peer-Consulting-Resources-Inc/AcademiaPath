'use client';

import Link from 'next/link';
import type { ReactNode } from 'react';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { useStudentView } from '@/components/layout/studentPreview';
import { useCourseStudyHref, useStudyHref } from '@/components/study/chrome';
import { continueHref } from '@/components/study/CourseStudyPacks';
import { courseModules, isRead, percentOf, type CourseModule } from '@/components/study/courseModules';
import { Badge } from '@/components/ui/Badge';
import { buttonClasses } from '@/components/ui/Button';
import { cn } from '@/lib/cn';
import type { CourseHome } from '@/lib/api/types';

/** The modules a course home lists: its sections' published study packs, in course order. */
export const homeModules = (home: CourseHome): CourseModule[] => courseModules(home.sections.flatMap((section) => section.studyPack ?? []));

/** A reading progress bar with its figures in words for screen readers. */
function ReadingBar({ percent, label, text, className }: { percent: number; label: string; text: string; className?: string }) {
  return (
    <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-valuetext={text} className={cn('h-2.5 overflow-hidden rounded-full bg-parchment ring-1 ring-slate-200/70 ring-inset', className)}>
      <div className={cn('h-full rounded-full', percent === 100 ? 'bg-emerald-600' : 'bg-brand-600')} style={{ width: `${percent}%` }} />
    </div>
  );
}

/**
 * AP-REBUILD-01 C1: the study part of a course home: the module to continue with, then the steps of studying a course
 * (Content, Practice, Study assistant, Exam). A step without anything behind it is left out; the study assistant, which
 * is rule-based, is always there for those who may use it. Every figure is the API's.
 */
export function CourseStudy({ home, tutor }: { home: CourseHome; tutor: boolean }) {
  const { t } = useLocale();
  const s = t.courseHome.study;
  const studentView = useStudentView();
  const pageHref = useCourseStudyHref();
  const { study, courseId } = home;
  if (!study) return null;
  const tabHref = (tab: string) => `/courses/${courseId}?${studentView ? 'view=student&' : ''}tab=${tab}`;
  const certification = home.programType === 'certification';
  const steps: Array<{ key: string; href: string; title: string; text: string; badge?: string; icon: ReactNode }> = [
    { key: 'content', href: pageHref(courseId, 'content'), title: s.content, text: s.contentText(study.doneCount, study.moduleCount), icon: <path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H12v16H6.5A2.5 2.5 0 0 0 4 21.5v-16Zm16 0A2.5 2.5 0 0 0 17.5 3H12v16h5.5a2.5 2.5 0 0 1 2.5 2.5v-16Z" /> },
    ...(study.practice.moduleCount
      ? [{ key: 'practice', href: pageHref(courseId, 'practice'), title: s.practice, text: s.practiceText(study.practice.moduleCount), icon: <path d="M9 4h6v3H9V4ZM7 5.5H5V21h14V5.5h-2M8.5 14l2.5 2.5 4.5-5" /> }]
      : []),
    ...(tutor
      ? [
          {
            key: 'assistant',
            href: certification ? tabHref('assistant') : `/courses/${courseId}/tutor${studentView ? '?view=student' : ''}`,
            title: s.assistant,
            text: s.assistantText,
            badge: s.ruleBased,
            icon: <path d="M4 5h16v11h-8l-4.5 4v-4H4V5Zm4.5 4h7M8.5 12.5H13" />,
          },
        ]
      : []),
    ...(study.exam
      ? [
          {
            key: 'exam',
            href: certification ? tabHref('mock-exam') : pageHref(courseId, 'exam'),
            title: s.exam,
            text: s.examText(study.exam.questionCount, study.exam.timeLimitMinutes, study.exam.modules),
            icon: <path d="M12 21a8 8 0 1 0 0-16 8 8 0 0 0 0 16Zm0-12v4l2.5 2M9.5 2.5h5" />,
          },
        ]
      : []),
  ];
  return (
    <div className="space-y-8">
      <CurrentModule home={home} />
      <section aria-labelledby="study-steps-heading">
        <h2 id="study-steps-heading" className="text-xl font-semibold tracking-tight text-brand-600">
          {s.stepsHeading}
        </h2>
        <ol className={cn('mt-4 grid gap-4 sm:grid-cols-2', steps.length === 4 ? 'xl:grid-cols-4' : steps.length === 3 && 'lg:grid-cols-3')} data-testid="study-steps">
          {steps.map((step, index) => (
            <li key={step.key} data-step={step.key}>
              <Link href={step.href} className="group flex h-full gap-4 sm:flex-col rounded-2xl border border-slate-200 bg-white p-5 shadow-panel transition-colors hover:border-brand-700">
                <span aria-hidden="true" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-700">
                  <svg viewBox="0 0 24 24" className="h-6 w-6 fill-none stroke-current stroke-[1.75]" strokeLinecap="round" strokeLinejoin="round">
                    {step.icon}
                  </svg>
                </span>
                <span className="min-w-0 space-y-1">
                  <span className="eyebrow block text-slate-500">{s.step(index + 1)}</span>
                  <span className="block text-lg leading-snug font-semibold text-brand-600 group-hover:text-brand-700">{step.title}</span>
                  <span className="block text-sm text-slate-600">{step.text}</span>
                  {step.badge ? (
                    <Badge tone="warning" wrap>
                      {step.badge}
                    </Badge>
                  ) : null}
                </span>
              </Link>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}

function CurrentModule({ home }: { home: CourseHome }) {
  const { t } = useLocale();
  const s = t.courseHome.study;
  const r = t.studyPacks.reader;
  const studyHref = useStudyHref();
  const contentHref = useCourseStudyHref()(home.courseId, 'content');
  const study = home.study!;
  const { current } = study;
  if (!current) {
    return (
      <section aria-labelledby="current-module-heading" className="rounded-2xl border border-emerald-200 bg-white p-6 shadow-panel sm:p-8" data-testid="current-module">
        <h2 id="current-module-heading" className="text-2xl leading-tight font-bold text-brand-600">
          ✓ {s.allRead}
        </h2>
        <p className="mt-2 text-slate-700">{s.allReadHint}</p>
        <Link href={contentHref} className={buttonClasses({ className: 'mt-5' })}>
          {r.courseContent}
        </Link>
      </section>
    );
  }
  const shown = homeModules(home).find((entry) => entry.activityId === current.activityId);
  const number = shown ? shown.number : current.number;
  const title = shown?.name ?? current.title;
  const percent = percentOf(current.readCount, current.sectionCount);
  const next = current.nextSection;
  return (
    <section aria-labelledby="current-module-heading" className="rounded-2xl border border-slate-200 border-l-4 border-l-brand-600 bg-white p-6 shadow-panel sm:p-8" data-testid="current-module">
      <div className="flex flex-col gap-6 lg:flex-row lg:items-center lg:justify-between lg:gap-10">
        <div className="min-w-0 flex-1 space-y-4">
          <div>
            <p className="eyebrow text-slate-500">
              {s.currentModule}
              {number !== null ? ` · ${r.moduleNumber(number)}` : ''}
            </p>
            <h2 id="current-module-heading" lang={current.language} className="mt-2 text-2xl leading-tight font-bold break-words text-brand-600 sm:text-[1.75rem]">
              {title}
            </h2>
          </div>
          <div className="max-w-xl space-y-2">
            <ReadingBar percent={percent} label={s.progressOf(title)} text={`${r.sectionsRead(current.readCount, current.sectionCount)} (${r.percentRead(percent)})`} />
            <p className="flex flex-wrap justify-between gap-x-4 text-sm text-slate-600">
              <span>{r.sectionsRead(current.readCount, current.sectionCount)}</span>
              <span>{s.timeLeft(current.remainingMinutes)}</span>
            </p>
          </div>
          {next ? (
            <p className="text-slate-800">
              <span className="text-sm text-slate-600">{s.nextSection}: </span>
              <span lang={next.title ? current.language : undefined} className="font-semibold break-words" data-testid="next-section">
                {next.title ?? r.untitledSection}
              </span>
            </p>
          ) : null}
        </div>
        <Link
          href={studyHref(home.courseId, current.activityId, 'read', current.started && next ? `?section=${encodeURIComponent(next.id)}` : '?module=m1')}
          className={buttonClasses({ size: 'lg', className: 'w-full shrink-0 lg:w-auto' })}
          data-testid="continue-learning"
        >
          {current.started ? s.continue : s.start}
          <span aria-hidden="true">→</span>
        </Link>
      </div>
    </section>
  );
}

/** The course's modules in order, with each one's reading progress and Start/Continue (the content page). */
export function ModuleList({ home }: { home: CourseHome }) {
  const { t } = useLocale();
  const s = t.courseHome.study;
  const r = t.studyPacks.reader;
  const studyHref = useStudyHref();
  const modules = homeModules(home);
  return (
    <ol className="space-y-4" data-testid="module-list">
      {modules.map((entry) => {
        const { module, item, number, name, language } = entry;
        const done = isRead(module);
        const current = home.study?.current?.activityId === entry.activityId;
        const percent = percentOf(module.readCount, module.sectionCount);
        return (
          <li key={entry.activityId} className={cn('rounded-2xl border bg-white p-5 shadow-panel sm:p-6', current ? 'border-brand-600 ring-1 ring-brand-600' : 'border-slate-200')} data-module-row={entry.activityId}>
            <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:gap-6">
              <div className="flex min-w-0 flex-1 gap-4">
                <span aria-hidden="true" className={cn('flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-lg font-bold tabular-nums', done ? 'bg-emerald-600 text-white' : 'bg-brand-50 text-brand-600')}>
                  {done ? '✓' : (number ?? '•')}
                </span>
                <div className="min-w-0 flex-1 space-y-2.5">
                  <div>
                    <p className="flex flex-wrap items-center gap-2">
                      <span className="eyebrow text-slate-500">{number !== null ? r.moduleNumber(number) : t.studyPacks.module}</span>
                      {current ? <Badge tone="brand">{s.currentModule}</Badge> : null}
                      {done ? <Badge tone="success">{s.moduleDone}</Badge> : null}
                    </p>
                    <h2 lang={language} className="mt-1 text-lg leading-snug font-semibold break-words text-brand-600 sm:text-xl">
                      {name}
                    </h2>
                  </div>
                  <ReadingBar percent={percent} label={s.progressOf(name)} text={`${r.sectionsRead(module.readCount, module.sectionCount)} (${r.percentRead(percent)})`} className="h-2 max-w-md" />
                  <p className="flex flex-wrap gap-x-4 text-sm text-slate-600">
                    <span>{r.sectionsRead(module.readCount, module.sectionCount)}</span>
                    <span>{done ? r.minutes(module.readingMinutes) : s.timeLeft(module.remainingMinutes)}</span>
                  </p>
                </div>
              </div>
              <Link
                href={done || !item.started ? studyHref(home.courseId, entry.activityId, 'read', '?module=m1') : continueHref(home.courseId, item, studyHref)}
                className={buttonClasses({ variant: current ? 'primary' : 'secondary', className: 'shrink-0 sm:min-w-32' })}
              >
                {done ? s.moduleReview : item.started ? s.moduleContinue : s.moduleStart}
                <span className="sr-only">: {name}</span>
              </Link>
            </div>
          </li>
        );
      })}
    </ol>
  );
}
