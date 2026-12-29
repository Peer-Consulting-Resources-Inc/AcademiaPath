import type { CourseRole, CurrentUser, ProgramType } from '@/lib/api/types';
import type { Messages } from '@/lib/i18n/messages';

export type NavItem = {
  href: string;
  label: string;
  /** Other path prefixes that mark this item as current. */
  activeFor?: string[];
  /** Match the path exactly (used for course overview links). */
  exact?: boolean;
  /** Added to the link's address (the student preview stays in the student's view). */
  query?: string;
  /** Shown as text: a student's page that the preview does not include. */
  inactive?: boolean;
};

export type NavSection = { id: string; title: string; items: NavItem[] };

/** The slim top bar (AP-UI-02): text links, icon links with unread counts, and the profile menu's links. */
export type TopBar = {
  links: NavItem[];
  icons: Array<NavItem & { badge: 'messages' | 'notifications' }>;
  profile: NavItem[];
};

const COURSE_PATH = /^\/courses\/([0-9a-f-]{36})(?:\/|$)/i;

/** The course id when the current page belongs to one course. */
export const currentCourseId = (pathname: string) => COURSE_PATH.exec(pathname)?.[1] ?? null;

/**
 * Which course pages a course role may open — exactly the rules the course navigation has always used (the API and the
 * pages enforce them; hiding a link is only a convenience). `role` is the caller's role in this course (null when an
 * administrator is not enrolled in it).
 */
export function coursePageAccess(role: CourseRole | null, isAdmin: boolean) {
  const teaching = role === 'instructor' || role === 'non_editing_instructor';
  const learnerOrTeaching = role === 'student' || teaching;
  const adminOnly = isAdmin && role === null;
  return {
    // Course home, announcements, calendar and recordings: every course role and administrators.
    // Messaging (AP-026): students, instructors and non-editing instructors only.
    messages: learnerOrTeaching,
    // Forum (AP-027) and groups (AP-028): the same roles, and administrators who are not enrolled (moderation).
    forum: learnerOrTeaching || adminOnly,
    groups: learnerOrTeaching || adminOnly,
    gradebook: teaching || adminOnly,
    myGrades: role === 'student',
    // At-risk students (AP-ANALYTICS-01): teaching staff and administrators.
    atRisk: teaching || isAdmin,
    tutor: learnerOrTeaching,
    certificates: learnerOrTeaching || adminOnly,
    // Rubric templates (AP-RUBRIC-02): the course's assignment authors and administrators.
    rubrics: role === 'instructor' || role === 'design_team' || isAdmin,
    // Package checks before an import (AP-UX-01): the course's content editors and administrators.
    importTools: role === 'instructor' || role === 'design_team' || isAdmin,
    // E-mail composed in one's own e-mail application (AP-044): instructors and administrators.
    email: role === 'instructor' || isAdmin,
  };
}

/** The top bar for a signed-in user; null when signed out (the sidebar then shows the public links). */
export function buildTopBar(
  t: Messages,
  user: Pick<CurrentUser, 'systemRole'> | null,
  roleByCourse: Map<string, CourseRole | null>,
  /** Whether the user holds program-management grants (Academic management in the profile menu). */
  managesPrograms = false,
): TopBar | null {
  if (!user) return null;
  const isAdmin = user.systemRole === 'administrator';
  return {
    links: [
      { href: '/dashboard', label: t.nav.home },
      { href: '/courses', label: t.nav.myCourses, exact: true },
      { href: '/calendar', label: t.nav.calendar },
    ],
    icons: [
      { href: '/messages', label: t.nav.messages, badge: 'messages' },
      { href: '/notifications', label: t.nav.notifications, badge: 'notifications', exact: true },
    ],
    profile: [
      { href: '/certificates', label: t.nav.myCertificates },
      // AP-028: the student groups the person belongs to (the page explains when there are none).
      ...([...roleByCourse.values()].includes('student') ? [{ href: '/groups', label: t.nav.myGroups }] : []),
      // AP-MEET-04: the person's own account for live classes, for those who can schedule them.
      ...(isAdmin || [...roleByCourse.values()].includes('instructor') ? [{ href: '/meeting-account', label: t.nav.meetingAccount }] : []),
      { href: '/notifications/preferences', label: t.nav.notificationPreferences },
      ...(managesPrograms && !isAdmin ? [{ href: '/academic', label: t.nav.academicManagement }] : []),
    ],
  };
}

