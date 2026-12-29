'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { useLocalizedState } from '@/components/i18n/useLocalizedState';
import { RequireAuth } from '@/components/session/RequireAuth';
import { useSession } from '@/components/session/SessionProvider';
import { useCsrfAction } from '@/components/session/useCsrfAction';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Button, buttonClasses } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { Breadcrumbs } from '@/components/ui/PageHeader';
import { isApiError } from '@/lib/api/client';
import { api } from '@/lib/api/endpoints';
import type { Activity, ActivityCreate, ActivityPosition, ActivityProgress, ActivityUpdate, Course, CurrentUser } from '@/lib/api/types';
import { AssignmentGradingPanel } from '@/components/assignments/AssignmentGradingPanel';
import { AssignmentStudentPanel } from '@/components/assignments/AssignmentStudentPanel';
import { AssignmentSummary } from '@/components/assignments/assignmentDisplay';
import { QuizSummary } from '@/components/quizzes/quizDisplay';
import { QuizQuestionsPanel, QuizResultsPanel } from '@/components/quizzes/QuizStaffPanels';
import { QuizStudentPanel } from '@/components/quizzes/QuizStudentPanel';
import { DocumentPanel } from '@/components/documents/DocumentPanel';
import { CompletionControl } from '@/components/progress/ProgressDisplay';
import { QualityCheck } from '@/components/quality/QualityCheck';
import { ScormReplacePanel, ScormSettingsForm } from '@/components/scorm/ScormPackageForm';
import { ScormDetails, ScormPanel } from '@/components/scorm/ScormPanel';
import { ScormReportPanel } from '@/components/scorm/ScormReportPanel';
import { ActivityForm } from './ActivityForm';
import { useContentReview } from './useContentReview';
import { contentAbilities, ReviewStatusBadge, safeHttpUrl, type ContentAbilities } from './contentDisplay';
import { LessonMarkdown } from './LessonMarkdown';
import { ReadingBar, ReadingSteps } from './ReadingNav';
import { WhoCanApprove } from './WhoCanApprove';

type ViewState =
  | { status: 'loading' }
  | { status: 'not-found' }
  | { status: 'locked' }
  | { status: 'error' }
  | { status: 'ready'; course: Course; activity: Activity };

/**
 * One activity in the reading view: Previous and Next across the course, and the content. Staff also get their tools
 * here, or the approved version as students see it (`studentView`, AP-PROG-02); for a student it changes nothing.
 */
export function LessonView({ courseId, activityId, studentView }: { courseId: string; activityId: string; studentView: boolean }) {
  return <RequireAuth>{(user) => <LessonContent courseId={courseId} activityId={activityId} user={user} studentView={studentView} />}</RequireAuth>;
}

/** The approved version of an activity, as the API sends it to students; null while nothing is approved. */
const approvedVersion = (activity: Activity): Activity | null =>
  activity.liveVersion ? { ...activity, title: activity.liveVersion.title, content: activity.liveVersion.content, review: null, liveVersion: null } : null;

/** Renders lesson text, a link or quiz settings. Text is always rendered as React elements (React escapes it), never as HTML. */
function ContentBody({ activity }: { activity: Activity }) {
  const { t } = useLocale();
  const content = activity.content;
  if ('attemptLimit' in content) return <QuizSummary content={content} />;
  if ('rubric' in content) return <AssignmentSummary content={content} />;
  // The package itself opens in ScormPanel.
  if ('gradingMethod' in content) return <ScormDetails content={content} />;
  // Documents are rendered by DocumentPanel.
  if ('documentId' in content) return null;
  if ('body' in content) {
    // AP-CONTENT-01: Markdown lessons through the restricted renderer; plain lessons exactly as before (text, never HTML).
    if (content.format === 'markdown') return <LessonMarkdown body={content.body} />;
    return <div className="whitespace-pre-wrap break-words text-slate-800">{content.body}</div>;
  }
  const href = safeHttpUrl(content.url);
  const kind = content.kind ?? 'website';
  return (
    <div className="space-y-3">
      <Badge tone={kind === 'website' ? 'neutral' : 'brand'}>{t.resources.kindBadge[kind]}</Badge>
      {content.description ? <p className="text-slate-700">{content.description}</p> : null}
      {href ? (
        // Videos and interactive tools are linked, never embedded: they open on their own site in a new tab.
        <a href={href} target="_blank" rel="noopener noreferrer" className={buttonClasses({ variant: 'secondary' })}>
          {t.resources.open[kind]}
          <span className="sr-only"> {t.content.view.newTab}</span>
        </a>
      ) : null}
      <p className="break-all text-xs text-slate-500">{content.url}</p>
    </div>
  );
}

