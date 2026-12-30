import { API_BASE, ApiError, apiRequest, apiUpload } from './client';
import type {
  AccountInvitation,
  ActivationPreview,
  Activity,
  ActivityCompletion,
  ActivityCreate,
  ActivityOrganization,
  ActivityOrganizationResult,
  ActivityPage,
  ActivityReviewDecision,
  ActivityUpdate,
  AdminCourseConversationList,
  AdminForumCourseList,
  AdminGroupOverview,
  Announcement,
  AnnouncementInput,
  AnnouncementPage,
  AnnouncementStatus,
  AnnouncementUpdate,
  AssignmentGradeInput,
  AssignmentSubmissionDetail,
  AssignmentSubmissionPage,
  AtRiskReport,
  AuditLogEntryDetail,
  AuditLogFilters,
  AuditLogPage,
  Calendar,
  CalendarEvent,
  CalendarEventInput,
  CalendarEventList,
  CartridgeInspectionReport,
  Certificate,
  CertificateList,
  CertificatePage,
  CertificatePolicy,
  CertificatePolicyInput,
  CertificateVerification,
  Conversation,
  ConversationPage,
  Course,
  CourseReviewers,
  CourseArchiveImportAvailability,
  CourseArchiveImportRequest,
  CourseArchiveImportResult,
  CourseArchivePreviewReport,
  CourseCertificateEligibility,
  CourseCopy,
  CourseCopyPreview,
  CourseCopySourceList,
  CourseCopyStartRequest,
  CourseCopyState,
  CourseCreate,
  CourseEmailRecipients,
  CourseGroupList,
  CourseImportPreview,
  CourseImportRequest,
  CourseImportResult,
  CourseLifecycle,
  CourseMessaging,
  CoursePage,
  CourseProgress,
  CourseRecordings,
  ActivityPosition,
  CheatSheet,
  CourseHome,
  ExamFacts,
  ExamFactsInput,
  CourseTemplateCreate,
  CourseTemplateDetail,
  CourseTemplatePage,
  CourseTemplateVersion,
  CourseTemplateVersionList,
  CourseUpdate,
  CsrfTokenResponse,
  DocumentDetail,
  DocumentReading,
  DocumentStudyBrief,
  Enrollment,
  EnrollmentCreate,
  EnrollmentImportResult,
  EnrollmentPage,
  EnrollmentUpdate,
  ForumPost,
  ForumPostAction,
  ForumPostPage,
  ForumTopic,
  ForumTopicAction,
  ForumTopicInput,
  ForumTopicPage,
  EmailIntegration,
  EmailSendResult,
  EmailSender,
  EmailSenderProvider,
  ContentReviewSetting,
  LiveClassPlatform,
  LiveClassRecordings,
  MeetingOptionsApplyResult,
  ModuleDocumentList,
  GoogleMeetMeetingOptions,
  MeetingAccountConnect,
  MeetingAccountList,
  MeetingAccountOverlap,
  MeetingAccountPlatform,
  MeetingAccountRemoved,
  MyMeetingAccount,
  LivePlatform,
  MicrosoftTeamsAvailability,
  MicrosoftTeamsCheck,
  MicrosoftTeamsConnect,
  MicrosoftTeamsDisconnect,
  MicrosoftTeamsIntegration,
  MicrosoftTeamsMeetingOptions,
  EmailTestResult,
  GoogleMeetAvailability,
  GoogleMeetConnect,
  GoogleMeetDisconnect,
  GoogleMeetIntegration,
  GradeReleaseResult,
  GradeSelectionRelease,
  GradeSelectionReleaseResult,
  Gradebook,
  GradingPolicy,
  GradingPolicyInput,
  GroupDetail,
  GroupInput,
  GroupMemberAddResult,
  GroupUpdate,
  LockResult,
  LoginRequest,
  LoginResponse,
  ManagedProgramList,
  MeResponse,
  Message,
  MessagePage,
  MessagingSummary,
  MyCertificates,
  MyCourseCertificates,
  MyGroupList,
  MyProgressList,
  NotificationPage,
  NotificationPreference,
  NotificationPreferences,
  Program,
  ProgramType,
  ProgramCreate,
  ProgramManager,
  ProgramManagerList,
  ProgramPage,
  ProgramUpdate,
  QualityReport,
  QuestionTextImport,
  QuestionTextImportResult,
  QuizAnswersSave,
  QuizAttemptResult,
  QuizAttemptSubmit,
  QuizFeedback,
  QuizQuestion,
  QuizQuestionInput,
  QuizQuestionList,
  QuizResultPage,
  ResourceFolder,
  ResourceFolderList,
  RiskLevel,
  RiskSort,
  RiskThresholds,
  RiskThresholdsInput,
  RubricTemplate,
  RubricTemplateInput,
  RubricTemplateList,
  ScormAvailability,
  ScormGradingMethod,
  ScormInspectionReport,
  ScormIntegration,
  ScormLaunch,
  ScormLaunchInput,
  ScormOverview,
  ScormReport,
  ScormResetResult,
  ScormSaveInput,
  ScormSaveResult,
  Section,
  SectionCreate,
  SectionList,
  SectionPage,
  SectionPrerequisiteList,
  SectionPrerequisites,
  SectionProgress,
  SectionUpdate,
  SessionRecording,
  SessionRecordingCheck,
  SessionRecordingInput,
  SessionRecordingList,
  SessionRecordingPlayback,
  StudentAssignmentStatus,
  StudentAssignmentSubmission,
  StudentGradebook,
  StudentGrades,
  StudentProgressPage,
  StudentQuizAttempt,
  StudentQuizAttemptSummary,
  StudyPackAnswerOutcome,
  StudyPackAnswerResult,
  StudyPackAttempt,
  StudyPackAttemptSummary,
  StudyPackBatchResult,
  StudyPackCourseRebuildResult,
  StudyPackCardState,
  StudyPackCardStateList,
  StudyPackCourseSummary,
  StudyPackEdit,
  StudyPackInReviewList,
  StudyPackInsights,
  StudyPackNote,
  StudyPackNoteList,
  StudyPackOverviewPage,
  StudyPackOverviewRow,
  StudyPackOverviewStatus,
  StudyPackProgress,
  StudyPackStaffView,
  StudyPackStudentModule,
  StudyPackStudentOutline,
  StudyPackTeamQuestionRequest,
  StudyPackTeamTermRequest,
  SyllabusAppliedCourse,
  SyllabusAppliedSubject,
  SyllabusApply,
  SyllabusPreview,
  Term,
  TermCreate,
  TermPage,
  TermUpdate,
  TutorGuideAction,
  TutorGuideResponse,
  TutorLanguage,
  TutorPracticeCheckResponse,
  UnreadCount,
  UserCreate,
  UserCreateResult,
  UserDetail,
  UserPage,
  UserUpdate,
} from './types';

export type PageRequest = { cursor?: string | null; limit?: number };

export type UserFilters = { q?: string; status?: 'active' | 'inactive' | ''; activation?: 'activated' | 'pending' | '' };

const user = (id: string) => `/users/${encodeURIComponent(id)}`;

function withPage(path: string, page?: PageRequest): string {
  const params = new URLSearchParams();
  if (page?.limit) params.set('limit', String(page.limit));
  if (page?.cursor) params.set('cursor', page.cursor);
  const query = params.toString();
  return query ? `${path}?${query}` : path;
}

const course = (id: string) => `/courses/${encodeURIComponent(id)}`;

/** Audit log filters as query parameters (one `action` per selected action). */
function auditQuery(filters: AuditLogFilters): string {
  const params = new URLSearchParams({ from: filters.from, to: filters.to });
  if (filters.actorId) params.set('actorId', filters.actorId);
  for (const action of filters.actions ?? []) params.append('action', action);
  if (filters.courseId) params.set('courseId', filters.courseId);
  if (filters.entityType) params.set('entityType', filters.entityType);
  if (filters.entityId) params.set('entityId', filters.entityId);
  return params.toString();
}

export type CourseFilters = { termId?: string; programId?: string; templateId?: string };

function withFilters(path: string, filters: CourseFilters): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) if (value) params.set(key, value);
  const query = params.toString();
  if (!query) return path;
  return path.includes('?') ? `${path}&${query}` : `${path}?${query}`;
}

/** Follows `nextCursor` until every page is loaded (bounded, for administration screens). */
export async function loadAll<T>(fetchPage: (page: PageRequest) => Promise<{ items: T[]; nextCursor: string | null }>, maxPages = 50): Promise<T[]> {
  const items: T[] = [];
  let cursor: string | null = null;
  for (let i = 0; i < maxPages; i += 1) {
    const page = await fetchPage({ limit: 100, cursor });
    items.push(...page.items);
    if (!page.nextCursor) break;
    cursor = page.nextCursor;
  }
  return items;
}
/** Query string from the defined values only. */
const rangeParams = (values: Record<string, string | null | undefined>) =>
  new URLSearchParams(Object.entries(values).filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1] !== '')).toString();
const activity = (courseId: string, activityId: string) => `${course(courseId)}/activities/${encodeURIComponent(activityId)}`;
const attempt = (courseId: string, attemptId: string) => `${course(courseId)}/attempts/${encodeURIComponent(attemptId)}`;
const sectionActivities = (courseId: string, sectionId: string) =>
  `${course(courseId)}/sections/${encodeURIComponent(sectionId)}/activities`;

