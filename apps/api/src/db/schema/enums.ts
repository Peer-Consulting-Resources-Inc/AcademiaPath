import { pgEnum } from 'drizzle-orm/pg-core';

/**
 * System-level role stored on the user. Only `administrator` grants
 * platform-wide permissions; every other permission is course-specific.
 */
export const systemRoleEnum = pgEnum('system_role', ['administrator', 'user']);

/**
 * Course-level role, held per course through an enrollment.
 * `administrator` is intentionally absent: it can never be granted per course.
 */
export const courseRoleEnum = pgEnum('course_role', [
  'design_team',
  'instructor',
  'non_editing_instructor',
  'student',
]);

export const courseStatusEnum = pgEnum('course_status', ['draft', 'published', 'archived']);

export const enrollmentStatusEnum = pgEnum('enrollment_status', ['active', 'inactive']);

export const activityTypeEnum = pgEnum('activity_type', [
  'page',
  'file',
  'link',
  'quiz',
  'assignment',
  'scorm',
  'lti',
]);

/** Review workflow for course content. New content always starts as `draft`. */
export const activityReviewStatusEnum = pgEnum('activity_review_status', ['draft', 'submitted', 'approved', 'returned']);

/** Supported question types. Future types (matching, short answer, essay) can be added as new values. */
export const quizQuestionTypeEnum = pgEnum('quiz_question_type', ['single_choice', 'multiple_choice', 'true_false']);

export const quizAttemptStatusEnum = pgEnum('quiz_attempt_status', ['in_progress', 'submitted']);

/**
 * Where a gradebook entry comes from: the best quiz attempt, a graded assignment submission or (AP-SCORM-02) the
 * counted attempt of a SCORM activity.
 */
export const gradeSourceEnum = pgEnum('grade_source', ['quiz', 'assignment', 'scorm']);
/** A course grading policy (AP-023): a draft never affects grades; a published one weights categories. */
export const gradingPolicyStatusEnum = pgEnum('grading_policy_status', ['draft', 'published']);
/** A course completion certificate (AP-024): issued, or revoked by authorized staff (never deleted). */
export const certificateStatusEnum = pgEnum('certificate_status', ['issued', 'revoked']);
/** Who an announcement or calendar event is for (AP-025): one course, or the whole institution. */
/** AP-PROG-01: a certification program's courses can issue certificates; an academic program's never do. */
export const programTypeEnum = pgEnum('program_type', ['academic', 'certification']);
export const communicationScopeEnum = pgEnum('communication_scope', ['course', 'institution']);
/** Announcement lifecycle: a draft, published (visible once `publish_at` is reached), or archived. */
export const announcementStatusEnum = pgEnum('announcement_status', ['draft', 'published', 'archived']);
/** Calendar event visibility: hidden from students, published, or cancelled (kept, shown as cancelled). */
export const calendarEventStatusEnum = pgEnum('calendar_event_status', ['hidden', 'published', 'cancelled']);
/** AP-045: how a teaching session (a course calendar event with session details) is delivered. */
export const teachingSessionModeEnum = pgEnum('teaching_session_mode', ['live_online', 'asynchronous', 'presentation']);

/** AP-026: a direct conversation joins two people of one course; a course conversation is the course's group. */
export const conversationKindEnum = pgEnum('conversation_kind', ['direct', 'course']);

/** AP-026: what an in-app notification is about. */
export const notificationTypeEnum = pgEnum('notification_type', [
  'direct_message',
  'course_message',
  'announcement',
  'grade_released',
  'certificate_issued',
  // AP-027 discussion forums: a reply in a topic a person started or a post they wrote; a new topic an
  // instructor announced to the course.
  'forum_reply',
  'forum_topic',
  // AP-NOTIF-01: an approved assignment of a student's course is due within 24 hours and not yet submitted
  // (created when the student loads their notifications; see messaging/reminders.ts).
  'deadline_reminder',
  // AP-MEET-01: a recording was added to a published teaching session of a student's course.
  'recording_available',
  // AP-MAIL-01: a published teaching session (live class) of a course was scheduled, changed or cancelled; a person
  // was added to a course (enrolled or re-activated).
  'live_class',
  'course_added',
]);

/**
 * AP-NOTIF-01: how a notification reaches a person. AP-MAIL-01 added `email` (sent from the institution's Google
 * account once an administrator turns it on; see messaging/email/).
 */
export const notificationChannelEnum = pgEnum('notification_channel', ['in_app', 'email']);

/** Tutor usage accounting: request kind and grounding outcome (never the question text). */
export const tutorRequestKindEnum = pgEnum('tutor_request_kind', ['message', 'practice']);
export const tutorOutcomeEnum = pgEnum('tutor_outcome', ['grounded', 'insufficient_material']);

export const localeEnum = pgEnum('locale', ['es', 'en']);

/** Accepted upload formats (verified from the file's signature and container structure). */
export const documentFormatEnum = pgEnum('document_format', ['pdf', 'docx', 'pptx']);
/** `no_text`: the file is valid but has no selectable text (for example scanned or image-only pages). */
export const documentExtractionStatusEnum = pgEnum('document_extraction_status', ['extracted', 'no_text']);
/** Malware scanning hook result. No scanning service is connected yet, so uploads are `not_scanned`. */
export const malwareScanStatusEnum = pgEnum('malware_scan_status', ['not_scanned', 'clean']);
export const documentSummaryStatusEnum = pgEnum('document_summary_status', ['ready', 'insufficient_text']);
/** AP-STUDY-01: a study pack revision's state (draft → submitted → approved; a newer approval supersedes the older). */
export const studyPackStatusEnum = pgEnum('study_pack_status', ['draft', 'submitted', 'approved', 'superseded', 'failed']);

export type SystemRole = (typeof systemRoleEnum.enumValues)[number];
export type CourseRole = (typeof courseRoleEnum.enumValues)[number];
export type CourseStatus = (typeof courseStatusEnum.enumValues)[number];
export type ProgramType = (typeof programTypeEnum.enumValues)[number];
export type EnrollmentStatus = (typeof enrollmentStatusEnum.enumValues)[number];
export type ActivityType = (typeof activityTypeEnum.enumValues)[number];
export type Locale = (typeof localeEnum.enumValues)[number];
export type ActivityReviewStatus = (typeof activityReviewStatusEnum.enumValues)[number];
export type QuizQuestionType = (typeof quizQuestionTypeEnum.enumValues)[number];
export type QuizAttemptStatus = (typeof quizAttemptStatusEnum.enumValues)[number];
export type GradeSource = (typeof gradeSourceEnum.enumValues)[number];
export type DocumentFormat = (typeof documentFormatEnum.enumValues)[number];
export type DocumentExtractionStatus = (typeof documentExtractionStatusEnum.enumValues)[number];
export type DocumentSummaryStatus = (typeof documentSummaryStatusEnum.enumValues)[number];
export type StudyPackStatus = (typeof studyPackStatusEnum.enumValues)[number];

/** The five AcademiaPath role categories: one system-level, four course-level. */
export type RoleCategory = Extract<SystemRole, 'administrator'> | CourseRole;

export type NotificationChannel = (typeof notificationChannelEnum.enumValues)[number];
