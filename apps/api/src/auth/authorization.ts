import { and, eq } from 'drizzle-orm';
import type { Database } from '../db/client.js';
import { courseRoleEnum, courses, enrollments, type CourseRole } from '../db/schema/index.js';
import type { SafeUser } from './types.js';

/** System-level check. Administrator is never a course-level role. */
export function isAdministrator(user: Pick<SafeUser, 'systemRole'>): boolean {
  return user.systemRole === 'administrator';
}

export type CoursePermission =
  | 'course.view'
  | 'course.viewUnpublished'
  | 'sections.viewHidden'
  | 'enrollments.viewAll'
  /** See working copies and review status of content (otherwise only approved live versions). */
  | 'content.viewUnapproved'
  | 'content.edit'
  | 'content.submit'
  | 'content.review'
  /**
   * AP-038A: download the course content package (structure, working and approved content, quiz answer keys,
   * document references). Content authors only (design team and instructors; administrators via the override):
   * never non-editing instructors or students. Contains no student data.
   */
  | 'content.export'
  /** Take quizzes and play SCORM packages (students only). */
  | 'quiz.attempt'
  /** See students' quiz and SCORM attempts and server-computed results. */
  | 'quiz.viewResults'
  /** Submit assignment work (students only; role-only check). */
  | 'assignment.submit'
  /** See one's own released grades (students only; role-only check). */
  | 'grades.viewOwn'
  /** See submissions and the course gradebook (read-only for administrators). */
  | 'grades.view'
  /** Grade submissions and give feedback (role-only check). */
  | 'grades.grade'
  /** Release grades to students (role-only check; instructors only since AP-023). */
  | 'grades.release'
  /** Configure the course grading policy: grade categories and weights (administrators via the override). */
  | 'grades.configure'
  /** Export the course gradebook as CSV (read-only; administrators via the override). */
  | 'grades.export'
  /** See the certificate policy, students' eligibility and issued certificates (read-only; administrators via the override). */
  | 'certificates.view'
  /** Configure the certificate policy, issue and revoke certificates (instructors; administrators via the override). */
  | 'certificates.manage'
  /** See one's own certificate eligibility and certificates (students only; role-only check). */
  | 'certificates.own'
  /** See every announcement of the course, including drafts, scheduled and archived ones (read-only). */
  | 'announcements.viewAll'
  /** Create, edit, publish, schedule, pin and archive course announcements (administrators via the override). */
  | 'announcements.manage'
  /** See every calendar event of the course, including hidden and cancelled ones (read-only). */
  | 'calendar.viewAll'
  /** Create, edit, publish, hide, cancel and delete course calendar events (administrators via the override). */
  | 'calendar.manage'
  /** Use the course tutor (role-only check: students, instructors, non-editing instructors). */
  | 'tutor.use'
  /** Read and update one's own learning progress (students only; role-only check). */
  | 'progress.own'
  /** See every student's learning progress in the course (read-only; administrators via the override). */
  | 'progress.viewAll'
  /**
   * AP-ANALYTICS-01: read the at-risk students report and its CSV (teaching staff: instructors and non-editing
   * instructors; administrators via the override). Never the design team or students.
   */
  | 'risk.view'
  /** Change the course's at-risk thresholds (instructors; administrators via the override). */
  | 'risk.configure'
  /**
   * AP-026 messaging (role-only; never via the administrator override or the design team): direct conversations
   * between a student and the course's teaching staff, and the course conversation.
   */
  | 'messages.direct'
  | 'messages.course'
  /** Hide course-conversation messages and lock or unlock the course conversation (instructors only). */
  | 'messages.moderate'
  /**
   * AP-027 course discussion forum (role-only; never via the design team): read the forum of a published course,
   * start topics and reply. Administrators read and moderate through their institutional override, never post.
   */
  | 'forum.participate'
  /** Pin, lock, hide and restore forum topics and replies (instructors only; administrators via the override). */
  | 'forum.moderate'
  /**
   * AP-028 student groups: see every group of the course, its members and (with `forum.participate`) its private
   * discussions (instructors and non-editing instructors). Students see only the groups they belong to.
   */
  | 'groups.view'
  /** Create, edit, archive and restore groups and change their members (instructors; administrators via the override). */
  | 'groups.manage'
  /**
   * AP-044: list the course's active students' e-mail addresses to compose one e-mail in the caller's own e-mail
   * application (BCC). AcademiaPath never sends it. Instructors; administrators via the override; never
   * non-editing instructors, the design team or students (like announcements.manage).
   */
  | 'students.email';

/**
 * Course-level permissions per role. Default deny: a permission not listed here is not granted.
 * Enrolling users and managing institutional structures are administrator-only (system level).
 */
const STAFF_READ: CoursePermission[] = [
  'course.view',
  'course.viewUnpublished',
  'sections.viewHidden',
  'enrollments.viewAll',
  'content.viewUnapproved',
];

/** Grade submissions and read the gradebook (instructors and non-editing instructors). */
const GRADER: CoursePermission[] = ['grades.view', 'grades.grade', 'grades.export'];

