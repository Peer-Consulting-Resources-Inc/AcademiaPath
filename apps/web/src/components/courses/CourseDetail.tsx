'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { contentAbilities, lessonHref } from '@/components/content/contentDisplay';
import { useContentReview } from '@/components/content/useContentReview';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { QualityCheck } from '@/components/quality/QualityCheck';
import { DocumentLibrary } from '@/components/documents/DocumentLibrary';
import { RequireAuth } from '@/components/session/RequireAuth';
import { useSession } from '@/components/session/SessionProvider';
import { Alert } from '@/components/ui/Alert';
import { buttonClasses } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { Breadcrumbs } from '@/components/ui/PageHeader';
import { CourseEmblem, HeritageBanner } from '@/components/layout/Heritage';
import { isApiError } from '@/lib/api/client';
import { api } from '@/lib/api/endpoints';
import type { Activity, Course, CurrentUser, ModuleDocumentItem, ResourceFolder, Section, StudyPackInReviewList } from '@/lib/api/types';
import { LocalizedCourseStatusBadge as CourseStatusBadge } from '@/components/courses/LocalizedCourseStatusBadge';
import { CourseArchiveButton, CourseExportButton, menuRowClass, type CourseActionTone } from '@/components/courses/CourseExportButton';
import { CourseActionsMenu } from '@/components/courses/CourseActionsMenu';
import { SyllabusStructure } from '@/components/syllabus/SyllabusStructure';
import { CourseContentCopy } from '@/components/courses/CourseContentCopy';
import { CourseStudyRebuild } from '@/components/courses/CourseStudyRebuild';
import { ProgramTypeBadge } from '@/components/courses/ProgramTypeBadge';
import { CourseHomeAnnouncements } from '@/components/communications/CourseHomeAnnouncements';
import { CourseSectionCard } from './CourseSectionCard';
import { ExamFactsCard } from './ExamFactsCard';
import { ReadyToPublish } from './ReadyToPublish';
import { StudentCourseHome } from './StudentCourseHome';

/** Upper bound on pages fetched per list (100 items per page). */
const MAX_PAGES = 10;
/** AP-STUDY-04: course actions shown on the staff banner before "More". */
const BANNER_ACTIONS = 3;
type CourseAction = { key: string; render: (tone: CourseActionTone, first: boolean) => ReactNode };

type ActivitiesBySection = Record<string, Activity[]>;
type FoldersBySection = Record<string, ResourceFolder[]>;
/** What fills the sections: read together, and again after every change. */
type SectionContents = { activities: ActivitiesBySection; folders: FoldersBySection; moduleDocuments: ModuleDocumentItem[] };

type DetailState =
  | { status: 'loading' }
  | { status: 'not-found' }
  | { status: 'error' }
  | { status: 'student'; course: Course }
  | ({ status: 'ready'; course: Course; sections: Section[] } & SectionContents);

async function loadAll<T>(fetchPage: (cursor: string | null) => Promise<{ items: T[]; nextCursor: string | null }>): Promise<T[]> {
  const items: T[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const result = await fetchPage(cursor);
    items.push(...result.items);
    cursor = result.nextCursor;
    if (!cursor) break;
  }
  return items;
}

/** Activities per section, working copies included (the API decides what this person may see). */
async function loadActivities(courseId: string, sections: Section[]): Promise<ActivitiesBySection> {
  const lists = await Promise.all(sections.map((section) => loadAll((cursor) => api.listActivities(courseId, section.id, { limit: 100, cursor }))));
  return Object.fromEntries(sections.map((section, index) => [section.id, lists[index] ?? []]));
}

/** Resource folders per section. */
async function loadFolders(courseId: string, sections: Section[]): Promise<FoldersBySection> {
  const lists = await Promise.all(sections.map((section) => api.listResourceFolders(courseId, section.id).then((list) => list.items)));
  return Object.fromEntries(sections.map((section, index) => [section.id, lists[index] ?? []]));
}

async function loadContents(courseId: string, sections: Section[]): Promise<SectionContents> {
  const [activities, folders, moduleDocuments] = await Promise.all([loadActivities(courseId, sections), loadFolders(courseId, sections), api.moduleDocuments(courseId)]);
  return { activities, folders, moduleDocuments: moduleDocuments.items };
}

/**
 * The course page. Students get the course home for the course's program type (AP-PROG-02); the course team gets its
 * working page below, and the student's page as a preview (`?view=student`).
 */