/** Typed calls for the endpoints in packages/contract/openapi.yaml. Writes require the session's CSRF token. */
export const api = {
  login: (body: LoginRequest) => apiRequest<LoginResponse>('POST', '/auth/login', { body }),
  logout: (csrfToken: string) => apiRequest<void>('POST', '/auth/logout', { csrfToken }),
  csrfToken: () => apiRequest<CsrfTokenResponse>('GET', '/auth/csrf'),
  me: () => apiRequest<MeResponse>('GET', '/me'),

  listCourses: (page?: PageRequest, filters: CourseFilters = {}) => apiRequest<CoursePage>('GET', withFilters(withPage('/courses', page), filters)),
  getCourse: (id: string) => apiRequest<Course>('GET', course(id)),
  /** AP-044: the BCC list for an e-mail composed in the user's own e-mail application (instructors, administrators). */
  getCourseEmailRecipients: (id: string) => apiRequest<CourseEmailRecipients>('GET', `${course(id)}/email-recipients`),
  listSections: (id: string, page?: PageRequest) => apiRequest<SectionPage>('GET', withPage(`${course(id)}/sections`, page)),

  listPrograms: (page?: PageRequest) => apiRequest<ProgramPage>('GET', withPage('/programs', page)),
  createProgram: (body: ProgramCreate, csrfToken: string) => apiRequest<Program>('POST', '/programs', { body, csrfToken }),
  updateProgram: (id: string, body: ProgramUpdate, csrfToken: string) =>
    apiRequest<Program>('PUT', `/programs/${encodeURIComponent(id)}`, { body, csrfToken }),
  listTerms: (page?: PageRequest) => apiRequest<TermPage>('GET', withPage('/terms', page)),
  createTerm: (body: TermCreate, csrfToken: string) => apiRequest<Term>('POST', '/terms', { body, csrfToken }),
  updateTerm: (id: string, body: TermUpdate, csrfToken: string) => apiRequest<Term>('PUT', `/terms/${encodeURIComponent(id)}`, { body, csrfToken }),
  getCourseTemplate: (id: string) => apiRequest<CourseTemplateDetail>('GET', `/course-templates/${encodeURIComponent(id)}`),
  listCourseTemplates: (page?: PageRequest, programId?: string) => {
    const path = withPage('/course-templates', page);
    return apiRequest<CourseTemplatePage>('GET', programId ? `${path}${path.includes('?') ? '&' : '?'}programId=${encodeURIComponent(programId)}` : path);
  },
  listCourseTemplateVersions: (id: string) => apiRequest<CourseTemplateVersionList>('GET', `/course-templates/${encodeURIComponent(id)}/versions`),

  // Program-scoped academic management (grants are administrator-only; the API authorizes every subject change).
  myManagedPrograms: () => apiRequest<ManagedProgramList>('GET', '/me/managed-programs'),
  /** AP-PROG-01: administrators and the program's managers. */
  setProgramType: (programId: string, type: ProgramType, csrfToken: string) =>
    apiRequest<Program>('PUT', `/programs/${encodeURIComponent(programId)}/type`, { body: { type }, csrfToken }),
  listProgramManagers: (programId: string) => apiRequest<ProgramManagerList>('GET', `/programs/${encodeURIComponent(programId)}/managers`),
  grantProgramManager: (programId: string, email: string, csrfToken: string) =>
    apiRequest<ProgramManager>('POST', `/programs/${encodeURIComponent(programId)}/managers`, { body: { email }, csrfToken }),
  revokeProgramManager: (programId: string, userId: string, csrfToken: string) =>
    apiRequest<void>('DELETE', `/programs/${encodeURIComponent(programId)}/managers/${encodeURIComponent(userId)}`, { csrfToken }),
  createCourseTemplate: (body: CourseTemplateCreate, csrfToken: string) =>
    apiRequest<CourseTemplateVersion>('POST', '/course-templates', { body, csrfToken }),
  /** AP-SETUP-01: reads a syllabus file (never stored) and proposes modules with their topics. */
  previewCourseSyllabus: (courseId: string, file: File, csrfToken: string) => {
    const form = new FormData();
    form.append('file', file);
    return apiUpload<SyllabusPreview>(`${course(courseId)}/syllabus/preview`, form, csrfToken);
  },
  /** AP-SETUP-01: adds one section per module after the course's existing sections. */
  applyCourseSyllabus: (courseId: string, body: SyllabusApply, csrfToken: string) =>
    apiRequest<SyllabusAppliedCourse>('POST', `${course(courseId)}/syllabus/apply`, { body, csrfToken }),
  previewSubjectSyllabus: (templateId: string, file: File, csrfToken: string) => {
    const form = new FormData();
    form.append('file', file);
    return apiUpload<SyllabusPreview>(`/course-templates/${encodeURIComponent(templateId)}/syllabus/preview`, form, csrfToken);
  },
  /** AP-SETUP-01: saves a new subject version with one section per module after its current sections. */
  applySubjectSyllabus: (templateId: string, body: SyllabusApply & { baseVersion: number }, csrfToken: string) =>
    apiRequest<SyllabusAppliedSubject>('POST', `/course-templates/${encodeURIComponent(templateId)}/syllabus/apply`, { body, csrfToken }),
  createCourse: (body: CourseCreate, csrfToken: string) => apiRequest<Course>('POST', '/courses', { body, csrfToken }),
  /** AP-UX-01: who else can approve content of the course (names only). */
  courseReviewers: (courseId: string) => apiRequest<CourseReviewers>('GET', `${course(courseId)}/reviewers`),
  listEnrollments: (courseId: string, page?: PageRequest) => apiRequest<EnrollmentPage>('GET', withPage(`${course(courseId)}/enrollments`, page)),
  createEnrollment: (courseId: string, body: EnrollmentCreate, csrfToken: string) =>
    apiRequest<Enrollment>('POST', `${course(courseId)}/enrollments`, { body, csrfToken }),
  updateEnrollment: (courseId: string, enrollmentId: string, body: EnrollmentUpdate, csrfToken: string) =>
    apiRequest<Enrollment>('PUT', `${course(courseId)}/enrollments/${encodeURIComponent(enrollmentId)}`, { body, csrfToken }),
  deleteEnrollment: (courseId: string, enrollmentId: string, csrfToken: string) =>
    apiRequest<void>('DELETE', `${course(courseId)}/enrollments/${encodeURIComponent(enrollmentId)}`, { csrfToken }),

  // Course lifecycle (administrators). Every change names the course `version` it is based on.
  getCourseLifecycle: (id: string) => apiRequest<CourseLifecycle>('GET', `${course(id)}/lifecycle`),
  updateCourse: (id: string, body: CourseUpdate, csrfToken: string) => apiRequest<Course>('PUT', course(id), { body, csrfToken }),
  publishCourse: (id: string, version: number, csrfToken: string) => apiRequest<Course>('POST', `${course(id)}/publish`, { body: { version }, csrfToken }),
  unpublishCourse: (id: string, version: number, csrfToken: string) => apiRequest<Course>('POST', `${course(id)}/unpublish`, { body: { version }, csrfToken }),
  createSection: (id: string, body: SectionCreate, csrfToken: string) => apiRequest<Section>('POST', `${course(id)}/sections`, { body, csrfToken }),
  updateSection: (id: string, sectionId: string, body: SectionUpdate, csrfToken: string) =>
    apiRequest<Section>('PUT', `${course(id)}/sections/${encodeURIComponent(sectionId)}`, { body, csrfToken }),
  reorderSections: (id: string, sectionIds: string[], csrfToken: string) =>
    apiRequest<SectionList>('PUT', `${course(id)}/sections/order`, { body: { sectionIds }, csrfToken }),
  importEnrollments: (courseId: string, csv: string, options: { apply: boolean; identityConfirmed?: boolean }, csrfToken: string) =>
    apiRequest<EnrollmentImportResult>('POST', `${course(courseId)}/enrollments/import`, { body: { csv, ...options }, csrfToken }),

  // User accounts (administrators). Passwords and activation tokens are never returned by these reads.
  listUsers: (filters: UserFilters, page?: PageRequest) => {
    const path = withPage('/users', page);
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(filters)) if (value) params.set(key, value);
    const query = params.toString();
    return apiRequest<UserPage>('GET', query ? `${path}${path.includes('?') ? '&' : '?'}${query}` : path);
  },
  getUser: (id: string) => apiRequest<UserDetail>('GET', user(id)),

  // AP-AUDIT-01: the audit log (administrators). Recorded data arrives already redacted.
  listAuditLog: (filters: AuditLogFilters, page?: PageRequest) => {
    const path = withPage('/audit-log', page);
    const query = auditQuery(filters);
    return apiRequest<AuditLogPage>('GET', `${path}${path.includes('?') ? '&' : '?'}${query}`);
  },
  getAuditLogEntry: (id: string) => apiRequest<AuditLogEntryDetail>('GET', `/audit-log/${encodeURIComponent(id)}`),
  /** The filtered entries as a CSV Blob (same-origin, with the session cookie); 422 EXPORT_TOO_LARGE above 10,000. */
  exportAuditLogCsv: async (filters: AuditLogFilters) => {
    const response = await fetch(`${API_BASE}/audit-log/export.csv?${auditQuery(filters)}`, { credentials: 'same-origin', headers: { accept: 'text/csv' } });
    if (!response.ok) {
      const problem = await response.json().catch(() => null);
      throw new ApiError(response.status, problem && typeof problem === 'object' && 'status' in problem ? problem : null);
    }
    const disposition = response.headers.get('content-disposition') ?? '';
    const fileName = /filename="([^"]+)"/.exec(disposition)?.[1] ?? 'audit-log.csv';
    return { blob: await response.blob(), fileName };
  },
  createUser: (body: UserCreate, csrfToken: string) => apiRequest<UserCreateResult>('POST', '/users', { body, csrfToken }),
  updateUser: (id: string, body: UserUpdate, csrfToken: string) => apiRequest<UserDetail>('PUT', user(id), { body, csrfToken }),
  deactivateUser: (id: string, csrfToken: string) => apiRequest<UserDetail>('POST', `${user(id)}/deactivate`, { csrfToken }),
  reactivateUser: (id: string, csrfToken: string) => apiRequest<UserDetail>('POST', `${user(id)}/reactivate`, { csrfToken }),
  /** The caller has confirmed the person's identity (required by administrator handoff delivery, AP-DEMO-02). */
  issueInvitation: (id: string, csrfToken: string) =>
    apiRequest<AccountInvitation>('POST', `${user(id)}/invitations`, { csrfToken, body: { identityConfirmed: true } }),
  /** Public: the token travels in the request body only (never in a URL the server sees). */
  previewActivation: (token: string) => apiRequest<ActivationPreview>('POST', '/auth/activation/preview', { body: { token } }),
  activateAccount: (token: string, password: string) => apiRequest<void>('POST', '/auth/activate', { body: { token, password } }),

  listActivities: (courseId: string, sectionId: string, page?: PageRequest) =>
    apiRequest<ActivityPage>('GET', withPage(sectionActivities(courseId, sectionId), page)),
  createActivity: (courseId: string, sectionId: string, body: ActivityCreate, csrfToken: string) =>
    apiRequest<Activity>('POST', sectionActivities(courseId, sectionId), { body, csrfToken }),
  getActivity: (courseId: string, activityId: string) => apiRequest<Activity>('GET', activity(courseId, activityId)),
  /** AP-029: content quality report of the whole course, or of one activity (read-only, computed on demand). */
  courseQuality: (courseId: string) => apiRequest<QualityReport>('GET', `${course(courseId)}/quality`),
  activityQuality: (courseId: string, activityId: string) => apiRequest<QualityReport>('GET', `${activity(courseId, activityId)}/quality`),
  updateActivity: (courseId: string, activityId: string, body: ActivityUpdate, csrfToken: string) =>
    apiRequest<Activity>('PUT', activity(courseId, activityId), { body, csrfToken }),
  submitActivity: (courseId: string, activityId: string, csrfToken: string) =>
    apiRequest<Activity>('POST', `${activity(courseId, activityId)}/submit`, { csrfToken }),
  reviewActivity: (courseId: string, activityId: string, body: ActivityReviewDecision, csrfToken: string) =>
    apiRequest<Activity>('POST', `${activity(courseId, activityId)}/review`, { body, csrfToken }),
  // AP-REBUILD-01: publishing without a second person while content review is off, and each module's main document.
  contentReview: () => apiRequest<ContentReviewSetting>('GET', '/content-review'),
  setContentReview: (required: boolean, csrfToken: string) => apiRequest<ContentReviewSetting>('PUT', '/content-review', { body: { required }, csrfToken }),
  publishActivity: (courseId: string, activityId: string, csrfToken: string) => apiRequest<Activity>('POST', `${activity(courseId, activityId)}/publish`, { csrfToken }),
  moduleDocuments: (courseId: string) => apiRequest<ModuleDocumentList>('GET', `${course(courseId)}/module-documents`),

  // Quizzes. Question lists (with answer keys) and results are staff-only; the API grades every attempt.
  listQuizQuestions: (courseId: string, quizId: string) => apiRequest<QuizQuestionList>('GET', `${activity(courseId, quizId)}/questions`),
  addQuizQuestion: (courseId: string, quizId: string, body: QuizQuestionInput, csrfToken: string) =>
    apiRequest<QuizQuestion>('POST', `${activity(courseId, quizId)}/questions`, { body, csrfToken }),
  removeQuizQuestion: (courseId: string, quizId: string, questionId: string, csrfToken: string) =>
    apiRequest<void>('DELETE', `${activity(courseId, quizId)}/questions/${encodeURIComponent(questionId)}`, { csrfToken }),
  listQuizResults: (courseId: string, quizId: string, page?: PageRequest) =>
    apiRequest<QuizResultPage>('GET', withPage(`${activity(courseId, quizId)}/results`, page)),
  getQuizResult: (courseId: string, quizId: string, attemptId: string) =>
    apiRequest<QuizAttemptResult>('GET', `${activity(courseId, quizId)}/results/${encodeURIComponent(attemptId)}`),
  startQuizAttempt: (courseId: string, quizId: string, csrfToken: string) =>
    apiRequest<StudentQuizAttempt>('POST', `${activity(courseId, quizId)}/attempts`, { csrfToken }),
  myQuizAttempts: (courseId: string, quizId: string) => apiRequest<StudentQuizAttemptSummary>('GET', `${activity(courseId, quizId)}/attempts/mine`),
  getQuizAttempt: (courseId: string, attemptId: string) => apiRequest<StudentQuizAttempt>('GET', attempt(courseId, attemptId)),
  saveQuizAnswers: (courseId: string, attemptId: string, body: QuizAnswersSave, csrfToken: string) =>
    apiRequest<StudentQuizAttempt>('PUT', `${attempt(courseId, attemptId)}/answers`, { body, csrfToken }),
  submitQuizAttempt: (courseId: string, attemptId: string, body: QuizAttemptSubmit, csrfToken: string) =>
    apiRequest<StudentQuizAttempt>('POST', `${attempt(courseId, attemptId)}/submit`, { body, csrfToken }),

  // Assignments and grades. The API calculates every grade; the browser only displays them.
  submitAssignment: (courseId: string, activityId: string, body: string, csrfToken: string) =>
    apiRequest<StudentAssignmentSubmission>('POST', `${activity(courseId, activityId)}/submissions`, { body: { body }, csrfToken }),
  myAssignmentStatus: (courseId: string, activityId: string) =>
    apiRequest<StudentAssignmentStatus>('GET', `${activity(courseId, activityId)}/submissions/mine`),
  listSubmissions: (courseId: string, activityId: string, page?: PageRequest) =>
    apiRequest<AssignmentSubmissionPage>('GET', withPage(`${activity(courseId, activityId)}/submissions`, page)),
  getSubmission: (courseId: string, activityId: string, submissionId: string) =>
    apiRequest<AssignmentSubmissionDetail>('GET', `${activity(courseId, activityId)}/submissions/${encodeURIComponent(submissionId)}`),
  gradeSubmission: (courseId: string, activityId: string, submissionId: string, body: AssignmentGradeInput, csrfToken: string) =>
    apiRequest<AssignmentSubmissionDetail>('PUT', `${activity(courseId, activityId)}/submissions/${encodeURIComponent(submissionId)}/grade`, {
      body,
      csrfToken,
    }),
  releaseGrades: (courseId: string, activityId: string, csrfToken: string) =>
    apiRequest<GradeReleaseResult>('POST', `${activity(courseId, activityId)}/grades/release`, { csrfToken }),
  getGradebook: (courseId: string, page?: PageRequest) => apiRequest<Gradebook>('GET', withPage(`${course(courseId)}/gradebook`, page)),
  myGrades: (courseId: string) => apiRequest<StudentGrades>('GET', `${course(courseId)}/grades/mine`),
  // Certificates (AP-024): eligibility, issuance and verification are decided by the API.
  getCertificatePolicy: (courseId: string) => apiRequest<CertificatePolicy>('GET', `${course(courseId)}/certificate-policy`),
  saveCertificatePolicy: (courseId: string, body: CertificatePolicyInput, csrfToken: string) =>
    apiRequest<CertificatePolicy>('PUT', `${course(courseId)}/certificate-policy`, { body, csrfToken }),
  getCertificateEligibility: (courseId: string) => apiRequest<CourseCertificateEligibility>('GET', `${course(courseId)}/certificates/eligibility`),
  listCourseCertificates: (courseId: string) => apiRequest<CertificateList>('GET', `${course(courseId)}/certificates`),
  issueCertificate: (courseId: string, userId: string, csrfToken: string) =>
    apiRequest<Certificate>('POST', `${course(courseId)}/certificates`, { body: { userId }, csrfToken }),
  revokeCertificate: (courseId: string, certificateId: string, reason: string, csrfToken: string) =>
    apiRequest<Certificate>('POST', `${course(courseId)}/certificates/${certificateId}/revoke`, { body: { reason }, csrfToken }),
  myCourseCertificates: (courseId: string) => apiRequest<MyCourseCertificates>('GET', `${course(courseId)}/certificates/mine`),
  myCertificates: () => apiRequest<MyCertificates>('GET', '/me/certificates'),
  getCertificate: (certificateId: string) => apiRequest<Certificate>('GET', `/certificates/${certificateId}`),
  listAllCertificates: (filter: { status?: 'issued' | 'revoked'; cursor?: string } = {}) => {
    const params = new URLSearchParams({ limit: '100', ...(filter.status ? { status: filter.status } : {}), ...(filter.cursor ? { cursor: filter.cursor } : {}) });
    return apiRequest<CertificatePage>('GET', `/certificates?${params.toString()}`);
  },
  verifyCertificate: (token: string) => apiRequest<CertificateVerification>('GET', `/certificates/verify/${encodeURIComponent(token)}`),
  /** The certificate PDF as a Blob (same-origin, with the session cookie); the browser saves it. */
  downloadCertificatePdf: async (certificateId: string) => {
    const response = await fetch(`${API_BASE}/certificates/${certificateId}/pdf`, { credentials: 'same-origin', headers: { accept: 'application/pdf' } });
    if (!response.ok) {
      const problem = await response.json().catch(() => null);
      throw new ApiError(response.status, problem && typeof problem === 'object' && 'status' in problem ? problem : null);
    }
    const disposition = response.headers.get('content-disposition') ?? '';
    return { blob: await response.blob(), fileName: /filename="([^"]+)"/.exec(disposition)?.[1] ?? 'certificate.pdf' };
  },

  // Announcements and academic calendar (AP-025): visibility, scheduling and read state are decided by the API.
  listCourseAnnouncements: (courseId: string, filter: { status?: 'all' | AnnouncementStatus; cursor?: string | null } = {}) =>
    apiRequest<AnnouncementPage>('GET', `${course(courseId)}/announcements?${rangeParams({ limit: '50', status: filter.status, cursor: filter.cursor })}`),
  listInstitutionAnnouncements: (filter: { status?: 'all' | AnnouncementStatus; cursor?: string | null } = {}) =>
    apiRequest<AnnouncementPage>('GET', `/announcements?${rangeParams({ limit: '50', status: filter.status, cursor: filter.cursor })}`),
  myAnnouncements: (page: { limit?: number; cursor?: string | null } = {}) =>
    apiRequest<AnnouncementPage>('GET', `/me/announcements?${rangeParams({ limit: String(page.limit ?? 20), cursor: page.cursor })}`),
  myUnreadCount: () => apiRequest<UnreadCount>('GET', '/me/announcements/unread-count'),
  getAnnouncement: (announcementId: string) => apiRequest<Announcement>('GET', `/announcements/${encodeURIComponent(announcementId)}`),
  markAnnouncementRead: (announcementId: string, csrfToken: string) =>
    apiRequest<void>('PUT', `/announcements/${encodeURIComponent(announcementId)}/read`, { csrfToken }),
  createCourseAnnouncement: (courseId: string, body: AnnouncementInput, csrfToken: string) =>
    apiRequest<Announcement>('POST', `${course(courseId)}/announcements`, { body, csrfToken }),
  createInstitutionAnnouncement: (body: AnnouncementInput, csrfToken: string) => apiRequest<Announcement>('POST', '/announcements', { body, csrfToken }),
  updateAnnouncement: (announcementId: string, body: AnnouncementUpdate, csrfToken: string) =>
    apiRequest<Announcement>('PUT', `/announcements/${encodeURIComponent(announcementId)}`, { body, csrfToken }),
  publishAnnouncement: (announcementId: string, publishAt: string | null, csrfToken: string) =>
    apiRequest<Announcement>('POST', `/announcements/${encodeURIComponent(announcementId)}/publish`, { body: publishAt ? { publishAt } : {}, csrfToken }),
  unscheduleAnnouncement: (announcementId: string, csrfToken: string) =>
    apiRequest<Announcement>('POST', `/announcements/${encodeURIComponent(announcementId)}/unschedule`, { csrfToken }),
  archiveAnnouncement: (announcementId: string, csrfToken: string) =>
    apiRequest<Announcement>('POST', `/announcements/${encodeURIComponent(announcementId)}/archive`, { csrfToken }),
  courseCalendar: (courseId: string, range: { from: string; to: string }) =>
    apiRequest<Calendar>('GET', `${course(courseId)}/calendar?${rangeParams(range)}`),
  myCalendar: (range: { from: string; to: string; courseId?: string | null }) => apiRequest<Calendar>('GET', `/me/calendar?${rangeParams(range)}`),
  institutionEvents: (range: { from: string; to: string }) => apiRequest<CalendarEventList>('GET', `/calendar/events?${rangeParams(range)}`),
  createCourseEvent: (courseId: string, body: CalendarEventInput, csrfToken: string) =>
    apiRequest<CalendarEvent>('POST', `${course(courseId)}/calendar/events`, { body, csrfToken }),
  createInstitutionEvent: (body: CalendarEventInput, csrfToken: string) => apiRequest<CalendarEvent>('POST', '/calendar/events', { body, csrfToken }),
  updateEvent: (eventId: string, body: CalendarEventInput, csrfToken: string) =>
    apiRequest<CalendarEvent>('PUT', `/calendar/events/${encodeURIComponent(eventId)}`, { body, csrfToken }),
  cancelEvent: (eventId: string, csrfToken: string) => apiRequest<CalendarEvent>('POST', `/calendar/events/${encodeURIComponent(eventId)}/cancel`, { csrfToken }),
  deleteEvent: (eventId: string, csrfToken: string) => apiRequest<void>('DELETE', `/calendar/events/${encodeURIComponent(eventId)}`, { csrfToken }),
  // AP-RUBRIC-02 rubric templates: course templates (assignment authors) and shared ones (administrators).
  courseRubricTemplates: (courseId: string) => apiRequest<RubricTemplateList>('GET', `${course(courseId)}/rubric-templates`),
  createCourseRubricTemplate: (courseId: string, body: RubricTemplateInput, csrfToken: string) =>
    apiRequest<RubricTemplate>('POST', `${course(courseId)}/rubric-templates`, { body, csrfToken }),
  updateCourseRubricTemplate: (courseId: string, templateId: string, body: RubricTemplateInput, csrfToken: string) =>
    apiRequest<RubricTemplate>('PUT', `${course(courseId)}/rubric-templates/${encodeURIComponent(templateId)}`, { body, csrfToken }),
  deleteCourseRubricTemplate: (courseId: string, templateId: string, csrfToken: string) =>
    apiRequest<void>('DELETE', `${course(courseId)}/rubric-templates/${encodeURIComponent(templateId)}`, { csrfToken }),
  sharedRubricTemplates: () => apiRequest<RubricTemplateList>('GET', '/rubric-templates'),
  createSharedRubricTemplate: (body: RubricTemplateInput, csrfToken: string) => apiRequest<RubricTemplate>('POST', '/rubric-templates', { body, csrfToken }),
  updateSharedRubricTemplate: (templateId: string, body: RubricTemplateInput, csrfToken: string) =>
    apiRequest<RubricTemplate>('PUT', `/rubric-templates/${encodeURIComponent(templateId)}`, { body, csrfToken }),
  deleteSharedRubricTemplate: (templateId: string, csrfToken: string) => apiRequest<void>('DELETE', `/rubric-templates/${encodeURIComponent(templateId)}`, { csrfToken }),
  applyRubricTemplate: (courseId: string, activityId: string, templateId: string, csrfToken: string) =>
    apiRequest<Activity>('POST', `${course(courseId)}/activities/${encodeURIComponent(activityId)}/rubric-template`, { body: { templateId }, csrfToken }),
  // AP-MEET-01 class recordings (links hosted elsewhere); the API decides who may see or manage them.
  // AP-MEET-08: a fresh short-lived link for the player page of a Teams recording.
  recordingPlayback: (eventId: string, recordingId: string) =>
    apiRequest<SessionRecordingPlayback>('GET', `/calendar/events/${encodeURIComponent(eventId)}/recordings/${encodeURIComponent(recordingId)}/playback`),
  courseRecordings: (courseId: string) => apiRequest<CourseRecordings>('GET', `${course(courseId)}/recordings`),
  addRecording: (eventId: string, body: SessionRecordingInput, csrfToken: string) =>
    apiRequest<SessionRecording>('POST', `/calendar/events/${encodeURIComponent(eventId)}/recordings`, { body, csrfToken }),
  updateRecording: (eventId: string, recordingId: string, body: SessionRecordingInput, csrfToken: string) =>
    apiRequest<SessionRecording>('PUT', `/calendar/events/${encodeURIComponent(eventId)}/recordings/${encodeURIComponent(recordingId)}`, { body, csrfToken }),
  removeRecording: (eventId: string, recordingId: string, csrfToken: string) =>
    apiRequest<void>('DELETE', `/calendar/events/${encodeURIComponent(eventId)}/recordings/${encodeURIComponent(recordingId)}`, { csrfToken }),
  reorderRecordings: (eventId: string, recordingIds: string[], csrfToken: string) =>
    apiRequest<SessionRecordingList>('PUT', `/calendar/events/${encodeURIComponent(eventId)}/recordings/order`, { body: { recordingIds }, csrfToken }),
  // AP-MEET-02 Google Meet automation (one organizer account; inert until configured on the server).
  createSessionMeet: (eventId: string, csrfToken: string) => apiRequest<CalendarEvent>('POST', `/calendar/events/${encodeURIComponent(eventId)}/meet`, { csrfToken }),
  checkSessionRecordings: (eventId: string, csrfToken: string) =>
    apiRequest<SessionRecordingCheck>('POST', `/calendar/events/${encodeURIComponent(eventId)}/recordings/check`, { csrfToken }),
  googleMeetIntegration: () => apiRequest<GoogleMeetIntegration>('GET', '/integrations/google-meet'),
  googleMeetAvailability: () => apiRequest<GoogleMeetAvailability>('GET', '/integrations/google-meet/availability'),
  connectGoogleMeet: (csrfToken: string) => apiRequest<GoogleMeetConnect>('POST', '/integrations/google-meet/connect', { csrfToken }),
  disconnectGoogleMeet: (csrfToken: string) => apiRequest<GoogleMeetDisconnect>('DELETE', '/integrations/google-meet', { csrfToken }),
  // AP-MEET-03 the live-class platform and Microsoft Teams (inert until configured and connected).
  liveClassPlatform: () => apiRequest<LiveClassPlatform>('GET', '/integrations/live-class-platform'),
  setLiveClassPlatform: (platform: LivePlatform, csrfToken: string) => apiRequest<LiveClassPlatform>('PUT', '/integrations/live-class-platform', { csrfToken, body: { platform } }),
  microsoftTeamsIntegration: () => apiRequest<MicrosoftTeamsIntegration>('GET', '/integrations/microsoft-teams'),
  microsoftTeamsAvailability: () => apiRequest<MicrosoftTeamsAvailability>('GET', '/integrations/microsoft-teams/availability'),
  connectMicrosoftTeams: (csrfToken: string) => apiRequest<MicrosoftTeamsConnect>('POST', '/integrations/microsoft-teams/connect', { csrfToken }),
  disconnectMicrosoftTeams: (csrfToken: string) => apiRequest<MicrosoftTeamsDisconnect>('DELETE', '/integrations/microsoft-teams', { csrfToken }),
  // AP-MEET-06: the lobby and presenter settings, applying them to upcoming classes (some per request) and the check.
  setMicrosoftTeamsMeetingOptions: (options: MicrosoftTeamsMeetingOptions, csrfToken: string) =>
    apiRequest<MicrosoftTeamsMeetingOptions>('PUT', '/integrations/microsoft-teams/meeting-options', { csrfToken, body: options }),
  applyMicrosoftTeamsMeetingOptions: (after: string | null, csrfToken: string) =>
    apiRequest<MeetingOptionsApplyResult>('POST', '/integrations/microsoft-teams/meeting-options/apply', { csrfToken, body: { after } }),
  // AP-REBUILD-01: automatic recording in Google Meet, and how recordings reach students.
  setGoogleMeetMeetingOptions: (options: GoogleMeetMeetingOptions, csrfToken: string) =>
    apiRequest<GoogleMeetMeetingOptions>('PUT', '/integrations/google-meet/meeting-options', { csrfToken, body: options }),
  applyGoogleMeetMeetingOptions: (after: string | null, csrfToken: string) =>
    apiRequest<MeetingOptionsApplyResult>('POST', '/integrations/google-meet/meeting-options/apply', { csrfToken, body: { after } }),
  liveClassRecordings: () => apiRequest<LiveClassRecordings>('GET', '/integrations/live-class-recordings'),
  setLiveClassRecordings: (visibility: LiveClassRecordings['visibility'], csrfToken: string) =>
    apiRequest<LiveClassRecordings>('PUT', '/integrations/live-class-recordings', { csrfToken, body: { visibility } }),
  setRecordingVisibility: (eventId: string, recordingId: string, visibleToStudents: boolean, csrfToken: string) =>
    apiRequest<SessionRecording>('PUT', `/calendar/events/${encodeURIComponent(eventId)}/recordings/${encodeURIComponent(recordingId)}/visibility`, { csrfToken, body: { visibleToStudents } }),
  checkMicrosoftTeams: (csrfToken: string) => apiRequest<MicrosoftTeamsCheck>('POST', '/integrations/microsoft-teams/check', { csrfToken }),
  createSessionTeams: (eventId: string, csrfToken: string) => apiRequest<CalendarEvent>('POST', `/calendar/events/${encodeURIComponent(eventId)}/teams`, { csrfToken }),
  // AP-MEET-04 people's own meeting accounts: the caller's, whether the hosting account is busy, and the administrators' list.
  myMeetingAccount: () => apiRequest<MyMeetingAccount>('GET', '/me/meeting-account'),
  connectMyMeetingAccount: (csrfToken: string) => apiRequest<MeetingAccountConnect>('POST', '/me/meeting-account/connect', { csrfToken }),
  disconnectMyMeetingAccount: (platform: MeetingAccountPlatform, csrfToken: string) => apiRequest<MeetingAccountRemoved>('DELETE', `/me/meeting-account/${platform}`, { csrfToken }),
  meetingAccountOverlap: ({ startsAt, endsAt, eventId }: { startsAt: string; endsAt: string; eventId?: string }) =>
    apiRequest<MeetingAccountOverlap>('GET', `/me/meeting-account/overlap?${new URLSearchParams({ startsAt, endsAt, ...(eventId ? { eventId } : {}) })}`),
  meetingAccounts: () => apiRequest<MeetingAccountList>('GET', '/integrations/meeting-accounts'),
  revokeMeetingAccount: (accountId: string, csrfToken: string) => apiRequest<MeetingAccountRemoved>('DELETE', `/integrations/meeting-accounts/${encodeURIComponent(accountId)}`, { csrfToken }),
  // AP-MAIL-01 email notifications from the connected Google account (administrators).
  emailIntegration: () => apiRequest<EmailIntegration>('GET', '/integrations/email'),
  setEmailNotifications: (enabled: boolean, csrfToken: string) => apiRequest<EmailIntegration>('PUT', '/integrations/email', { csrfToken, body: { enabled } }),
  sendTestEmail: (csrfToken: string) => apiRequest<EmailTestResult>('POST', '/integrations/email/test', { csrfToken }),
  // AP-MAIL-02: "Send from": Google or Microsoft (accounts connected with their send permission).
  emailSender: () => apiRequest<EmailSender>('GET', '/integrations/email/sender'),
  setEmailSender: (sender: EmailSenderProvider, csrfToken: string) => apiRequest<EmailSender>('PUT', '/integrations/email/sender', { csrfToken, body: { sender } }),
  sendWaitingEmails: (csrfToken: string) => apiRequest<EmailSendResult>('POST', '/integrations/email/send-waiting', { csrfToken }),

  // Messaging and notifications (AP-026): who may read or write is decided by the API on every request.
  messagingSummary: () => apiRequest<MessagingSummary>('GET', '/me/messaging/summary'),
  myConversations: (cursor?: string | null) => apiRequest<ConversationPage>('GET', `/me/conversations?${rangeParams({ limit: '50', cursor })}`),
  courseMessaging: (courseId: string) => apiRequest<CourseMessaging>('GET', `${course(courseId)}/messaging`),
  openDirectConversation: (courseId: string, recipientUserId: string, csrfToken: string) =>
    apiRequest<Conversation>('POST', `${course(courseId)}/conversations`, { body: { recipientUserId }, csrfToken }),
  openCourseConversation: (courseId: string, csrfToken: string) => apiRequest<Conversation>('POST', `${course(courseId)}/course-conversation`, { csrfToken }),
  getConversation: (conversationId: string) => apiRequest<Conversation>('GET', `/conversations/${encodeURIComponent(conversationId)}`),
  listMessages: (conversationId: string, page: { before?: number; after?: number; limit?: number } = {}) =>
    apiRequest<MessagePage>(
      'GET',
      `/conversations/${encodeURIComponent(conversationId)}/messages?${rangeParams({
        limit: String(page.limit ?? 30),
        before: page.before === undefined ? undefined : String(page.before),
        after: page.after === undefined ? undefined : String(page.after),
      })}`,
    ),
  sendMessage: (conversationId: string, body: string, clientMessageId: string, csrfToken: string) =>
    apiRequest<Message>('POST', `/conversations/${encodeURIComponent(conversationId)}/messages`, { body: { body, clientMessageId }, csrfToken }),
  markConversationRead: (conversationId: string, upToSeq: number, csrfToken: string) =>
    apiRequest<void>('PUT', `/conversations/${encodeURIComponent(conversationId)}/read`, { body: { upToSeq }, csrfToken }),
  hideMessage: (conversationId: string, messageId: string, csrfToken: string) =>
    apiRequest<Message>('POST', `/conversations/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(messageId)}/hide`, { csrfToken }),
  setConversationLock: (conversationId: string, locked: boolean, csrfToken: string) =>
    apiRequest<LockResult>('POST', `/conversations/${encodeURIComponent(conversationId)}/${locked ? 'lock' : 'unlock'}`, { csrfToken }),
  adminCourseConversations: () => apiRequest<AdminCourseConversationList>('GET', '/admin/messaging/courses'),
  myNotifications: (filter: { cursor?: string | null; unread?: boolean } = {}) =>
    apiRequest<NotificationPage>('GET', `/me/notifications?${rangeParams({ limit: '20', cursor: filter.cursor, unread: filter.unread ? 'true' : undefined })}`),
  markNotificationRead: (notificationId: string, csrfToken: string) =>
    apiRequest<void>('PUT', `/me/notifications/${encodeURIComponent(notificationId)}/read`, { csrfToken }),
  markAllNotificationsRead: (csrfToken: string) => apiRequest<{ updated: number }>('POST', '/me/notifications/read-all', { csrfToken }),
  // AP-NOTIF-01: the caller's own notification preferences (in-app channel).
  myNotificationPreferences: () => apiRequest<NotificationPreferences>('GET', '/me/notification-preferences'),
  updateNotificationPreferences: (preferences: NotificationPreference[], csrfToken: string) =>
    apiRequest<NotificationPreferences>('PUT', '/me/notification-preferences', { csrfToken, body: { preferences } }),

  // Course discussion forums (AP-027): access, visibility, edit windows and moderation are decided by the API.
  forumTopics: (courseId: string, filter: { cursor?: string | null; q?: string | null } = {}) =>
    apiRequest<ForumTopicPage>('GET', `${course(courseId)}/forum/topics?${rangeParams({ limit: '20', cursor: filter.cursor, q: filter.q })}`),
  createForumTopic: (courseId: string, body: ForumTopicInput, csrfToken: string) =>
    apiRequest<ForumTopic>('POST', `${course(courseId)}/forum/topics`, { body, csrfToken }),
  getForumTopic: (topicId: string) => apiRequest<ForumTopic>('GET', `/forum/topics/${encodeURIComponent(topicId)}`),
  updateForumTopic: (topicId: string, body: { title?: string; body?: string }, csrfToken: string) =>
    apiRequest<ForumTopic>('PATCH', `/forum/topics/${encodeURIComponent(topicId)}`, { body, csrfToken }),
  moderateForumTopic: (topicId: string, action: ForumTopicAction, csrfToken: string) =>
    apiRequest<ForumTopic>('POST', `/forum/topics/${encodeURIComponent(topicId)}/moderation`, { body: { action }, csrfToken }),
  forumPosts: (topicId: string, after?: number | null) =>
    apiRequest<ForumPostPage>('GET', `/forum/topics/${encodeURIComponent(topicId)}/posts?${rangeParams({ limit: '20', after: after == null ? undefined : String(after) })}`),
  createForumPost: (topicId: string, body: { body: string; clientRequestId: string; parentPostId?: string }, csrfToken: string) =>
    apiRequest<ForumPost>('POST', `/forum/topics/${encodeURIComponent(topicId)}/posts`, { body, csrfToken }),
  updateForumPost: (postId: string, body: string, csrfToken: string) =>
    apiRequest<ForumPost>('PATCH', `/forum/posts/${encodeURIComponent(postId)}`, { body: { body }, csrfToken }),
  moderateForumPost: (postId: string, action: ForumPostAction, csrfToken: string) =>
    apiRequest<ForumPost>('POST', `/forum/posts/${encodeURIComponent(postId)}/moderation`, { body: { action }, csrfToken }),
  adminForumCourses: () => apiRequest<AdminForumCourseList>('GET', '/admin/forums/courses'),
  markForumTopicRead: (topicId: string, csrfToken: string) => apiRequest<void>('PUT', `/forum/topics/${encodeURIComponent(topicId)}/read`, { csrfToken }),

  // Student groups (AP-028): membership, access and every group rule are decided by the API.
  courseGroups: (courseId: string) => apiRequest<CourseGroupList>('GET', `${course(courseId)}/groups`),
  myGroups: () => apiRequest<MyGroupList>('GET', '/me/groups'),
  createGroup: (courseId: string, body: GroupInput, csrfToken: string) => apiRequest<GroupDetail>('POST', `${course(courseId)}/groups`, { body, csrfToken }),
  getGroup: (groupId: string) => apiRequest<GroupDetail>('GET', `/groups/${encodeURIComponent(groupId)}`),
  updateGroup: (groupId: string, body: GroupUpdate, csrfToken: string) => apiRequest<GroupDetail>('PATCH', `/groups/${encodeURIComponent(groupId)}`, { body, csrfToken }),
  addGroupMembers: (groupId: string, userIds: string[], csrfToken: string) =>
    apiRequest<GroupMemberAddResult>('POST', `/groups/${encodeURIComponent(groupId)}/members`, { body: { userIds }, csrfToken }),
  removeGroupMember: (groupId: string, userId: string, csrfToken: string) =>
    apiRequest<{ removed: boolean }>('DELETE', `/groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(userId)}`, { csrfToken }),
  setGroupArchived: (groupId: string, archived: boolean, csrfToken: string) =>
    apiRequest<GroupDetail>('POST', `/groups/${encodeURIComponent(groupId)}/${archived ? 'archive' : 'restore'}`, { csrfToken }),
  groupTopics: (groupId: string, filter: { cursor?: string | null; q?: string | null } = {}) =>
    apiRequest<ForumTopicPage>('GET', `/groups/${encodeURIComponent(groupId)}/topics?${rangeParams({ limit: '20', cursor: filter.cursor, q: filter.q })}`),
  createGroupTopic: (groupId: string, body: ForumTopicInput, csrfToken: string) =>
    apiRequest<ForumTopic>('POST', `/groups/${encodeURIComponent(groupId)}/topics`, { body, csrfToken }),
  adminGroups: () => apiRequest<AdminGroupOverview>('GET', '/admin/groups'),

  // Advanced gradebook (AP-023): every calculation and permission check happens in the API.
  getGradingPolicy: (courseId: string) => apiRequest<GradingPolicy>('GET', `${course(courseId)}/grading-policy`),
  saveGradingPolicy: (courseId: string, body: GradingPolicyInput, csrfToken: string) =>
    apiRequest<GradingPolicy>('PUT', `${course(courseId)}/grading-policy`, { body, csrfToken }),
  getStudentGradebook: (courseId: string, userId: string) => apiRequest<StudentGradebook>('GET', `${course(courseId)}/gradebook/students/${userId}`),
  releaseSelectedGrades: (courseId: string, body: GradeSelectionRelease, csrfToken: string) =>
    apiRequest<GradeSelectionReleaseResult>('POST', `${course(courseId)}/grades/release`, { body, csrfToken }),
  /** The CSV as a Blob (same-origin, sent with the session cookie); the browser saves it as a file. */
  exportGradebookCsv: async (courseId: string) => {
    const response = await fetch(`${API_BASE}${course(courseId)}/gradebook/export.csv`, { credentials: 'same-origin', headers: { accept: 'text/csv' } });
    if (!response.ok) {
      const problem = await response.json().catch(() => null);
      throw new ApiError(response.status, problem && typeof problem === 'object' && 'status' in problem ? problem : null);
    }
    const disposition = response.headers.get('content-disposition') ?? '';
    const fileName = /filename="([^"]+)"/.exec(disposition)?.[1] ?? 'gradebook.csv';
    return { blob: await response.blob(), fileName };
  },

  /** AP-038B: validates a course package (the parsed file) and describes its import; nothing is written. */
  previewCourseImport: (pkg: unknown, csrfToken: string) => apiRequest<CourseImportPreview>('POST', '/course-imports/preview', { body: pkg, csrfToken }),
  /**
   * AP-038C2C: validates a course archive (.zip) on the API and previews its import; administrators only. The file is
   * sent as it is (never read or unpacked in the browser) and nothing is imported or stored.
   */
  previewCourseArchive: (file: File, csrfToken: string) => {
    const form = new FormData();
    form.append('file', file);
    return apiUpload<CourseArchivePreviewReport>('/course-imports/archive/preview', form, csrfToken);
  },
  /** AP-038C2F: whether this server accepts archive imports (ARCHIVE_IMPORT_ENABLED); administrators only. */
  getCourseArchiveImportAvailability: () => apiRequest<CourseArchiveImportAvailability>('GET', '/course-imports/archive/availability'),
  /**
   * AP-038C2E: imports a course archive as a NEW draft course (feature-gated). The file is sent as it is, with the API's
   * own form fields; the API validates the archive again and never trusts an earlier preview.
   */
  importCourseArchive: (file: File, fields: Omit<CourseArchiveImportRequest, 'file'>, csrfToken: string) => {
    const form = new FormData();
    for (const [name, value] of Object.entries(fields)) if (typeof value === 'string' && value !== '') form.append(name, value);
    form.append('file', file);
    return apiUpload<CourseArchiveImportResult>('/course-imports/archive', form, csrfToken);
  },
  /** AP-038B: imports a validated package as a new draft course. */
  importCourse: (body: CourseImportRequest, csrfToken: string) => apiRequest<CourseImportResult>('POST', '/course-imports', { body, csrfToken }),
  /** AP-038A: the course content package as a Blob (same-origin, with the session cookie); the browser saves it as a file. */
  exportCoursePackage: async (courseId: string) => {
    const response = await fetch(`${API_BASE}${course(courseId)}/export`, { credentials: 'same-origin', headers: { accept: 'application/json' } });
    if (!response.ok) {
      const problem = await response.json().catch(() => null);
      throw new ApiError(response.status, problem && typeof problem === 'object' && 'status' in problem ? problem : null);
    }
    const disposition = response.headers.get('content-disposition') ?? '';
    const fileName = /filename="([^"]+)"/.exec(disposition)?.[1] ?? 'course.academiapath.json';
    return { blob: await response.blob(), fileName };
  },
  /**
   * AP-038C1E: the course ZIP archive (course.json, its document files and a manifest) as a Blob. A failed request
   * throws the API's problem; a response that is not a ZIP (wrong type or no ZIP signature) is never saved as one.
   */
  exportCourseArchive: async (courseId: string, signal?: AbortSignal) => {
    const response = await fetch(`${API_BASE}${course(courseId)}/export/archive`, {
      credentials: 'same-origin',
      headers: { accept: 'application/zip, application/problem+json' },
      signal,
    });
    if (!response.ok) {
      const problem = await response.json().catch(() => null);
      throw new ApiError(response.status, problem && typeof problem === 'object' && 'status' in problem ? problem : null);
    }
    const blob = await response.blob();
    const signature = new Uint8Array(await blob.slice(0, 4).arrayBuffer());
    const isZip = (response.headers.get('content-type') ?? '').startsWith('application/zip') && signature[0] === 0x50 && signature[1] === 0x4b && signature[2] === 0x03 && signature[3] === 0x04;
    if (!isZip) throw new ApiError(502, null);
    const disposition = response.headers.get('content-disposition') ?? '';
    const fileName = /filename="([^"]+)"/.exec(disposition)?.[1] ?? 'course.academiapath.zip';
    return { blob, fileName };
  },

  // Documents: uploaded and validated by the API, which extracts the text and creates mock summaries.
  uploadDocument: (
    courseId: string,
    sectionId: string,
    file: File,
    options: { title?: string; mainStudyDocument?: boolean; publish?: boolean; onProgress?: (percent: number) => void },
    csrfToken: string,
  ) => {
    const form = new FormData();
    // The settings must precede the file part.
    if (options.title?.trim()) form.append('title', options.title.trim());
    if (options.mainStudyDocument !== undefined) form.append('mainStudyDocument', String(options.mainStudyDocument));
    if (options.publish !== undefined) form.append('publish', String(options.publish));
    form.append('file', file);
    return apiUpload<DocumentDetail>(`${course(courseId)}/sections/${encodeURIComponent(sectionId)}/documents`, form, csrfToken, 'POST', options.onProgress);
  },
  getDocument: (courseId: string, activityId: string) => apiRequest<DocumentDetail>('GET', `${activity(courseId, activityId)}/document`),
  /** AP-033B: dry-run SCORM package inspection. The API stores nothing and never runs the package. */
  inspectScormPackage: (courseId: string, file: File, csrfToken: string) => {
    const form = new FormData();
    form.append('file', file);
    return apiUpload<ScormInspectionReport>(`${course(courseId)}/scorm-inspections`, form, csrfToken);
  },
  // AP-SCORM-02: SCORM packages as activities. Everything below answers 404 while an administrator has it turned off.
  scormIntegration: () => apiRequest<ScormIntegration>('GET', '/integrations/scorm'),
  setScormIntegration: (enabled: boolean, csrfToken: string) => apiRequest<ScormIntegration>('PUT', '/integrations/scorm', { body: { enabled }, csrfToken }),
  scormAvailability: () => apiRequest<ScormAvailability>('GET', '/integrations/scorm/availability'),
  addScormPackage: (courseId: string, sectionId: string, file: File, options: { title: string; gradingMethod: ScormGradingMethod }, csrfToken: string) => {
    const form = new FormData();
    // The settings must precede the file part.
    if (options.title.trim()) form.append('title', options.title.trim());
    form.append('gradingMethod', options.gradingMethod);
    form.append('file', file);
    return apiUpload<Activity>(`${course(courseId)}/sections/${encodeURIComponent(sectionId)}/scorm-packages`, form, csrfToken);
  },
  replaceScormPackage: (courseId: string, activityId: string, file: File, csrfToken: string) => {
    const form = new FormData();
    form.append('file', file);
    return apiUpload<Activity>(`${activity(courseId, activityId)}/scorm-package`, form, csrfToken, 'PUT');
  },
  scormOverview: (courseId: string, activityId: string) => apiRequest<ScormOverview>('GET', `${activity(courseId, activityId)}/scorm`),
  launchScorm: (courseId: string, activityId: string, body: ScormLaunchInput, csrfToken: string) =>
    apiRequest<ScormLaunch>('POST', `${activity(courseId, activityId)}/scorm/launches`, { body, csrfToken }),
  saveScormValues: (courseId: string, activityId: string, launchId: string, body: ScormSaveInput, csrfToken: string, keepalive = false) =>
    apiRequest<ScormSaveResult>('PUT', `${activity(courseId, activityId)}/scorm/launches/${encodeURIComponent(launchId)}`, { body, csrfToken, keepalive }),
  scormReport: (courseId: string, activityId: string, page?: PageRequest) =>
    apiRequest<ScormReport>('GET', withPage(`${activity(courseId, activityId)}/scorm/report`, page)),
  resetScormAttempt: (courseId: string, activityId: string, userId: string, csrfToken: string) =>
    apiRequest<ScormResetResult>('POST', `${activity(courseId, activityId)}/scorm/report/${encodeURIComponent(userId)}/reset`, { csrfToken }),
  // AP-038D: dry-run Common Cartridge (.imscc) inspection; nothing is imported or stored.
  inspectCommonCartridge: (courseId: string, file: File, csrfToken: string) => {
    const form = new FormData();
    form.append('file', file);
    return apiUpload<CartridgeInspectionReport>(`${course(courseId)}/cartridge-inspections`, form, csrfToken);
  },
  /** AP-031D: extractive study brief of the readable document version (computed on the API; nothing stored). */
  getDocumentStudyBrief: (courseId: string, activityId: string) => apiRequest<DocumentStudyBrief>('GET', `${activity(courseId, activityId)}/document/brief`),
  refreshDocumentSummary: (courseId: string, activityId: string, csrfToken: string) =>
    apiRequest<DocumentDetail>('POST', `${activity(courseId, activityId)}/document/summaries`, { csrfToken }),
  /** Same-origin download link; the API checks the session and course access before sending the file. */
  /** AP-STUDY-01: study pack of a document (staff view, with answers) and its review flow. */
  getStudyPack: (courseId: string, activityId: string) => apiRequest<StudyPackStaffView>('GET', `${activity(courseId, activityId)}/study-pack`),
  buildStudyPack: (courseId: string, activityId: string, restoredPages: number[] | undefined, csrfToken: string) =>
    apiRequest<StudyPackStaffView>('POST', `${activity(courseId, activityId)}/study-pack/build`, { csrfToken, body: restoredPages ? { restoredPages } : {} }),
  editStudyPack: (courseId: string, activityId: string, revision: number, edits: StudyPackEdit[], csrfToken: string) =>
    apiRequest<StudyPackStaffView>('PATCH', `${activity(courseId, activityId)}/study-pack`, { csrfToken, body: { revision, edits } }),
  submitStudyPack: (courseId: string, activityId: string, csrfToken: string) => apiRequest<StudyPackStaffView>('POST', `${activity(courseId, activityId)}/study-pack/submit`, { csrfToken }),
  // AP-REBUILD-01: a draft of the published content to change, and publishing it (while content review is off).
  openStudyPackDraft: (courseId: string, activityId: string, csrfToken: string) => apiRequest<StudyPackStaffView>('POST', `${activity(courseId, activityId)}/study-pack/draft`, { csrfToken }),
  publishStudyPack: (courseId: string, activityId: string, csrfToken: string) => apiRequest<StudyPackStaffView>('POST', `${activity(courseId, activityId)}/study-pack/publish`, { csrfToken }),
  reviewStudyPack: (courseId: string, activityId: string, decision: 'approve' | 'return', comment: string, csrfToken: string) =>
    apiRequest<StudyPackStaffView>('POST', `${activity(courseId, activityId)}/study-pack/review`, { csrfToken, body: comment ? { decision, comment } : { decision } }),
  /** Student view (no answer keys); staff preview the working revision with `version: 'working'`. */
  getStudyPackOutline: (courseId: string, activityId: string, version: 'approved' | 'working' = 'approved') =>
    apiRequest<StudyPackStudentOutline>('GET', `${activity(courseId, activityId)}/study-pack/student?version=${version}`),
  getStudyPackModule: (courseId: string, activityId: string, moduleId: string, version: 'approved' | 'working' = 'approved') =>
    apiRequest<StudyPackStudentModule>('GET', `${activity(courseId, activityId)}/study-pack/student/modules/${encodeURIComponent(moduleId)}?version=${version}`),
  /** The server checks an answer and returns correctness and every option's explanation (nothing is stored). */
  checkStudyPackAnswer: (courseId: string, activityId: string, questionId: string, choice: number, version: 'approved' | 'working', csrfToken: string) =>
    apiRequest<StudyPackAnswerResult>('POST', `${activity(courseId, activityId)}/study-pack/student/questions/${encodeURIComponent(questionId)}/check?version=${version}`, {
      csrfToken,
      body: { choice },
    }),
  /** AP-STUDY-02: the caller's own reading progress and private notes (never anyone else's). */
  getStudyPackProgress: (courseId: string, activityId: string) => apiRequest<StudyPackProgress>('GET', `${activity(courseId, activityId)}/study-pack/student/me`),
  markStudyPackSection: (courseId: string, activityId: string, sectionId: string, read: boolean, csrfToken: string) =>
    apiRequest<StudyPackProgress>('PUT', `${activity(courseId, activityId)}/study-pack/student/me/sections/${encodeURIComponent(sectionId)}`, { csrfToken, body: { read } }),
  setStudyPackPosition: (courseId: string, activityId: string, sectionId: string, csrfToken: string) =>
    apiRequest<void>('PUT', `${activity(courseId, activityId)}/study-pack/student/me/position`, { csrfToken, body: { sectionId } }),
  listStudyPackNotes: (courseId: string, activityId: string, moduleId: string) =>
    apiRequest<StudyPackNoteList>('GET', `${activity(courseId, activityId)}/study-pack/student/me/notes?moduleId=${encodeURIComponent(moduleId)}`),
  saveStudyPackNote: (courseId: string, activityId: string, sectionId: string, body: string, csrfToken: string) =>
    apiRequest<StudyPackNote>('PUT', `${activity(courseId, activityId)}/study-pack/student/me/notes/${encodeURIComponent(sectionId)}`, { csrfToken, body: { body } }),
  /** AP-STUDY-03: flashcards (Leitner), practice tests and the mock exam; ungraded, the caller's own only. */
  /** AP-STUDY-04: the caller's own summary of each approved study pack of a course (home and course home). */
  myCourseStudyPacks: (courseId: string, activityId?: string, studentView = false) => {
    const query = new URLSearchParams({ ...(activityId ? { activityId } : {}), ...(studentView ? { view: 'student' } : {}) }).toString();
    return apiRequest<StudyPackCourseSummary>('GET', `/courses/${encodeURIComponent(courseId)}/study-packs/me${query ? `?${query}` : ''}`);
  },
  /** AP-PROG-02: the course home and cheat sheet (always the student's view), and the exam facts course editors set. */
  courseHome: (courseId: string) => apiRequest<CourseHome>('GET', `${course(courseId)}/home`),
  cheatSheet: (courseId: string) => apiRequest<CheatSheet>('GET', `${course(courseId)}/cheat-sheet`),
  examFacts: (courseId: string) => apiRequest<ExamFacts>('GET', `${course(courseId)}/exam-facts`),
  setExamFacts: (courseId: string, body: ExamFactsInput, csrfToken: string) => apiRequest<ExamFacts>('PUT', `${course(courseId)}/exam-facts`, { csrfToken, body }),
  /** AP-PROG-02: where an activity stands in the course, with the previous and next ones (`studentView`: staff preview). */
  activityPosition: (courseId: string, activityId: string, studentView = false) =>
    apiRequest<ActivityPosition>('GET', `${activity(courseId, activityId)}/position${studentView ? '?view=student' : ''}`),
  /** AP-STUDY-07A: make a document its section's main study document (the one with a study pack). */
  setMainStudyDocument: (courseId: string, activityId: string, csrfToken: string) =>
    apiRequest<StudyPackStaffView>('POST', `${activity(courseId, activityId)}/document/main`, { csrfToken }),
  /** AP-REBUILD-01B: reads the next pages of a module PDF; repeated until the reading is finished. */
  readDocumentPages: (courseId: string, activityId: string, csrfToken: string) => apiRequest<DocumentReading>('POST', `${activity(courseId, activityId)}/document/reading`, { csrfToken }),
  /** AP-STUDY-07A Administration › Study packs (administrators only). */
  listStudyPackOverview: (filters: { status?: StudyPackOverviewStatus; courseId?: string; page?: number; pageSize?: number }) => {
    const query = new URLSearchParams();
    if (filters.status) query.set('status', filters.status);
    if (filters.courseId) query.set('courseId', filters.courseId);
    if (filters.page) query.set('page', String(filters.page));
    if (filters.pageSize) query.set('pageSize', String(filters.pageSize));
    const suffix = query.toString();
    return apiRequest<StudyPackOverviewPage>('GET', `/study-packs${suffix ? `?${suffix}` : ''}`);
  },
  runStudyPackBatch: (mode: 'missing' | 'outdated', courseId: string | undefined, csrfToken: string) =>
    apiRequest<StudyPackBatchResult>('POST', '/study-packs/batches', { csrfToken, body: courseId ? { mode, courseId } : { mode } }),
  /** AP-REBUILD-01 C1: builds the study packs of a whole course again, a few modules per request (`after` = the last `next`). */
  rebuildCourseStudyPacks: (courseId: string, after: string | null, csrfToken: string) =>
    apiRequest<StudyPackCourseRebuildResult>('POST', `/courses/${encodeURIComponent(courseId)}/study-packs/rebuild`, { csrfToken, body: after ? { after } : {} }),
  /** AP-STUDY-07B course-team terms and questions (drafts only). */
  addStudyPackTerm: (courseId: string, activityId: string, body: StudyPackTeamTermRequest, csrfToken: string) =>
    apiRequest<StudyPackStaffView>('POST', `${activity(courseId, activityId)}/study-pack/terms`, { csrfToken, body }),
  addStudyPackQuestion: (courseId: string, activityId: string, body: StudyPackTeamQuestionRequest, csrfToken: string) =>
    apiRequest<StudyPackStaffView>('POST', `${activity(courseId, activityId)}/study-pack/questions`, { csrfToken, body }),
  importStudyPackQuestions: (courseId: string, activityId: string, body: QuestionTextImport & { target: string; revision?: number }, csrfToken: string) =>
    apiRequest<QuestionTextImportResult>('POST', `${activity(courseId, activityId)}/study-pack/questions/import`, { csrfToken, body }),
  moveStudyPackUnplaced: (courseId: string, activityId: string, itemId: string, body: { revision: number; target: string }, csrfToken: string) =>
    apiRequest<StudyPackStaffView>('POST', `${activity(courseId, activityId)}/study-pack/unplaced/${encodeURIComponent(itemId)}/move`, { csrfToken, body }),
  studyPacksInReview: (courseId: string) => apiRequest<StudyPackInReviewList>('GET', `/courses/${encodeURIComponent(courseId)}/study-packs/in-review`),
  /** AP-TERM-01: the offerings this course's content can be copied from (same subject first). */
  courseCopySources: (courseId: string) => apiRequest<CourseCopySourceList>('GET', `${course(courseId)}/content-copy/sources`),
  /** AP-TERM-01: what copying `sourceCourseId` into this course would create; writes nothing. */
  previewCourseCopy: (courseId: string, sourceCourseId: string, options: { announcements: boolean; calendarEvents: boolean }) =>
    apiRequest<CourseCopyPreview>(
      'GET',
      `${course(courseId)}/content-copy/preview?${new URLSearchParams({ sourceCourseId, announcements: String(options.announcements), calendarEvents: String(options.calendarEvents) })}`,
    ),
  /** AP-TERM-01: the course's latest content copy (null when none). */
  getCourseCopy: (courseId: string) => apiRequest<CourseCopyState>('GET', `${course(courseId)}/content-copy`),
  startCourseCopy: (courseId: string, body: CourseCopyStartRequest, csrfToken: string) => apiRequest<CourseCopy>('POST', `${course(courseId)}/content-copy`, { body, csrfToken }),
  /** AP-TERM-01: copies the next steps of an unfinished copy (call again until it is completed). */
  runCourseCopyBatch: (courseId: string, copyId: string, csrfToken: string) => apiRequest<CourseCopy>('POST', `${course(courseId)}/content-copy/batches`, { body: { copyId }, csrfToken }),
  retryStudyPackBuild: (activityId: string, csrfToken: string) =>
    apiRequest<StudyPackOverviewRow>('POST', `/study-packs/${encodeURIComponent(activityId)}/retry`, { csrfToken }),
  /** AP-STUDY-04: the course team's insights per module (teaching staff and administrators). */
  getStudyPackInsights: (courseId: string, activityId: string) => apiRequest<StudyPackInsights>('GET', `${activity(courseId, activityId)}/study-pack/insights`),
  listStudyPackCards: (courseId: string, activityId: string, moduleId: string) =>
    apiRequest<StudyPackCardStateList>('GET', `${activity(courseId, activityId)}/study-pack/student/me/flashcards?moduleId=${encodeURIComponent(moduleId)}`),
  reviewStudyPackCard: (courseId: string, activityId: string, cardId: string, known: boolean, csrfToken: string) =>
    apiRequest<StudyPackCardState>('PUT', `${activity(courseId, activityId)}/study-pack/student/me/flashcards/${encodeURIComponent(cardId)}`, { csrfToken, body: { known } }),
  startStudyPackAttempt: (
    courseId: string,
    activityId: string,
    body: { kind: 'practice'; testId: string; restart?: boolean } | { kind: 'practice'; moduleId: string; restart?: boolean } | { kind: 'mock'; mode: 'exam' | 'practice'; restart?: boolean },
    csrfToken: string,
  ) => apiRequest<StudyPackAttempt>('POST', `${activity(courseId, activityId)}/study-pack/student/me/attempts`, { csrfToken, body }),
  listStudyPackAttempts: (courseId: string, activityId: string, kind?: 'practice' | 'mock') =>
    apiRequest<{ items: StudyPackAttemptSummary[] }>('GET', `${activity(courseId, activityId)}/study-pack/student/me/attempts${kind ? `?kind=${kind}` : ''}`),
  getStudyPackAttempt: (courseId: string, activityId: string, attemptId: string) =>
    apiRequest<StudyPackAttempt>('GET', `${activity(courseId, activityId)}/study-pack/student/me/attempts/${encodeURIComponent(attemptId)}`),
  answerStudyPackAttempt: (courseId: string, activityId: string, attemptId: string, questionId: string, body: { choice: number | null; flagged?: boolean }, csrfToken: string) =>
    apiRequest<StudyPackAnswerOutcome>('PUT', `${activity(courseId, activityId)}/study-pack/student/me/attempts/${encodeURIComponent(attemptId)}/answers/${encodeURIComponent(questionId)}`, {
      csrfToken,
      body,
    }),
  finishStudyPackAttempt: (courseId: string, activityId: string, attemptId: string, csrfToken: string) =>
    apiRequest<StudyPackAttempt>('POST', `${activity(courseId, activityId)}/study-pack/student/me/attempts/${encodeURIComponent(attemptId)}/finish`, { csrfToken }),
  documentFileHref: (courseId: string, activityId: string) => `${API_BASE}${activity(courseId, activityId)}/document/file`,
  /**
   * AP-040B: the original file as a Blob, so a failed download (missing or corrupt stored file, storage unavailable)
   * can be explained instead of the browser saving an error page. The API verifies the file before sending it.
   */
  downloadDocumentFile: async (courseId: string, activityId: string) => {
    const response = await fetch(`${API_BASE}${activity(courseId, activityId)}/document/file`, { credentials: 'same-origin', cache: 'no-store' });
    if (!response.ok) {
      const problem = await response.json().catch(() => null);
      throw new ApiError(response.status, problem && typeof problem === 'object' && 'status' in problem ? problem : null);
    }
    const disposition = response.headers.get('content-disposition') ?? '';
    const encoded = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1];
    let fileName = /filename="([^"]+)"/.exec(disposition)?.[1] ?? 'document';
    if (encoded) {
      try {
        fileName = decodeURIComponent(encoded);
      } catch {
        // Keep the ASCII fallback name.
      }
    }
    return { blob: await response.blob(), fileName };
  },

  // Guided demo tutor (deterministic, on the API; nothing is sent to external services, nothing is stored).
  guideTutor: (
    courseId: string,
    body: { action: TutorGuideAction; language: TutorLanguage; activityId?: string; question?: string; variant?: number },
    csrfToken: string,
  ) => apiRequest<TutorGuideResponse>('POST', `${course(courseId)}/tutor/guide`, { body, csrfToken }),
  checkTutorPractice: (courseId: string, questionId: string, optionId: string, language: TutorLanguage, csrfToken: string) =>
    apiRequest<TutorPracticeCheckResponse>('POST', `${course(courseId)}/tutor/practice/check`, { body: { questionId, optionId, language }, csrfToken }),

  // Learning progress: every figure is calculated by the API from stored records (never in the browser).
  myProgress: () => apiRequest<MyProgressList>('GET', '/me/progress'),
  courseProgress: (courseId: string) => apiRequest<CourseProgress>('GET', `${course(courseId)}/progress`),
  sectionProgress: (courseId: string, sectionId: string) =>
    apiRequest<SectionProgress>('GET', `${course(courseId)}/sections/${encodeURIComponent(sectionId)}/progress`),
  markComplete: (courseId: string, activityId: string, csrfToken: string) =>
    apiRequest<ActivityCompletion>('PUT', `${activity(courseId, activityId)}/completion`, { csrfToken }),
  markIncomplete: (courseId: string, activityId: string, csrfToken: string) =>
    apiRequest<ActivityCompletion>('DELETE', `${activity(courseId, activityId)}/completion`, { csrfToken }),
  studentProgress: (courseId: string, page?: PageRequest) =>
    apiRequest<StudentProgressPage>('GET', withPage(`${course(courseId)}/progress/students`, page)),
  /** AP-ANALYTICS-01: the at-risk report (teaching staff), filtered by level and sorted. */
  atRiskReport: (courseId: string, listing: { level?: RiskLevel | ''; sort?: RiskSort }, page?: PageRequest) => {
    const path = withPage(`${course(courseId)}/at-risk`, page);
    const params = new URLSearchParams();
    if (listing.level) params.set('level', listing.level);
    if (listing.sort && listing.sort !== 'risk') params.set('sort', listing.sort);
    const extra = params.toString();
    return apiRequest<AtRiskReport>('GET', extra ? `${path}${path.includes('?') ? '&' : '?'}${extra}` : path);
  },
  riskThresholds: (courseId: string) => apiRequest<RiskThresholds>('GET', `${course(courseId)}/at-risk/thresholds`),
  updateRiskThresholds: (courseId: string, body: RiskThresholdsInput, csrfToken: string) =>
    apiRequest<RiskThresholds>('PUT', `${course(courseId)}/at-risk/thresholds`, { body, csrfToken }),
  /**
   * The at-risk CSV as a Blob (same-origin, with the session cookie), for the current filter and sort. AP-FIX-02: the
   * reasons column is in the interface language (the column headers stay the same machine names).
   */
  exportAtRiskCsv: async (courseId: string, listing: { level?: RiskLevel | ''; sort?: RiskSort; language?: 'en' | 'es' }) => {
    const params = new URLSearchParams();
    if (listing.level) params.set('level', listing.level);
    if (listing.sort && listing.sort !== 'risk') params.set('sort', listing.sort);
    if (listing.language) params.set('language', listing.language);
    const query = params.toString();
    const response = await fetch(`${API_BASE}${course(courseId)}/at-risk/export.csv${query ? `?${query}` : ''}`, { credentials: 'same-origin', headers: { accept: 'text/csv' } });
    if (!response.ok) {
      const problem = await response.json().catch(() => null);
      throw new ApiError(response.status, problem && typeof problem === 'object' && 'status' in problem ? problem : null);
    }
    const disposition = response.headers.get('content-disposition') ?? '';
    const fileName = /filename="([^"]+)"/.exec(disposition)?.[1] ?? 'at-risk.csv';
    return { blob: await response.blob(), fileName };
  },
  sectionPrerequisites: (courseId: string) => apiRequest<SectionPrerequisiteList>('GET', `${course(courseId)}/section-prerequisites`),
  setSectionPrerequisites: (courseId: string, sectionId: string, requiredSectionIds: string[], csrfToken: string) =>
    apiRequest<SectionPrerequisites>('PUT', `${course(courseId)}/sections/${encodeURIComponent(sectionId)}/prerequisites`, {
      body: { requiredSectionIds },
      csrfToken,
    }),

  // Assessment controls (AP-022).
  quizFeedback: (courseId: string, attemptId: string) => apiRequest<QuizFeedback>('GET', `${attempt(courseId, attemptId)}/feedback`),
  importQuizQuestions: (courseId: string, quizId: string, sourceActivityId: string, csrfToken: string) =>
    apiRequest<QuizQuestionList>('POST', `${activity(courseId, quizId)}/questions/import`, { body: { sourceActivityId }, csrfToken }),
  // AP-QUIZ-02: questions from Aiken text or CSV (preview changes nothing; apply adds to the quiz's working copy).
  importQuizQuestionsFromText: (courseId: string, quizId: string, body: QuestionTextImport, csrfToken: string) =>
    apiRequest<QuestionTextImportResult>('POST', `${activity(courseId, quizId)}/questions/import-text`, { body, csrfToken }),

  // Learning resources: folders, ordering and visibility (the API enforces every rule).
  listResourceFolders: (courseId: string, sectionId: string) =>
    apiRequest<ResourceFolderList>('GET', `${course(courseId)}/sections/${encodeURIComponent(sectionId)}/resource-folders`),
  createResourceFolder: (courseId: string, sectionId: string, title: string, csrfToken: string) =>
    apiRequest<ResourceFolder>('POST', `${course(courseId)}/sections/${encodeURIComponent(sectionId)}/resource-folders`, { body: { title }, csrfToken }),
  renameResourceFolder: (courseId: string, folderId: string, title: string, csrfToken: string) =>
    apiRequest<ResourceFolder>('PUT', `${course(courseId)}/resource-folders/${encodeURIComponent(folderId)}`, { body: { title }, csrfToken }),
  deleteResourceFolder: (courseId: string, folderId: string, csrfToken: string) =>
    apiRequest<void>('DELETE', `${course(courseId)}/resource-folders/${encodeURIComponent(folderId)}`, { csrfToken }),
  orderResourceFolders: (courseId: string, sectionId: string, folderIds: string[], csrfToken: string) =>
    apiRequest<ResourceFolderList>('PUT', `${course(courseId)}/sections/${encodeURIComponent(sectionId)}/resource-folders/order`, { body: { folderIds }, csrfToken }),
  orderActivities: (courseId: string, sectionId: string, activityIds: string[], csrfToken: string) =>
    apiRequest<{ activityIds: string[] }>('PUT', `${course(courseId)}/sections/${encodeURIComponent(sectionId)}/activities/order`, { body: { activityIds }, csrfToken }),
  organizeActivity: (courseId: string, activityId: string, body: ActivityOrganization, csrfToken: string) =>
    apiRequest<ActivityOrganizationResult>('PUT', `${activity(courseId, activityId)}/organization`, { body, csrfToken }),
};