export const COURSE_ROLE_PERMISSIONS: Record<CourseRole, ReadonlySet<CoursePermission>> = {
  // Design team reviews (approves/returns) content and can also author it.
  design_team: new Set([...STAFF_READ, 'content.edit', 'content.submit', 'content.review', 'content.export']),
  // Instructors author and submit content but never approve it; they grade, release grades and set the grading policy.
  instructor: new Set([
    ...STAFF_READ,
    'content.edit',
    'content.submit',
    'content.export',
    'quiz.viewResults',
    ...GRADER,
    'grades.release',
    'grades.configure',
    'certificates.view',
    'certificates.manage',
    'announcements.viewAll',
    'announcements.manage',
    'calendar.viewAll',
    'calendar.manage',
    'tutor.use',
    'progress.viewAll',
    'risk.view',
    'risk.configure',
    'messages.direct',
    'messages.course',
    'messages.moderate',
    'forum.participate',
    'forum.moderate',
    'groups.view',
    'groups.manage',
    'students.email',
  ]),
  // Non-editing instructors grade submissions (rubric scores and feedback; AP-009, documented in the API
  // contract) and read the gradebook and certificates, but never change content, release grades, change the
  // grading or certificate policy, or issue or revoke certificates (AP-023, AP-024).
  // AP-025: they read every announcement and event of their courses but never publish or edit them.
  non_editing_instructor: new Set([
    ...STAFF_READ,
    'quiz.viewResults',
    ...GRADER,
    'certificates.view',
    'announcements.viewAll',
    'calendar.viewAll',
    'tutor.use',
    'progress.viewAll',
    // AP-ANALYTICS-01: they read the at-risk report but never change its thresholds.
    'risk.view',
    // AP-026: they message students and take part in the course conversation, but never moderate it.
    'messages.direct',
    'messages.course',
    // AP-027: they take part in the course forum (topics and replies) but never pin, lock, hide or restore.
    'forum.participate',
    // AP-028: they see the course's groups and take part in their discussions, but never change groups or members.
    'groups.view',
  ]),
  student: new Set([
    'course.view',
    'quiz.attempt',
    'assignment.submit',
    'grades.viewOwn',
    'tutor.use',
    'progress.own',
    'certificates.own',
    'messages.direct',
    'messages.course',
    'forum.participate',
  ]),
};

export function hasCoursePermission(role: CourseRole | null, permission: CoursePermission): boolean {
  return role !== null && COURSE_ROLE_PERMISSIONS[role].has(permission);
}

/** Roles that may see draft and archived courses they are assigned to. */
export const UNPUBLISHED_VIEWER_ROLES = courseRoleEnum.enumValues.filter((role) =>
  hasCoursePermission(role, 'course.viewUnpublished'),
);

export type CourseRecord = typeof courses.$inferSelect;

export type CourseAccess = {
  course: CourseRecord;
  /** The signed-in caller. */
  userId: string;
  /** The caller's active enrollment role in this course, if any. */
  viewerRole: CourseRole | null;
  isAdministrator: boolean;
};

export function canInCourse(access: CourseAccess, permission: CoursePermission): boolean {
  return access.isAdministrator || hasCoursePermission(access.viewerRole, permission);
}

/**
 * Role-only check for student-only and grader-only actions (taking quizzes, submitting work, grading,
 * releasing grades, reading one's own grades). Unlike `canInCourse`, the administrator override never
 * applies: the caller must hold a course role that grants the permission.
 */
export function canAsCourseRole(access: CourseAccess, permission: CoursePermission): boolean {
  return hasCoursePermission(access.viewerRole, permission);
}

/**
 * Resolves the caller's access to one course from their system role and active enrollment.
 * Returns null when the course does not exist or the caller may not see it (default deny),
 * so callers respond 404 without revealing whether the course exists.
 */
export async function getCourseAccess(db: Database, user: SafeUser, courseId: string): Promise<CourseAccess | null> {
  const rows = await db
    .select({ course: courses, role: enrollments.role })
    .from(courses)
    .leftJoin(
      enrollments,
      and(eq(enrollments.courseId, courses.id), eq(enrollments.userId, user.id), eq(enrollments.status, 'active')),
    )
    .where(eq(courses.id, courseId))
    .limit(1);
  const row = rows[0];
  if (!row) return null;

  const access: CourseAccess = { course: row.course, userId: user.id, viewerRole: row.role, isAdministrator: isAdministrator(user) };
  if (access.isAdministrator) return access;
  if (!hasCoursePermission(access.viewerRole, 'course.view')) return null;
  if (row.course.status !== 'published' && !hasCoursePermission(access.viewerRole, 'course.viewUnpublished')) {
    return null;
  }
  return access;
}

/**
 * Course-level role from the user's active enrollment, or null. Deliberately does not treat
 * administrators as enrolled.
 */
export async function getCourseRole(db: Database, userId: string, courseId: string): Promise<CourseRole | null> {
  const rows = await db
    .select({ role: enrollments.role })
    .from(enrollments)
    .where(and(eq(enrollments.userId, userId), eq(enrollments.courseId, courseId), eq(enrollments.status, 'active')))
    .limit(1);
  return rows[0]?.role ?? null;
}