function LessonContent({ courseId, activityId, user, studentView }: { courseId: string; activityId: string; user: CurrentUser; studentView: boolean }) {
  const { handleUnauthorized } = useSession();
  const { t } = useLocale();
  const v = t.content.view;
  const [state, setState] = useState<ViewState>({ status: 'loading' });
  const [position, setPosition] = useState<ActivityPosition | null>(null);
  // AP-029: incremented when the API refuses a submission or approval for blocking quality findings.
  const [qualitySignal, setQualitySignal] = useState(0);
  // Counts changes to a quiz's questions, so the review card drops a message about the previous questions (AP-QA-02).
  const [questionsVersion, setQuestionsVersion] = useState(0);
  // Content waiting for a second person cannot change; without a review nothing waits (AP-REBUILD-01).
  const reviewOn = useContentReview(state.status === 'ready' && state.activity.review !== null);
  // Counts what can complete the activity on this page: a package played (AP-SCORM-02), an assignment submitted.
  const [played, setPlayed] = useState(0);

  const load = useCallback(async () => {
    try {
      const [course, activity] = await Promise.all([api.getCourse(courseId), api.getActivity(courseId, activityId)]);
      setState({ status: 'ready', course, activity });
    } catch (error) {
      if (isApiError(error, 401)) handleUnauthorized();
      // 404 covers missing content and content this user may not see (unapproved, hidden, other courses).
      else if (isApiError(error, 404) || isApiError(error, 400)) setState({ status: 'not-found' });
      // A section prerequisite still locks this content (enforced by the API; no content is returned).
      else if (isApiError(error, 403) && error.code === 'SECTION_LOCKED') setState({ status: 'locked' });
      else setState({ status: 'error' });
    }
  }, [courseId, activityId, handleUnauthorized]);

  // Completing an activity can open a section, so its place is read again then. Without it the page still works.
  const loadPosition = useCallback(async () => {
    try {
      setPosition(await api.activityPosition(courseId, activityId, studentView));
    } catch {
      setPosition(null);
    }
  }, [courseId, activityId, studentView]);

  useEffect(() => {
    void load();
    void loadPosition();
  }, [load, loadPosition]);

  const backLink = (
    <Link href={`/courses/${courseId}${studentView ? '?view=student' : ''}`} className={buttonClasses({ variant: 'secondary', size: 'sm' })}>
      {v.backToCourse}
    </Link>
  );

  if (state.status === 'loading') {
    return (
      <p role="status" className="text-sm text-slate-600">
        {v.loading}
      </p>
    );
  }
  if (state.status === 'not-found') {
    return <EmptyState titleAs="h1" title={v.notAvailableTitle} description={v.notAvailableDescription} action={backLink} />;
  }
  if (state.status === 'locked') {
    return <EmptyState titleAs="h1" title={t.progress.lockedTitle} description={t.progress.lockedDescription} action={backLink} />;
  }
  if (state.status === 'error') {
    return (
      <Alert tone="error">
        {v.loadError}{' '}
        <button type="button" className="font-medium underline" onClick={() => void load()}>
          {t.common.retry}
        </button>
      </Alert>
    );
  }

  const { course } = state;
  const abilities = contentAbilities(user, course.viewerRole);
  const staff = abilities.viewUnapproved;
  const preview = studentView && staff;
  const readerView = preview || !staff;
  const activity = preview ? approvedVersion(state.activity) : state.activity;
  if (!activity || (preview && !activity.isVisible)) {
    return <EmptyState titleAs="h1" title={v.notAvailableTitle} description={t.courseHome.previewHidden} action={backLink} />;
  }
  const underReview = reviewOn !== false && activity.review?.status === 'submitted';
  const isQuiz = activity.type === 'quiz';
  const isScorm = activity.type === 'scorm';
  const home = `/courses/${course.id}${preview ? '?view=student' : ''}`;
  // A preview never offers the newer file of a document as if students had it.
  const newerFile = preview && 'documentId' in activity.content && 'documentId' in state.activity.content && activity.content.documentId !== state.activity.content.documentId;
  return (
    <div className={readerView ? 'mx-auto max-w-[52rem] space-y-6' : 'space-y-6'} data-reading-view={readerView ? 'student' : 'staff'}>
      <Breadcrumbs label={t.common.breadcrumb} items={[{ label: t.nav.myCourses, href: '/courses' }, { label: course.title, href: home }, { label: activity.title }]} />
      <ReadingBar courseId={courseId} sectionId={activity.sectionId} position={position} studentView={preview} />
      <div>
        <p className="text-sm text-slate-500">
          {course.code} · {t.activityType[activity.type]}
        </p>
        <div className="mt-1 flex flex-wrap items-start justify-between gap-3">
          <h1 className="text-[1.75rem] leading-tight font-semibold break-words text-brand-600 sm:text-[2.1rem]">{activity.title}</h1>
          {activity.review ? <ReviewStatusBadge status={activity.review.status} /> : null}
        </div>
        <div className="mt-3 flex flex-wrap gap-2 empty:hidden">
          {/* The guided tutor studies the approved version of lessons and documents (the API enforces access). */}
          {abilities.tutor && (activity.type === 'page' || activity.type === 'file') && (activity.review === null || activity.review.status === 'approved' || activity.liveVersion !== null) ? (
            <Link href={`/courses/${courseId}/tutor?activity=${activity.id}`} className={buttonClasses({ variant: 'secondary', size: 'sm' })}>
              {activity.type === 'file' ? t.tutor.askAboutDocument : t.tutor.askAboutLesson}
            </Link>
          ) : null}
          {activity.liveVersion && activity.isVisible ? (
            <Link href={`/courses/${courseId}/activities/${activity.id}?view=student`} className={buttonClasses({ variant: 'secondary', size: 'sm' })}>
              {t.courseHome.previewLink}
            </Link>
          ) : null}
        </div>
      </div>

      {activity.review ? (
        <StaffPanel
          courseId={courseId}
          activity={activity}
          user={user}
          abilities={abilities}
          onChanged={(updated) => setState({ status: 'ready', course, activity: updated })}
          onQualityBlocked={() => setQualitySignal((n) => n + 1)}
          questionsVersion={questionsVersion}
        />
      ) : null}
      {activity.review && (abilities.edit || abilities.review) ? (
        <QualityCheck courseId={courseId} activityId={activity.id} version={activity} runSignal={qualitySignal} />
      ) : null}

      {newerFile && 'fileName' in activity.content ? (
        <Alert tone="info">{t.courseHome.previewNewerFile(activity.content.fileName)}</Alert>
      ) : activity.type === 'file' ? (
        <DocumentPanel courseId={courseId} activity={activity} onChanged={() => void load()} />
      ) : (
        <Card as="article" padding="lg" aria-label={isQuiz ? v.quizDetails : isScorm ? t.scormPlayback.details.label : v.lessonContent}>
          <ContentBody activity={activity} />
        </Card>
      )}
      {preview && (isQuiz || isScorm || activity.type === 'assignment') ? (
        <p className="text-sm text-slate-600">{isQuiz ? t.courseHome.previewQuiz : isScorm ? t.scormPlayback.play.studentViewNote : t.courseHome.previewAssignment}</p>
      ) : null}

      {isScorm && !preview ? (
        <ScormPanel
          courseId={courseId}
          activity={activity}
          onProgress={() => {
            setPlayed((n) => n + 1);
            void loadPosition();
          }}
        />
      ) : null}
      {isScorm && !preview && abilities.edit && activity.review && !underReview ? (
        <ScormReplacePanel courseId={courseId} activityId={activity.id} onReplaced={(updated) => setState({ status: 'ready', course, activity: updated })} />
      ) : null}
      {isScorm && !preview && abilities.viewResults ? <ScormReportPanel courseId={courseId} activityId={activity.id} canRelease={abilities.release} /> : null}

      {isQuiz && activity.review && abilities.viewUnapproved ? (
        <QuizQuestionsPanel
          courseId={courseId}
          quizId={activity.id}
          canEdit={abilities.edit && !underReview}
          hasLiveVersion={activity.liveVersion !== null}
          onChanged={() => {
            setQuestionsVersion((n) => n + 1);
            void load();
          }}
        />
      ) : null}
      {isQuiz && !preview && abilities.viewResults ? <QuizResultsPanel courseId={courseId} quizId={activity.id} canRelease={abilities.release} /> : null}
      {isQuiz && abilities.attempt ? <QuizStudentPanel courseId={courseId} quizId={activity.id} /> : null}
      {activity.type === 'assignment' && !preview && abilities.viewGrades ? (
        <AssignmentGradingPanel courseId={courseId} assignmentId={activity.id} canGrade={abilities.grade} canRelease={abilities.release} />
      ) : null}
      {activity.type === 'assignment' && abilities.attempt ? (
        <AssignmentStudentPanel
          courseId={courseId}
          assignmentId={activity.id}
          onSubmitted={() => {
            setPlayed((n) => n + 1);
            void loadPosition();
          }}
        />
      ) : null}
      {abilities.trackProgress ? <LessonCompletion refresh={played} courseId={courseId} activity={activity} onChanged={loadPosition} /> : null}
      <ReadingSteps courseId={courseId} position={position} studentView={preview} />
    </div>
  );
}

