'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { useStudentView } from '@/components/layout/studentPreview';
import { RequireAuth } from '@/components/session/RequireAuth';
import { useSession } from '@/components/session/SessionProvider';
import { useStudyHref } from '@/components/study/chrome';
import { STATE_TONES } from '@/components/study/CourseStudyPacks';
import { percentOf } from '@/components/study/courseModules';
import { MockExamView } from '@/components/study/MockExamView';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { buttonClasses } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { PageHeader } from '@/components/ui/PageHeader';
import { isApiError } from '@/lib/api/client';
import { api } from '@/lib/api/endpoints';
import type { Course, CourseHome } from '@/lib/api/types';
import { homeModules, ModuleList } from './CourseStudy';

type Page = 'content' | 'practice' | 'exam';
type State = { status: 'loading' | 'missing' | 'error' } | { status: 'ready'; course: Course; home: CourseHome };

/**
 * AP-REBUILD-01 C1: the pages behind the steps of a course home: its content (every module with progress), practice by
 * module, and the mock exam. They show the student's view to everyone; the course team opens them as a preview.
 */
export function CourseStudyPage({ courseId, page }: { courseId: string; page: Page }) {
  return <RequireAuth>{() => <StudyPageContent courseId={courseId} page={page} />}</RequireAuth>;
}

function StudyPageContent({ courseId, page }: { courseId: string; page: Page }) {
  const { t } = useLocale();
  const s = t.courseHome.study;
  const studentView = useStudentView();
  const { handleUnauthorized } = useSession();
  const [state, setState] = useState<State>({ status: 'loading' });
  const load = useCallback(async () => {
    try {
      const [course, home] = await Promise.all([api.getCourse(courseId), api.courseHome(courseId)]);
      setState({ status: 'ready', course, home });
    } catch (error) {
      if (isApiError(error, 401)) handleUnauthorized();
      setState({ status: isApiError(error, 404) || isApiError(error, 400) ? 'missing' : 'error' });
    }
  }, [courseId, handleUnauthorized]);
  useEffect(() => {
    void load();
  }, [load]);

  if (state.status === 'loading') {
    return (
      <p role="status" className="text-sm text-slate-600">
        {t.courses.loadingCourse}
      </p>
    );
  }
  if (state.status !== 'ready') {
    return state.status === 'missing' ? (
      <EmptyState titleAs="h1" title={t.courses.notAvailableTitle} description={t.courses.notAvailableDescription} />
    ) : (
      <Alert tone="error">
        {t.courseHome.loadError}{' '}
        <button type="button" className="font-medium underline" onClick={() => void load()}>
          {t.common.retry}
        </button>
      </Alert>
    );
  }
  const { course, home } = state;
  const heading = { content: t.studyPacks.reader.courseContent, practice: s.practice, exam: s.exam }[page];
  const intro = { content: s.contentIntro, practice: t.studyPacks.practice.intro, exam: s.examIntro }[page];
  return (
    <div className="mx-auto max-w-[960px] space-y-8" data-study-page={page}>
      <PageHeader
        breadcrumbLabel={t.common.breadcrumb}
        breadcrumbs={[{ label: t.nav.myCourses, href: '/courses' }, { label: course.title, href: `/courses/${courseId}${studentView ? '?view=student' : ''}` }, { label: heading }]}
        title={heading}
        description={intro}
      />
      {page === 'content' ? <Content home={home} /> : page === 'practice' ? <PracticeModules home={home} /> : <CourseExam home={home} />}
    </div>
  );
}

function Content({ home }: { home: CourseHome }) {
  const { t } = useLocale();
  const s = t.courseHome.study;
  const { study } = home;
  if (!study) return <EmptyState titleAs="h2" title={s.content} description={s.contentEmpty} />;
  const percent = percentOf(study.readCount, study.sectionCount);
  const text = s.overallText(study.doneCount, study.moduleCount, study.readCount, study.sectionCount);
  const locked = home.sections.filter((section) => section.locked);
  return (
    <div className="space-y-6">
      <section aria-labelledby="overall-heading" className="rounded-2xl border border-slate-200 bg-white p-5 shadow-panel sm:p-6" data-testid="overall-progress">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h2 id="overall-heading" className="font-semibold text-brand-600">
            {s.overall}
          </h2>
          <p className="text-2xl font-bold text-brand-600 tabular-nums">{t.studyPacks.percent(percent)}</p>
        </div>
        <div role="progressbar" aria-labelledby="overall-heading" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-valuetext={text} className="mt-3 h-3 overflow-hidden rounded-full bg-parchment ring-1 ring-slate-200/70 ring-inset">
          <div className={`h-full rounded-full ${percent === 100 ? 'bg-emerald-600' : 'bg-brand-600'}`} style={{ width: `${percent}%` }} />
        </div>
        <p className="mt-2 text-sm text-slate-600">{text}</p>
      </section>
      <ModuleList home={home} />
      {locked.length ? <p className="text-sm text-slate-600">🔒 {s.locked(locked.map((section) => section.title).join(' · '))}</p> : null}
    </div>
  );
}

/** Practice, first step: the modules with questions, the student's state and best score, and how many are asked. */
function PracticeModules({ home }: { home: CourseHome }) {
  const { t } = useLocale();
  const p = t.studyPacks.practice;
  const studyHref = useStudyHref();
  const modules = homeModules(home).filter((entry) => entry.module.practiceQuestionCount > 0);
  if (!modules.length) return <EmptyState titleAs="h2" title={p.heading} description={p.none} />;
  return (
    <>
      <ol className="grid gap-4 sm:grid-cols-2" data-testid="practice-modules">
        {modules.map(({ activityId, language, module, number, name }) => (
          <li key={activityId} className="flex flex-col gap-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-panel sm:p-6" data-practice-module={activityId}>
            <div className="space-y-2">
              <p className="eyebrow text-slate-500">{number !== null ? t.studyPacks.reader.moduleNumber(number) : t.studyPacks.module}</p>
              <h2 lang={language} className="text-lg leading-snug font-semibold break-words text-brand-600">
                {name}
              </h2>
              <p className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm text-slate-600">
                <span>{p.questions(module.practiceQuestionCount)}</span>
                <Badge tone={STATE_TONES[module.state]}>{t.studyPacks.states[module.state]}</Badge>
                {module.bestPracticePercent !== null ? <span>{p.best(module.bestPracticePercent)}</span> : null}
              </p>
            </div>
            <Link href={studyHref(home.courseId, activityId, 'practice', '?module=m1')} className={buttonClasses({ className: 'mt-auto self-start' })}>
              {p.start}
              <span className="sr-only">: {name}</span>
            </Link>
          </li>
        ))}
      </ol>
      <p className="text-xs text-slate-500">{t.studyPacks.ungraded}</p>
    </>
  );
}

/** The course's mock exam, which draws on every module with questions (AP-STUDY-03), on the course home's tab and on its own page. */
export function CourseExam({ home }: { home: CourseHome }) {
  const { t } = useLocale();
  const activityId = home.study?.exam?.activityId;
  if (!activityId) return <EmptyState titleAs="h2" title={t.courseHome.tabs['mock-exam']} description={t.courseHome.mockEmpty} />;
  return <MockExamView courseId={home.courseId} activityId={activityId} embedded />;
}