/** The tab strip shared by the course calendar and the class recordings (both under "Live classes"). */
export function liveClassTabs(t: Messages, courseId: string): NavItem[] {
  const base = `/courses/${courseId}`;
  return [
    { href: `${base}/calendar`, label: t.nav.calendar },
    { href: `${base}/recordings`, label: t.nav.recordings },
  ];
}

/** The tab strip shared by the forum, course messages and groups (under "Discussion"): only the pages the role may use. */
export function discussionTabs(t: Messages, courseId: string, role: CourseRole | null, isAdmin: boolean): NavItem[] {
  const base = `/courses/${courseId}`;
  const can = coursePageAccess(role, isAdmin);
  return [
    ...(can.forum ? [{ href: `${base}/forum`, label: t.nav.forum }] : []),
    ...(can.messages ? [{ href: `${base}/messages`, label: t.nav.messages }] : []),
    ...(can.groups ? [{ href: `${base}/groups`, label: t.nav.groups }] : []),
  ];
}

function courseSections(t: Messages, courseId: string, role: CourseRole | null, isAdmin: boolean, programType?: ProgramType): NavSection[] {
  const base = `/courses/${courseId}`;
  const can = coursePageAccess(role, isAdmin);
  const student = role === 'student';
  // Course home also covers its lessons, attempts, study pages and the full list of course announcements ("See all").
  const course: NavItem[] = [
    { href: base, label: t.nav.courseHome, exact: true, activeFor: [`${base}/activities`, `${base}/attempts`, `${base}/announcements`, `${base}/content`, `${base}/practice`, `${base}/exam`] },
    { href: `${base}/calendar`, label: t.nav.liveClasses, activeFor: [`${base}/recordings`] },
  ];
  // Discussion opens the forum; messages and groups are tabs on the same pages (every role with one has the forum).
  if (can.forum) course.push({ href: `${base}/forum`, label: t.nav.discussion, activeFor: [`${base}/messages`, `${base}/groups`] });
  const teaching: NavItem[] = [];
  const admin: NavItem[] = [];
  if (can.myGrades) course.push({ href: `${base}/grades`, label: t.nav.grades });
  if (can.gradebook) teaching.push({ href: `${base}/grades`, label: t.nav.gradebook });
  if (can.atRisk) teaching.push({ href: `${base}/at-risk`, label: t.nav.atRisk });
  if (can.tutor) (student ? course : teaching).push({ href: `${base}/tutor`, label: t.nav.studyAssistant });
  // AP-PROG-01: only certification courses issue certificates (an academic course has no Certificates link).
  if (can.certificates && programType !== 'academic') (student ? course : teaching).push({ href: `${base}/certificates`, label: t.nav.certificates });
  if (can.rubrics) admin.push({ href: `${base}/rubrics`, label: t.nav.rubrics });
  if (can.email) admin.push({ href: `${base}/email`, label: t.courseEmail.navLabel });
  if (can.importTools) admin.push({ href: `${base}/import-tools`, label: t.nav.importTools, activeFor: [`${base}/scorm-inspection`, `${base}/cartridge-inspection`] });
  return [
    { id: 'course', title: t.nav.currentCourse, items: course },
    { id: 'teaching', title: t.nav.teaching, items: teaching },
    { id: 'course-admin', title: t.nav.courseAdmin, items: admin },
  ].filter((section) => section.items.length > 0);
}

