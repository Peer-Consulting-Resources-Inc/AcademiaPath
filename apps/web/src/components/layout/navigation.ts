import type { CourseRole, CurrentUser } from '@/lib/api/types';
import type { Messages } from '@/lib/i18n/messages';

export type NavItem = {
  href: string;
  label: string;
  /** Other path prefixes that mark this item as current. */
  activeFor?: string[];
  /** Match the path exactly (used for course overview links). */
  exact?: boolean;
};

export type NavSection = { id: string; title: string; items: NavItem[] };

const COURSE_PATH = /^\/courses\/([0-9a-f-]{36})(?:\/|$)/i;

/** The course id when the current page belongs to one course. */
export const currentCourseId = (pathname: string) => COURSE_PATH.exec(pathname)?.[1] ?? null;

/**
 * Navigation built from the real session: system role (administrator) plus the course role the user
 * holds in the course being viewed. Hiding links is only a convenience; the API enforces every
 * permission and pages check access before loading protected data.
 */
export function buildNavigation(
  t: Messages,
  user: Pick<CurrentUser, 'systemRole'> | null,
  pathname: string,
  roleByCourse: Map<string, CourseRole | null>,
  /** Whether the user holds program-management grants (shows the Academic management workspace). */
  managesPrograms = false,
): NavSection[] {
  if (!user) {
    return [{ id: 'public', title: t.nav.main, items: [{ href: '/', label: t.nav.home }, { href: '/login', label: t.common.signIn }] }];
  }
  const isAdmin = user.systemRole === 'administrator';
  const sections: NavSection[] = [
    {
      id: 'workspace',
      title: t.nav.workspace,
      items: [
        { href: '/dashboard', label: t.nav.dashboard },
        { href: '/courses', label: t.nav.myCourses, exact: true },
        { href: '/announcements', label: t.nav.announcements },
        { href: '/calendar', label: t.nav.calendar },
        { href: '/messages', label: t.nav.messages },
        { href: '/notifications', label: t.nav.notifications },
        // AP-028: the student groups the person belongs to (the page explains when there are none).
        ...([...roleByCourse.values()].includes('student') ? [{ href: '/groups', label: t.nav.myGroups }] : []),
        { href: '/certificates', label: t.nav.myCertificates },
        ...(managesPrograms && !isAdmin ? [{ href: '/academic', label: t.nav.academicManagement }] : []),
      ],
    },
  ];
  if (isAdmin) {
    sections.push({
      id: 'administration',
      title: t.nav.administration,
      items: [
        { href: '/admin', label: t.nav.adminOverview, exact: true },
        { href: '/admin/users', label: t.nav.users },
        { href: '/admin/academics', label: t.nav.academicStructure },
        { href: '/admin/programs', label: t.nav.programsSubjects },
        { href: '/admin/courses', label: t.nav.coursesEnrollments },
        { href: '/admin/setup', label: t.nav.courseSetup },
        { href: '/admin/certificates', label: t.nav.certificates },
        { href: '/admin/communications', label: t.nav.institutionCommunications },
        { href: '/admin/messaging', label: t.nav.courseMessaging },
        { href: '/admin/forums', label: t.nav.courseForums },
        { href: '/admin/groups', label: t.nav.studentGroups },
        { href: '/admin/rubrics', label: t.nav.sharedRubrics },
        { href: '/admin/integrations', label: t.nav.integrations },
        { href: '/admin/audit-log', label: t.nav.auditLog },
      ],
    });
  }
  const courseId = currentCourseId(pathname);
  if (courseId && (roleByCourse.has(courseId) || isAdmin)) {
    const role = roleByCourse.get(courseId) ?? null;
    const base = `/courses/${courseId}`;
    const items: NavItem[] = [{ href: base, label: t.nav.courseContent, exact: true, activeFor: [`${base}/activities`, `${base}/attempts`] }];
    // Announcements and calendar: every course role (students see published items only) and administrators.
    // AP-DEMO-06: named after the course, so they differ from the institution-wide Announcements and Calendar above.
    items.push({ href: `${base}/announcements`, label: t.nav.courseAnnouncements }, { href: `${base}/calendar`, label: t.nav.courseCalendar });
    // Class recordings (AP-MEET-01): the same roles; students see the recordings of published sessions only.
    items.push({ href: `${base}/recordings`, label: t.nav.classRecordings });
    // Rubric templates (AP-RUBRIC-02): the course's assignment authors (instructors, the design team) and administrators.
    if (role === 'instructor' || role === 'design_team' || isAdmin) items.push({ href: `${base}/rubrics`, label: t.nav.rubrics });
    // Messaging (AP-026): students, instructors and non-editing instructors only.
    if (role === 'student' || role === 'instructor' || role === 'non_editing_instructor') items.push({ href: `${base}/messages`, label: t.nav.messages });
    // E-mail composed in one's own e-mail application (AP-044): instructors and administrators.
    if (role === 'instructor' || isAdmin) items.push({ href: `${base}/email`, label: t.courseEmail.navLabel });
    // Course forum (AP-027): the same course roles, and administrators (moderation only).
    if (role === 'student' || role === 'instructor' || role === 'non_editing_instructor' || (isAdmin && role === null)) items.push({ href: `${base}/forum`, label: t.nav.forum });
    // Student groups (AP-028): the same roles; students see their own groups, staff and administrators all of them.
    if (role === 'student' || role === 'instructor' || role === 'non_editing_instructor' || (isAdmin && role === null)) items.push({ href: `${base}/groups`, label: t.nav.groups });
    if (role === 'instructor' || role === 'non_editing_instructor' || (isAdmin && role === null)) items.push({ href: `${base}/grades`, label: t.nav.gradebook });
    if (role === 'student') items.push({ href: `${base}/grades`, label: t.nav.myGrades });
    // At-risk students (AP-ANALYTICS-01): teaching staff (instructors, non-editing instructors) and administrators.
    if (role === 'instructor' || role === 'non_editing_instructor' || isAdmin) items.push({ href: `${base}/at-risk`, label: t.nav.atRisk });
    if (role === 'student' || role === 'instructor' || role === 'non_editing_instructor') items.push({ href: `${base}/tutor`, label: t.nav.tutor });
    // Certificates: students (their own), instructors and non-editing instructors (read-only), administrators.
    if (role === 'student' || role === 'instructor' || role === 'non_editing_instructor' || (isAdmin && role === null)) {
      items.push({ href: `${base}/certificates`, label: t.nav.certificates });
    }
    sections.push({ id: 'course', title: t.nav.currentCourse, items });
  }
  return sections;
}

const matches = (pathname: string, prefix: string) => pathname === prefix || pathname.startsWith(`${prefix}/`);

export function isActivePath(pathname: string, item: Pick<NavItem, 'href' | 'activeFor' | 'exact'>): boolean {
  if (item.href === '/' || item.exact) return pathname === item.href || (item.activeFor ?? []).some((prefix) => matches(pathname, prefix));
  return matches(pathname, item.href) || (item.activeFor ?? []).some((prefix) => matches(pathname, prefix));
}
