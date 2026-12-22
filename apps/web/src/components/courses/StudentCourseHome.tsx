'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { formatInZone } from '@/components/communications/communicationDisplay';
import { CourseHomeAnnouncements } from '@/components/communications/CourseHomeAnnouncements';
import { NextClassInfo } from '@/components/communications/NextClassInfo';
import { lessonHref } from '@/components/content/SectionActivities';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { CourseEmblem } from '@/components/layout/Heritage';
import { ProgressBar } from '@/components/progress/ProgressDisplay';
import { useSession } from '@/components/session/SessionProvider';
import { Alert } from '@/components/ui/Alert';
import { buttonClasses } from '@/components/ui/Button';
import { Breadcrumbs } from '@/components/ui/PageHeader';
import { isApiError } from '@/lib/api/client';
import { api } from '@/lib/api/endpoints';
import type { Course, CourseHome } from '@/lib/api/types';
import { CertificationHome } from './CertificationHome';
import { ClosingCard, HomeSections } from './CourseHomeSections';
import { LocalizedCourseStatusBadge as CourseStatusBadge } from './LocalizedCourseStatusBadge';
import { ProgramTypeBadge } from './ProgramTypeBadge';

/**
 * AP-PROG-02 the student's course home, by program type: tabs for exam preparation (certification) or one card per
 * session (academic). Everything comes from one API response, which is always the student's view; the course team opens
 * the same page as a preview (`staff`), without anyone's progress.
 */
export function StudentCourseHome({ course, staff, tutor, tab }: { course: Course; staff: boolean; tutor: boolean; tab: string | null }) {
  const { t } = useLocale();
  const h = t.courseHome;
  const { handleUnauthorized } = useSession();
  const [home, setHome] = useState<CourseHome | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    try {
      setHome(await api.courseHome(course.id));
      setFailed(false);
    } catch (error) {
      if (isApiError(error, 401)) handleUnauthorized();
      setFailed(true);
    }
  }, [course.id, handleUnauthorized]);
  useEffect(() => {
    void load();
  }, [load]);

  if (failed && !home) {
    return (
      <Alert tone="error">
        {h.loadError}{' '}
        <button type="button" className="font-medium underline" onClick={() => void load()}>
          {t.common.retry}
        </button>
      </Alert>
    );
  }
  if (!home) {
    return (
      <p role="status" className="text-sm text-slate-600">
        {t.courses.loadingCourse}
      </p>
    );
  }
  return (
    <div className="space-y-6" data-course-home={home.programType}>
      <Breadcrumbs label={t.common.breadcrumb} items={[{ label: t.nav.myCourses, href: '/courses' }, { label: course.title }]} />
      {staff ? (
        <Alert tone="info">
          <span className="block">{h.previewNotice}</span>
          <Link href={`/courses/${course.id}`} className="mt-1 inline-block font-semibold text-brand-700 underline">
            {h.previewBack}
          </Link>
        </Alert>
      ) : null}
      <Banner course={course} home={home} staff={staff} />
      {home.programType === 'certification' ? (
        <CertificationHome course={course} home={home} staff={staff} tutor={tutor} tab={tab} onChanged={load} />
      ) : (
        <>
          <CourseHomeAnnouncements courseId={course.id} />
          <HomeSections kind="session" home={home} staff={staff} onChanged={load} />
          <ClosingCard home={home} staff={staff} />
        </>
      )}
    </div>
  );
}

/** AP-STUDY-04: a light banner; navy stays for primary buttons. Academic courses add the next class and next due item. */
function Banner({ course, home, staff }: { course: Course; home: CourseHome; staff: boolean }) {
  const { t, locale } = useLocale();
  const h = t.courseHome;
  const [now] = useState(() => new Date());
  const { progress, nextClass, nextDue } = home;
  const continueAt = progress?.continueAt ?? null;
  return (
    <div className="rounded-2xl bg-white px-5 py-6 shadow-sm ring-1 ring-slate-200 sm:px-8" data-course-banner="light">
      <div className="flex items-start gap-4 sm:gap-5">
        <CourseEmblem code={course.code} className="hidden h-20 w-[4.5rem] sm:block" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <h1 className="text-[1.75rem] leading-tight font-semibold break-words text-brand-700 sm:text-[2.1rem]">{course.title}</h1>
            <div className="flex flex-wrap items-center gap-2">
              <ProgramTypeBadge type={course.programType} />
              <CourseStatusBadge status={course.status} />
            </div>
          </div>
          <p className="mt-1 text-sm text-slate-600">
            {course.code}
            {staff ? '' : ` · ${t.courses.yourRoleLabel(t.roles.student)}`}
          </p>
          {course.description ? <p className="mt-3 max-w-3xl text-slate-700">{course.description}</p> : null}
        </div>
      </div>
      {progress ? (
        <section aria-labelledby="my-progress-heading" className="mt-5 space-y-2 border-t border-slate-200 pt-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 id="my-progress-heading" className="font-semibold text-brand-600">
              {t.progress.yourProgress}
            </h2>
            {continueAt ? (
              <Link href={lessonHref(course.id, continueAt.activityId)} className={buttonClasses({ size: 'sm' })}>
                {t.progress.continueLearning}
                <span className="sr-only">: {continueAt.title}</span>
              </Link>
            ) : null}
          </div>
          <ProgressBar figures={progress} label={t.progress.progressOf(course.title)} />
          {continueAt ? <p className="text-sm text-slate-600">{t.progress.continueWith(continueAt.title)}</p> : null}
          <p className="text-xs text-slate-500">{t.progress.separateFromGrades}</p>
        </section>
      ) : null}
      {home.programType === 'academic' ? (
        <div className="mt-4 grid gap-4 border-t border-slate-200 pt-4 sm:grid-cols-2">
          <section aria-labelledby="home-next-class" className="flex flex-col items-start gap-1.5" data-testid="home-next-class">
            <h2 id="home-next-class" className="text-sm font-semibold text-brand-600">
              {h.nextClass}
            </h2>
            {nextClass ? <NextClassInfo event={nextClass} now={now} /> : <p className="text-sm text-slate-600">{h.noClass}</p>}
          </section>
          <section aria-labelledby="home-next-due" className="flex flex-col items-start gap-1.5" data-testid="home-next-due">
            <h2 id="home-next-due" className="text-sm font-semibold text-brand-600">
              {h.nextDue}
            </h2>
            {nextDue ? (
              <>
                <Link href={lessonHref(course.id, nextDue.activityId, staff)} className="font-medium break-words text-brand-700 hover:underline">
                  {nextDue.title}
                </Link>
                <p className="text-xs text-slate-500">{formatInZone(nextDue.dueAt, home.timeZone, locale)}</p>
              </>
            ) : (
              <p className="text-sm text-slate-600">{h.noDue}</p>
            )}
          </section>
        </div>
      ) : null}
    </div>
  );
}