/** The student's completion state for this activity, from the API's section progress; read again when `refresh` changes. */
function LessonCompletion({ courseId, activity, refresh, onChanged }: { courseId: string; activity: Activity; refresh: number; onChanged: () => Promise<void> }) {
  const { t } = useLocale();
  const [state, setState] = useState<ActivityProgress | null | 'error'>(null);
  const load = useCallback(async () => {
    try {
      const section = await api.sectionProgress(courseId, activity.sectionId);
      setState(section.activities.find((item) => item.activityId === activity.id) ?? 'error');
    } catch {
      setState('error');
    }
  }, [courseId, activity.id, activity.sectionId]);
  useEffect(() => {
    void load();
  }, [load, refresh]);
  if (state === null) return null;
  if (state === 'error') return <p className="text-sm text-slate-500">{t.progress.loadError}</p>;
  return (
    <Card as="section" aria-labelledby="completion-heading" className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 id="completion-heading" className="font-semibold text-brand-600">
          {t.progress.yourProgress}
        </h2>
        <p className="text-xs text-slate-500">{t.progress.separateFromGrades}</p>
      </div>
      <CompletionControl
        courseId={courseId}
        activityId={activity.id}
        title={activity.title}
        completion={state.completion}
        completed={state.completed}
        automaticHint={activity.type === 'scorm' ? t.scormPlayback.play.completesOnFinish : undefined}
        onChanged={async () => {
          await Promise.all([load(), onChanged()]);
        }}
      />
    </Card>
  );
}