/**
 * AP-UX-01: a course's navigation as its students see it, for the course team's preview. The course home (with its
 * activities) opens in the preview; the other pages belong to one student, so they are shown but do not open.
 */
export function buildPreviewNavigation(t: Messages, courseId: string, programType?: ProgramType): NavSection[] {
  return courseSections(t, courseId, 'student', false, programType).map((section) => ({
    ...section,
    items: section.items.map((item) => (item.href === `/courses/${courseId}` ? { ...item, query: '?view=student' } : { ...item, inactive: true })),
  }));
}

function adminSections(t: Messages): NavSection[] {
  return [
    {
      id: 'admin-people',
      title: t.nav.adminPeople,
      items: [
        { href: '/admin/users', label: t.nav.users },
        { href: '/admin/groups', label: t.nav.studentGroups },
      ],
    },
    {
      id: 'admin-academics',
      title: t.nav.adminAcademics,
      items: [
        { href: '/admin/academics', label: t.nav.academicStructure },
        { href: '/admin/programs', label: t.nav.programsSubjects },
        { href: '/admin/courses', label: t.nav.coursesEnrollments },
        { href: '/admin/setup', label: t.nav.courseSetup },
        { href: '/admin/certificates', label: t.nav.allCertificates },
        { href: '/admin/rubrics', label: t.nav.sharedRubrics },
      ],
    },
    {
      id: 'admin-communication',
      title: t.nav.adminCommunication,
      items: [
        { href: '/admin/communications', label: t.nav.institutionCommunications },
        { href: '/admin/messaging', label: t.nav.courseMessaging },
        { href: '/admin/forums', label: t.nav.courseForums },
      ],
    },
    {
      id: 'admin-system',
      title: t.nav.adminSystem,
      items: [
        { href: '/admin', label: t.nav.adminOverview, exact: true },
        { href: '/admin/integrations', label: t.nav.integrations },
        { href: '/admin/audit-log', label: t.nav.auditLog },
        // AP-STUDY-07A: every main study document's pack, with the batches that build missing and outdated ones.
        { href: '/admin/study-packs', label: t.nav.studyPacksAdmin },
      ],
    },
  ];
}

/**
 * The sidebar (and, after the top-bar links, the mobile menu), built from the real session: the course navigation for
 * the course being viewed, then the administration groups. Hiding links is only a convenience; the API enforces every
 * permission and pages check access before loading protected data. AP-UI-02: the workspace links moved to the top bar.
 */
export function buildNavigation(
  t: Messages,
  user: Pick<CurrentUser, 'systemRole'> | null,
  pathname: string,
  roleByCourse: Map<string, CourseRole | null>,
  /** AP-PROG-01: each visible course's program type (a course not listed keeps every link). */
  programTypeByCourse: Map<string, ProgramType> = new Map(),
): NavSection[] {
  if (!user) {
    return [{ id: 'public', title: t.nav.main, items: [{ href: '/', label: t.nav.home }, { href: '/login', label: t.common.signIn }] }];
  }
  const isAdmin = user.systemRole === 'administrator';
  const sections: NavSection[] = [];
  const courseId = currentCourseId(pathname);
  if (courseId && (roleByCourse.has(courseId) || isAdmin)) sections.push(...courseSections(t, courseId, roleByCourse.get(courseId) ?? null, isAdmin, programTypeByCourse.get(courseId)));
  if (isAdmin) sections.push(...adminSections(t));
  return sections;
}

const matches = (pathname: string, prefix: string) => pathname === prefix || pathname.startsWith(`${prefix}/`);

export function isActivePath(pathname: string, item: Pick<NavItem, 'href' | 'activeFor' | 'exact'>): boolean {
  if (item.href === '/' || item.exact) return pathname === item.href || (item.activeFor ?? []).some((prefix) => matches(pathname, prefix));
  return matches(pathname, item.href) || (item.activeFor ?? []).some((prefix) => matches(pathname, prefix));
}