export function CourseDetail({ courseId, studentView, tab }: { courseId: string; studentView: boolean; tab: string | null }) {
  return <RequireAuth>{(user) => <CourseDetailContent courseId={courseId} user={user} studentView={studentView} tab={tab} />}</RequireAuth>;
}

function CourseDetailContent({ courseId, user, studentView, tab }: { courseId: string; user: CurrentUser; studentView: boolean; tab: string | null }) {
  const { handleUnauthorized } = useSession();
  const { t } = useLocale();
  const [state, setState] = useState<DetailState>({ status: 'loading' });
  const { systemRole } = user;

  const load = useCallback(async () => {
    setState({ status: 'loading' });
    try {
      const course = await api.getCourse(courseId);
      if (studentView || !contentAbilities({ systemRole }, course.viewerRole).viewUnapproved) return setState({ status: 'student', course });
      const sections = await loadAll((cursor) => api.listSections(courseId, { limit: 100, cursor }));
      setState({ status: 'ready', course, sections, ...(await loadContents(courseId, sections)) });
    } catch (error) {
      if (isApiError(error, 401)) handleUnauthorized();
      // The API answers 404 both for missing courses and for courses this user may not access.
      else if (isApiError(error, 404) || isApiError(error, 400)) setState({ status: 'not-found' });
      else setState({ status: 'error' });
    }
  }, [courseId, systemRole, studentView, handleUnauthorized]);

  useEffect(() => {
    void load();
  }, [load]);

  const refreshActivities = useCallback(async () => {
    if (state.status !== 'ready') return;
    try {
      setState({ ...state, ...(await loadContents(courseId, state.sections)) });
    } catch (error) {
      if (isApiError(error, 401)) handleUnauthorized();
    }
  }, [courseId, state, handleUnauthorized]);

  /** AP-SETUP-01: sections added from a syllabus appear without reloading the page (the confirmation stays visible). */
  const refreshSections = useCallback(async () => {
    if (state.status !== 'ready') return;
    try {
      const sections = await loadAll((cursor) => api.listSections(courseId, { limit: 100, cursor }));
      setState({ ...state, sections, ...(await loadContents(courseId, sections)) });
    } catch (error) {
      if (isApiError(error, 401)) handleUnauthorized();
    }
  }, [courseId, state, handleUnauthorized]);

  // AP-STUDY-07B: study packs waiting for review, for reviewers (shown with the content waiting for review).
  const [packsInReview, setPacksInReview] = useState<StudyPackInReviewList['items']>([]);
  const reviewOn = useContentReview(state.status === 'ready' && contentAbilities(user, state.course.viewerRole).viewUnapproved);
  const canReview = reviewOn === true && state.status === 'ready' && contentAbilities(user, state.course.viewerRole).review;
  useEffect(() => {
    if (!canReview) return;
    let active = true;
    api.studyPacksInReview(courseId).then(
      (list) => active && setPacksInReview(list.items),
      (error: unknown) => {
        if (isApiError(error, 401)) handleUnauthorized();
      },
    );
    return () => {
      active = false;
    };
  }, [canReview, courseId, handleUnauthorized]);

  // AP-SCORM-02: packages can be added only while an administrator has them turned on.
  const [scormAvailable, setScormAvailable] = useState(false);
  const canEdit = state.status === 'ready' && contentAbilities(user, state.course.viewerRole).edit;
  useEffect(() => {
    if (!canEdit) return;
    let active = true;
    api.scormAvailability().then(
      ({ available }) => active && setScormAvailable(available),
      (error: unknown) => {
        if (isApiError(error, 401)) handleUnauthorized();
      },
    );
    return () => {
      active = false;
    };
  }, [canEdit, handleUnauthorized]);

  // AP-REBUILD-01: a file dropped next to a section card would otherwise replace this page with the file.
  useEffect(() => {
    if (!canEdit) return;
    const ignore = (event: DragEvent) => {
      if (event.dataTransfer?.types.includes('Files')) event.preventDefault();
    };
    window.addEventListener('dragover', ignore);
    window.addEventListener('drop', ignore);
    return () => {
      window.removeEventListener('dragover', ignore);
      window.removeEventListener('drop', ignore);
    };
  }, [canEdit]);

  const backLink = (
    <Link href="/dashboard" className={buttonClasses({ variant: 'secondary', size: 'sm' })}>
      {t.courses.backToDashboard}
    </Link>
  );

  if (state.status === 'loading') {
    return (
      <p role="status" className="text-sm text-slate-600">
        {t.courses.loadingCourse}
      </p>
    );
  }
  if (state.status === 'not-found') {
    return <EmptyState titleAs="h1" title={t.courses.notAvailableTitle} description={t.courses.notAvailableDescription} action={backLink} />;
  }
  if (state.status === 'error') {
    return (
      <Alert tone="error">
        {t.courses.loadErrorCourse}{' '}
        <button type="button" className="font-medium underline" onClick={() => void load()}>
          {t.common.retry}
        </button>
      </Alert>
    );
  }

  if (state.status === 'student') {
    const abilities = contentAbilities(user, state.course.viewerRole);
    return <StudentCourseHome course={state.course} staff={abilities.viewUnapproved} tutor={abilities.tutor} tab={tab} />;
  }

  const { course, sections, activities, folders, moduleDocuments } = state;
  const abilities = contentAbilities(user, course.viewerRole);
  const waitingForReview = canReview
    ? sections.flatMap((section) =>
        (activities[section.id] ?? [])
          .filter((activity) => activity.review?.status === 'submitted')
          .map((activity) => ({ activity, section })),
      )
    : [];

  // AP-STUDY-04: staff see at most three course actions on the banner; the rest are under "More".
  const link = (key: string, href: string, label: string): CourseAction => ({
    key,
    render: (tone, first) =>
      tone === 'menu' ? (
        <Link href={href} className={menuRowClass}>
          {label}
        </Link>
      ) : (
        <Link href={href} className={buttonClasses({ variant: first ? 'light' : 'inverse', size: 'sm' })}>
          {label}
        </Link>
      ),
  });
  const actions: CourseAction[] = [
    ...(abilities.viewGrades ? [link('grades', `/courses/${course.id}/grades`, t.nav.gradebook)] : []),
    ...(abilities.viewProgress ? [link('progress', `/courses/${course.id}/progress`, t.progress.studentProgress)] : []),
    ...(abilities.emailStudents ? [link('email', `/courses/${course.id}/email`, t.courseEmail.action)] : []),
    ...(abilities.tutor ? [link('tutor', `/courses/${course.id}/tutor`, t.nav.studyAssistant)] : []),
    ...(abilities.exportContent
      ? [
          { key: 'export', render: (tone: CourseActionTone) => <CourseExportButton courseId={course.id} tone={tone} /> },
          { key: 'archive', render: (tone: CourseActionTone) => <CourseArchiveButton courseId={course.id} tone={tone} /> },
        ]
      : []),
  ];
  const shown = actions.length > BANNER_ACTIONS ? actions.slice(0, BANNER_ACTIONS) : actions;
  const more = actions.length > BANNER_ACTIONS ? actions.slice(BANNER_ACTIONS) : [];

  return (
    <div className="space-y-8">
      <div>
        <Breadcrumbs label={t.common.breadcrumb} items={[{ label: t.nav.myCourses, href: '/courses' }, { label: course.title }]} />
        <HeritageBanner compact className="mt-4">
          <div className="flex items-start gap-4 sm:gap-5">
            <CourseEmblem code={course.code} className="hidden h-20 w-[4.5rem] ring-gold-400/50 sm:block" />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <h1 className="text-[1.75rem] leading-tight font-semibold break-words text-ivory sm:text-[2.1rem]">{course.title}</h1>
                <div className="flex flex-wrap items-center gap-2">
                  <ProgramTypeBadge type={course.programType} />
                  <CourseStatusBadge status={course.status} />
                </div>
              </div>
              <p className="mt-1 text-sm text-gold-200">
                {course.code}
                {course.viewerRole ? ` · ${t.courses.yourRoleLabel(t.roles[course.viewerRole])}` : ''}
              </p>
              {course.description ? <p className="mt-3 max-w-3xl text-ivory/90">{course.description}</p> : null}
              {actions.length ? (
                <div className="mt-4 flex flex-wrap items-start gap-3" data-course-actions>
                  {shown.map((action) => (
                    <span key={action.key} className="contents">
                      {action.render('banner', action === shown[0])}
                    </span>
                  ))}
                  {more.length ? (
                    <CourseActionsMenu>
                      {more.map((action) => (
                        <li key={action.key}>{action.render('menu', false)}</li>
                      ))}
                    </CourseActionsMenu>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>
        </HeritageBanner>
        <div className="mt-3 flex flex-wrap justify-end gap-2">
          {/* AP-UX-01: enrolling its people is the next step after an administrator opens a course. */}
          {user.systemRole === 'administrator' ? (
            <Link href={`/admin/courses/${course.id}`} className={buttonClasses({ variant: 'secondary', size: 'sm' })}>
              {t.setup.hierarchy.enrollments}
            </Link>
          ) : null}
          <Link href={`/courses/${course.id}?view=student`} className={buttonClasses({ variant: 'secondary', size: 'sm' })}>
            {t.courseHome.previewLink}
          </Link>
        </div>
      </div>

      {reviewOn === false && abilities.edit ? (
        <ReadyToPublish courseId={course.id} sections={sections} activities={activities} moduleDocuments={moduleDocuments} onPublished={refreshActivities} />
      ) : null}
      {canReview ? (
        <Card as="section" aria-labelledby="review-queue-heading">
          <h2 id="review-queue-heading" className="text-lg font-semibold text-brand-600">
            {t.courses.waitingForReview}
          </h2>
          {waitingForReview.length || packsInReview.length ? (
            <ul className="mt-3 space-y-2">
              {waitingForReview.map(({ activity, section }) => (
                <li key={activity.id} className="text-sm">
                  <Link href={lessonHref(course.id, activity.id)} className="font-medium text-brand-700 hover:underline">
                    {activity.title}
                  </Link>
                  <span className="text-slate-500"> · {section.title}</span>
                </li>
              ))}
              {/* AP-STUDY-07B: a study pack in review opens its document, where the review happens. */}
              {packsInReview.map((pack) => (
                <li key={`pack-${pack.activityId}`} className="text-sm" data-study-pack-in-review={pack.activityId}>
                  <Link href={lessonHref(course.id, pack.activityId)} className="font-medium text-brand-700 hover:underline">
                    {t.courses.studyPackInReview(pack.title)}
                  </Link>
                  <span className="text-slate-500"> · {pack.sectionTitle}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-2 text-sm text-slate-600">{t.courses.nothingWaiting}</p>
          )}
        </Card>
      ) : null}

      <section aria-labelledby="sections-heading">
        <h2 id="sections-heading" className="text-xl font-semibold tracking-tight text-brand-600">
          {t.courses.sections}
        </h2>
        {sections.length === 0 ? (
          <EmptyState className="mt-4" title={t.courses.noSections} description={abilities.edit ? t.courses.noSectionsForTeam : t.courses.noSectionsDescription} />
        ) : (
          <ol className="mt-4 space-y-3">
            {sections.map((section, index) => (
              <CourseSectionCard
                key={section.id}
                section={section}
                number={index + 1}
                moduleDocument={moduleDocuments.find((item) => item.sectionId === section.id) ?? null}
                courseId={course.id}
                items={activities[section.id] ?? []}
                folders={folders[section.id] ?? []}
                abilities={abilities}
                scormAvailable={scormAvailable}
                onChanged={refreshActivities}
              />
            ))}
          </ol>
        )}
        {abilities.edit && moduleDocuments.length ? (
          <div className="mt-4">
            <CourseStudyRebuild courseId={course.id} onRebuilt={refreshActivities} />
          </div>
        ) : null}
        {/* Set up or copy the whole structure: under the sections, which are what the team opens most (AP-UX-01). */}
        {abilities.edit ? (
          <div className="mt-3">
            <SyllabusStructure target={{ kind: 'course', courseId: course.id }} published={course.status === 'published'} onApplied={refreshSections} />
          </div>
        ) : null}
        {/* AP-TERM-01: administrators and the design team copy another offering's content (the API enforces it). */}
        {abilities.review ? (
          <div className="mt-3">
            <CourseContentCopy
              courseId={course.id}
              published={course.status === 'published'}
              onCopied={async () => {
                await refreshSections();
                await refreshActivities();
              }}
            />
          </div>
        ) : null}
      </section>

      <DocumentLibrary courseId={course.id} sections={sections} activities={activities} abilities={abilities} onUploaded={refreshActivities} />

      <CourseHomeAnnouncements courseId={course.id} />

      {/* AP-PROG-02: the exam facts students see on a certification course's overview. */}
      {abilities.edit && course.programType === 'certification' ? <ExamFactsCard courseId={course.id} /> : null}

      {/* AP-029: authors and reviewers check the course's working copies; the API enforces the same rule. */}
      {abilities.edit || abilities.review ? <QualityCheck courseId={course.id} version={activities} /> : null}
    </div>
  );
}