/**
 * Publishing for course staff or, while content review is on, the review's status, comments and actions. The API enforces
 * every action.
 */
function StaffPanel({
  courseId,
  activity,
  user,
  abilities,
  onChanged,
  onQualityBlocked,
  questionsVersion,
}: {
  courseId: string;
  activity: Activity;
  user: CurrentUser;
  abilities: ContentAbilities;
  onChanged: (activity: Activity) => void;
  onQualityBlocked: () => void;
  /** Changes whenever a quiz question is added, removed or imported. */
  questionsVersion: number;
}) {
  const review = activity.review!;
  const { t } = useLocale();
  const r = t.content.review;
  const p = t.publishing.panel;
  const reviewOn = useContentReview();
  /** AP-REBUILD-01: no second person; whoever may edit the content publishes it. */
  const direct = reviewOn === false;
  const [editing, setEditing] = useState(false);
  const [comment, setComment] = useState('');
  const [commentError, setCommentError] = useLocalizedState<string | null>(null);
  const [savedOnly, setSavedOnly] = useLocalizedState<string | null>(null);
  const { run, pending, result, clearResult } = useCsrfAction();
  // A message about the previous questions (e.g. "add at least one question") no longer describes the quiz once its
  // questions change (TC-20). Submitting again shows the current answer; the API's rules are unchanged.
  useEffect(() => {
    if (questionsVersion > 0) clearResult();
  }, [questionsVersion, clearResult]);

  const status = review.status;
  // Documents change through upload (and the main study document choice in DocumentPanel), not the text editor.
  const canEdit = abilities.edit && (direct || status !== 'submitted') && activity.type !== 'file';
  const canPublish = direct && abilities.edit && status !== 'approved';
  const canSubmit = reviewOn === true && abilities.edit && (status === 'draft' || status === 'returned');
  const canReview = reviewOn === true && abilities.review && status === 'submitted';
  const ownSubmission = review.submittedByUserId === user.id;

  /** A refusal for blocking quality findings also runs the activity's quality check, so the issues are listed. */
  const showingQualityIssues =
    <T,>(action: (csrf: string) => Promise<T>) =>
    async (csrf: string) => {
      try {
        return await action(csrf);
      } catch (error) {
        if (isApiError(error) && error.code === 'QUALITY_CHECK_BLOCKED') onQualityBlocked();
        throw error;
      }
    };

  /** Saves the working copy and, when asked, publishes it; what was saved stays saved when it cannot be published. */
  const save = async (content: ActivityUpdate, publish: boolean) => {
    setSavedOnly(null);
    const stored: { activity: Activity | null } = { activity: null };
    const updated = await run(
      showingQualityIssues(async (csrf) => {
        const saved = await api.updateActivity(courseId, activity.id, content, csrf);
        stored.activity = saved;
        return publish ? api.publishActivity(courseId, activity.id, csrf) : saved;
      }),
      (saved) => (publish ? p.published : direct ? p.changesSaved : saved.liveVersion ? r.revisionSaved : r.changesSaved),
    );
    const latest = updated ?? stored.activity;
    if (!latest) return false;
    if (!updated) setSavedOnly((m) => m.publishing.panel.changesNotPublished);
    setEditing(false);
    onChanged(latest);
    return true;
  };

  const publish = async () => {
    setSavedOnly(null);
    const updated = await run(showingQualityIssues((csrf) => api.publishActivity(courseId, activity.id, csrf)), () => p.published);
    if (updated) onChanged(updated);
  };

  const submit = async () => {
    const updated = await run(showingQualityIssues((csrf) => api.submitActivity(courseId, activity.id, csrf)), () => r.submitted);
    if (updated) onChanged(updated);
  };

  const decide = async (decision: 'approve' | 'return') => {
    const trimmed = comment.trim();
    if (decision === 'return' && !trimmed) {
      setCommentError((m) => m.content.review.commentRequired);
      return;
    }
    setCommentError(null);
    const updated = await run(
      showingQualityIssues((csrf) => api.reviewActivity(courseId, activity.id, { decision, ...(trimmed ? { comment: trimmed } : {}) }, csrf)),
      () => (decision === 'approve' ? r.approved : r.returned),
    );
    if (updated) {
      setComment('');
      onChanged(updated);
    }
  };

  return (
    <Card as="section" aria-labelledby="review-heading" className="space-y-4">
      <h2 id="review-heading" className="text-lg font-semibold text-brand-600">
        {direct ? p.heading : r.heading}
      </h2>
      {direct ? (
        <p className="text-sm text-slate-600">{status === 'approved' ? p.liveNow : activity.liveVersion ? p.liveVersionNote(activity.liveVersion.title) : p.notVisible}</p>
      ) : reviewOn ? (
        <>
          {status === 'returned' && review.comment ? <Alert tone="error">{r.returnedFor(review.comment)}</Alert> : null}
          {status !== 'returned' && review.comment ? <Alert tone="info">{r.reviewerComment(review.comment)}</Alert> : null}
          {activity.liveVersion && status !== 'approved' ? <Alert tone="info">{r.liveVersionNote(activity.liveVersion.title)}</Alert> : null}
          {!activity.liveVersion ? <p className="text-sm text-slate-600">{r.notVisible}</p> : null}
          {status === 'approved' ? <p className="text-sm text-slate-600">{r.liveNow}</p> : null}
        </>
      ) : null}
      {savedOnly ? <p className="text-sm font-medium text-slate-800">{savedOnly}</p> : null}
      {result ? <Alert tone={result.tone}>{result.message}</Alert> : null}

      {editing && 'gradingMethod' in activity.content ? (
        <ScormSettingsForm
          activity={activity}
          gradingMethod={activity.content.gradingMethod}
          submitLabel={status === 'approved' ? r.saveRevision : r.saveChanges}
          pending={pending}
          onSave={(content) => save(content, false)}
          onCancel={() => setEditing(false)}
        />
      ) : editing ? (
        <ActivityForm
          idPrefix="edit"
          initial={activity}
          fixedType={activity.type}
          submitLabel={direct ? p.saveOnly : status === 'approved' ? r.saveRevision : r.saveChanges}
          publishLabel={direct ? p.saveAndPublish : undefined}
          pending={pending}
          onSubmit={({ type: _type, ...content }: ActivityCreate, publishNow) => save(content, publishNow)}
          onCancel={() => setEditing(false)}
          onRubricApplied={onChanged}
        />
      ) : (
        <div className="flex flex-wrap gap-3 empty:hidden">
          {canPublish ? (
            <Button onClick={() => void publish()} disabled={pending}>
              {p.publish}
            </Button>
          ) : null}
          {canEdit ? (
            <Button variant="secondary" onClick={() => setEditing(true)} disabled={pending}>
              {r.edit}
            </Button>
          ) : null}
          {canSubmit ? (
            <Button onClick={() => void submit()} disabled={pending}>
              {r.submit}
            </Button>
          ) : null}
        </div>
      )}

      {canReview ? (
        <div className="space-y-3 border-t border-slate-200 pt-4">
          <h3 className="font-semibold text-slate-900">{r.decision}</h3>
          {ownSubmission ? <p className="text-sm text-slate-600">{r.ownSubmission}</p> : null}
          <div>
            <label htmlFor="review-comment" className="block text-sm font-medium text-slate-800">
              {r.comment}
            </label>
            <textarea
              id="review-comment"
              rows={3}
              maxLength={2000}
              value={comment}
              onChange={(event) => setComment(event.target.value)}
              aria-invalid={commentError ? true : undefined}
              aria-describedby={commentError ? 'review-comment-error' : undefined}
              className={`mt-1 block w-full rounded-lg border bg-white px-3 py-2 text-sm text-slate-900 shadow-sm ${commentError ? 'border-red-500' : 'border-slate-300'}`}
            />
            {commentError ? (
              <p id="review-comment-error" className="mt-1 text-sm text-red-700">
                {commentError}
              </p>
            ) : null}
          </div>
          <div className="flex flex-wrap gap-3">
            <Button onClick={() => void decide('approve')} disabled={pending || ownSubmission}>
              {r.approve}
            </Button>
            <Button variant="secondary" onClick={() => void decide('return')} disabled={pending}>
              {r.returnWithComments}
            </Button>
          </div>
        </div>
      ) : null}
      {reviewOn && status === 'submitted' && !abilities.review ? <Badge tone="brand">{r.waiting}</Badge> : null}
      {reviewOn && status === 'submitted' && ownSubmission ? <WhoCanApprove courseId={courseId} /> : null}
    </Card>
  );
}
