'use client';

import { useLocale } from '@/components/i18n/LocaleProvider';
import { Badge, type BadgeTone } from '@/components/ui/Badge';
import type { CourseRole, CurrentUser, ReviewStatus } from '@/lib/api/types';
import { useContentReview } from './useContentReview';

/** `studentView`: the staff preview, which stays in the student's view from page to page (AP-PROG-02). */
export const lessonHref = (courseId: string, activityId: string, studentView = false) => `/courses/${courseId}/activities/${activityId}${studentView ? '?view=student' : ''}`;

const STAFF_ROLES: CourseRole[] = ['design_team', 'instructor', 'non_editing_instructor'];
const EDITOR_ROLES: CourseRole[] = ['design_team', 'instructor'];

/**
 * What the UI offers to this user in this course. Mirrors the API's permission matrix for
 * convenience only; the API enforces every rule.
 */
export function contentAbilities(user: Pick<CurrentUser, 'systemRole'>, viewerRole: CourseRole | null) {
  const admin = user.systemRole === 'administrator';
  const role = viewerRole ?? undefined;
  return {
    viewUnapproved: admin || (role !== undefined && STAFF_ROLES.includes(role)),
    edit: admin || (role !== undefined && EDITOR_ROLES.includes(role)),
    review: admin || role === 'design_team',
    /** Instructors (editing or not) and administrators see quiz attempts and server-calculated scores. */
    viewResults: admin || role === 'instructor' || role === 'non_editing_instructor',
    /** Only enrolled students take quizzes and submit assignments (never via the administrator role). */
    attempt: role === 'student',
    /** Gradebook and submissions (administrators read only). */
    viewGrades: admin || role === 'instructor' || role === 'non_editing_instructor',
    /** Grading needs the course role itself; the administrator role never grants it. */
    grade: role === 'instructor' || role === 'non_editing_instructor',
    /** Releasing grades: instructors only (AP-023; non-editing instructors have read-only gradebook access). */
    release: role === 'instructor',
    /** Grade categories and weights: instructors and administrators. */
    configureGrading: admin || role === 'instructor',
    /** Certificate policy, eligibility and issued certificates (read-only for non-editing instructors). */
    viewCertificates: admin || role === 'instructor' || role === 'non_editing_instructor',
    /** Configure the certificate policy, issue and revoke certificates: instructors and administrators. */
    manageCertificates: admin || role === 'instructor',
    /** Course tutor: students, instructors and non-editing instructors (never via the administrator role). */
    tutor: role === 'student' || role === 'instructor' || role === 'non_editing_instructor',
    /** Own learning progress and completion marks: enrolled students only. */
    trackProgress: role === 'student',
    /** Students' progress overview (read-only): instructors, non-editing instructors and administrators. */
    viewProgress: admin || role === 'instructor' || role === 'non_editing_instructor',
    /** Every course announcement and calendar event, including drafts and hidden ones (AP-025). */
    viewAllCommunications: admin || role === 'instructor' || role === 'non_editing_instructor',
    /** Create, publish, schedule, archive announcements and manage events: instructors and administrators. */
    manageCommunications: admin || role === 'instructor',
    /** Compose an e-mail to the course's students in one's own e-mail application (AP-044): instructors and administrators. */
    emailStudents: admin || role === 'instructor',
    /** Download the course content package (AP-038A): content authors (design team, instructors) and administrators. */
    exportContent: admin || (role !== undefined && EDITOR_ROLES.includes(role)),
  };
}

export type ContentAbilities = ReturnType<typeof contentAbilities>;

const STATUS_TONES: Record<ReviewStatus, BadgeTone> = { draft: 'neutral', submitted: 'brand', approved: 'success', returned: 'warning' };

/** What stands between an activity and its students: the review's status or, while review is off, whether it is published. */
export function ReviewStatusBadge({ status }: { status: ReviewStatus }) {
  const { t } = useLocale();
  const reviewOn = useContentReview() === true;
  return (
    <Badge tone={!reviewOn && status === 'returned' ? 'neutral' : STATUS_TONES[status]}>
      <span className="sr-only">{reviewOn ? t.content.reviewStatusLabel : t.publishing.statusLabel}: </span>
      {(reviewOn ? t.content.reviewStatus : t.publishing.status)[status]}
    </Badge>
  );
}

/** Only absolute http(s) URLs are ever rendered as links (the API enforces this too). */
export function safeHttpUrl(value: string): string | null {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}
