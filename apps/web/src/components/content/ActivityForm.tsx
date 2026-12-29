'use client';

import { useState, type FormEvent } from 'react';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { useLocalizedState } from '@/components/i18n/useLocalizedState';
import type { Messages } from '@/lib/i18n/messages';
import { Button } from '@/components/ui/Button';
import { SelectField, TextField } from '@/components/ui/Field';
import { criterionDrafts, emptyCriterion, RubricEditor, rubricFieldErrors, rubricInput, validateRubric, type CriterionDraft, type RubricFieldErrors } from '@/components/assignments/RubricEditor';
import type { Activity, ActivityCreate, ResourceKind } from '@/lib/api/types';
import { fromZonedInput, institutionZone, toZonedInput } from '@/lib/timeZone';
import { safeHttpUrl } from './contentDisplay';
import { LessonEditor, type LessonFormat } from './LessonEditor';
import { unsafeMarkdown } from './markdownEditing';
import { RubricTemplatePicker } from '@/components/assignments/RubricTemplatePicker';

type ActivityType = Activity['type'];
type Errors = Partial<
  Record<'title' | 'body' | 'url' | 'description' | 'instructions' | 'attemptLimit' | 'timeLimitMinutes' | 'passingScorePercent' | 'questionsPerAttempt' | 'dueAt' | 'lateUntil' | 'rubric', string>
>;

const LIMITS = {
  title: 200,
  body: 20000,
  url: 2048,
  description: 1000,
  instructions: 5000,
  assignmentInstructions: 20000,
  attemptLimit: 10,
  timeLimitMinutes: 300,
  lateWindowDays: 30,
} as const;

function wholeNumberIn(value: string, min: number, max: number): number | null {
  if (!/^\d+$/.test(value.trim())) return null;
  const n = Number(value);
  return n >= min && n <= max ? n : null;
}

/**
 * Simple form for a plain-text lesson, an external link or a quiz's settings. No rich text: lesson
 * text is plain text. Quiz questions are managed separately once the quiz exists.
 */
export function ActivityForm({
  idPrefix,
  initial,
  fixedType,
  submitLabel,
  publishLabel,
  pending,
  onSubmit,
  onCancel,
  folders,
  courseId,
  onRubricApplied,
}: {
  idPrefix: string;
  initial?: Activity;
  /** AP-RUBRIC-02: the course, so assignment authors can apply and save rubric templates. */
  courseId?: string;
  /** Called when a template was applied to the stored draft of `initial`. */
  onRubricApplied?: (activity: Activity) => void;
  /** Resource folders of the section (creating lessons and links only; organization is not reviewed content). */
  folders?: Array<{ id: string; title: string }>;
  /** Set when the type was chosen before the form opened, or when editing (it cannot change). */
  fixedType?: ActivityType;
  submitLabel: string;
  /** AP-REBUILD-01: offers saving and publishing in one step, as the first button. */
  publishLabel?: string;
  pending: boolean;
  onSubmit: (value: ActivityCreate, publish: boolean) => Promise<boolean>;
  onCancel?: () => void;
}) {
  const { t } = useLocale();
  const f = t.content.form;
  const initialContent = initial?.content;
  const [type, setType] = useState<ActivityType>(fixedType ?? 'page');
  const [title, setTitle] = useState(initial?.title ?? '');
  const [body, setBody] = useState(initialContent && 'body' in initialContent ? initialContent.body : '');
  // AP-CONTENT-01: new lessons start as formatted text; existing lessons keep their format (absent: plain).
  const [lessonFormat, setLessonFormat] = useState<LessonFormat>(initialContent && 'body' in initialContent ? (initialContent.format ?? 'plain') : 'markdown');
  const [url, setUrl] = useState(initialContent && 'url' in initialContent ? initialContent.url : '');
  const [description, setDescription] = useState(
    initialContent && 'url' in initialContent ? (initialContent.description ?? '') : '',
  );
  const [kind, setKind] = useState<ResourceKind>(initialContent && 'url' in initialContent ? (initialContent.kind ?? 'website') : 'website');
  const [folderId, setFolderId] = useState('');
  const quiz = initialContent && 'attemptLimit' in initialContent ? initialContent : null;
  const assignment = initialContent && 'rubric' in initialContent ? initialContent : null;
  const [instructions, setInstructions] = useState(quiz?.instructions ?? assignment?.instructions ?? '');
  const [dueAt, setDueAt] = useState(toZonedInput(assignment?.dueAt ?? null));
  const [lateUntil, setLateUntil] = useState(toZonedInput(assignment?.lateUntil ?? null));
  const [criteria, setCriteria] = useState<CriterionDraft[]>(
    assignment ? criterionDrafts(assignment.rubric) : [emptyCriterion()],
  );
  const [attemptLimit, setAttemptLimit] = useState(String(quiz?.attemptLimit ?? 1));
  const [timeLimit, setTimeLimit] = useState(quiz?.timeLimitMinutes ? String(quiz.timeLimitMinutes) : '');
  const [shuffleQuestions, setShuffleQuestions] = useState(quiz?.shuffleQuestions ?? false);
  const [shuffleOptions, setShuffleOptions] = useState(quiz?.shuffleOptions ?? false);
  // AP-022 assessment policies (empty = the earlier behaviour).
  const [passingScore, setPassingScore] = useState(quiz?.passingScorePercent ? String(quiz.passingScorePercent) : '');
  const [showFeedback, setShowFeedback] = useState(quiz?.showFeedback ?? false);
  const [questionsPerAttempt, setQuestionsPerAttempt] = useState(quiz?.questionsPerAttempt ? String(quiz.questionsPerAttempt) : '');
  const [errors, setErrors] = useLocalizedState<Errors>({});
  // AP-RUBRIC-01: inline errors on each performance level (shown after a save attempt).
  const [levelErrors, setLevelErrors] = useLocalizedState<RubricFieldErrors>({});

  const validate = (cat: Messages = t): Errors => {
    const f = cat.content.form;
    const next: Errors = {};
    if (!title.trim()) next.title = cat.errors.enterTitle;
    else if (title.length > LIMITS.title) next.title = cat.errors.maxChars(LIMITS.title);
    if (type === 'page') {
      if (!body.trim()) next.body = f.enterLessonText;
      else if (body.length > LIMITS.body) next.body = cat.errors.maxChars(LIMITS.body);
      else if (lessonFormat === 'markdown' && unsafeMarkdown(body)) next.body = f.markdownUnsafe;
    } else if (type === 'assignment') {
      if (!instructions.trim()) next.instructions = f.enterInstructions;
      else if (instructions.length > LIMITS.assignmentInstructions) next.instructions = cat.errors.maxChars(LIMITS.assignmentInstructions);
      const due = fromZonedInput(dueAt);
      const late = fromZonedInput(lateUntil);
      if (!due) next.dueAt = f.chooseDue;
      if (lateUntil && !late) next.lateUntil = f.invalidLate;
      else if (due && late && (Date.parse(late) <= Date.parse(due) || Date.parse(late) - Date.parse(due) > LIMITS.lateWindowDays * 86_400_000)) {
        next.lateUntil = f.lateWindow(LIMITS.lateWindowDays);
      }
      const rubricError = validateRubric(criteria, cat.assignments.rubric);
      if (rubricError) next.rubric = rubricError;
    } else if (type === 'quiz') {
      if (instructions.length > LIMITS.instructions) next.instructions = cat.errors.maxChars(LIMITS.instructions);
      if (wholeNumberIn(attemptLimit, 1, LIMITS.attemptLimit) === null) next.attemptLimit = cat.errors.wholeNumber(1, LIMITS.attemptLimit);
      if (timeLimit.trim() && wholeNumberIn(timeLimit, 1, LIMITS.timeLimitMinutes) === null) {
        next.timeLimitMinutes = f.timeLimitRange(LIMITS.timeLimitMinutes);
      }
      if (passingScore.trim() && wholeNumberIn(passingScore, 1, 100) === null) next.passingScorePercent = cat.assessment.passingRange;
      if (questionsPerAttempt.trim() && wholeNumberIn(questionsPerAttempt, 1, 100) === null) next.questionsPerAttempt = cat.assessment.poolRange;
    } else {
      if (!url.trim()) next.url = f.enterUrl;
      // Convenience check only: the API enforces https on a domain name for new and edited links.
      else if (url.length > LIMITS.url || !safeHttpUrl(url.trim()) || !url.trim().toLowerCase().startsWith('https://')) next.url = f.invalidUrl;
      if (description.length > LIMITS.description) next.description = cat.errors.maxChars(LIMITS.description);
    }
    return next;
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const next = validate();
    // Re-validated with the catalog shown at render, so the messages follow the EN/ES switch (AP-I18N-01).
    setErrors((cat) => validate(cat));
    setLevelErrors((cat) => (type === 'assignment' ? rubricFieldErrors(criteria, cat.assignments.rubric) : {}));
    if (Object.keys(next).length) return;
    const value: ActivityCreate =
      type === 'page'
        ? { type: 'page', title: title.trim(), body, format: lessonFormat }
        : type === 'assignment'
          ? {
              type: 'assignment',
              title: title.trim(),
              instructions,
              dueAt: fromZonedInput(dueAt)!,
              lateUntil: fromZonedInput(lateUntil),
              rubric: rubricInput(criteria),
            }
          : type === 'quiz'
          ? {
              type: 'quiz',
              title: title.trim(),
              ...(instructions.trim() ? { instructions: instructions.trim() } : {}),
              attemptLimit: Number(attemptLimit),
              timeLimitMinutes: timeLimit.trim() ? Number(timeLimit) : null,
              shuffleQuestions,
              shuffleOptions,
              passingScorePercent: passingScore.trim() ? Number(passingScore) : null,
              showFeedback,
              questionsPerAttempt: questionsPerAttempt.trim() ? Number(questionsPerAttempt) : null,
            }
          : { type: 'link', title: title.trim(), url: url.trim(), kind, ...(description.trim() ? { description: description.trim() } : {}) };
    // A folder is chosen only when creating a lesson or link (the update endpoint takes content only).
    const placed = !initial && folderId && (value.type === 'page' || value.type === 'link') ? { ...value, folderId } : value;
    // The button that sent the form decides (Enter uses the first one).
    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    const saved = await onSubmit(placed, publishLabel !== undefined && submitter?.getAttribute('value') === 'publish');
    if (saved && !initial) {
      setTitle('');
      setBody('');
      setLessonFormat('markdown');
      setUrl('');
      setDescription('');
      setKind('website');
      setInstructions('');
      setDueAt('');
      setLateUntil('');
      setCriteria([emptyCriterion()]);
      setAttemptLimit('1');
      setTimeLimit('');
      setShuffleQuestions(false);
      setShuffleOptions(false);
      setPassingScore('');
      setShowFeedback(false);
      setQuestionsPerAttempt('');
    }
  };

  return (
    <form noValidate onSubmit={handleSubmit} className="space-y-4">
      {fixedType ? null : (
        <SelectField
          id={`${idPrefix}-type`}
          label={f.contentType}
          value={type}
          onChange={(event) => {
            const next = event.target.value;
            setType(next === 'link' || next === 'quiz' || next === 'assignment' ? next : 'page');
          }}
          options={[
            { value: 'page', label: f.typeOptions.page },
            { value: 'link', label: f.typeOptions.link },
            { value: 'quiz', label: f.typeOptions.quiz },
            { value: 'assignment', label: f.typeOptions.assignment },
          ]}
        />
      )}
      <TextField id={`${idPrefix}-title`} label={f.title} value={title} onChange={(e) => setTitle(e.target.value)} error={errors.title} maxLength={LIMITS.title} required />
      {type === 'page' ? (
        <LessonEditor
          idPrefix={idPrefix}
          body={body}
          onBodyChange={setBody}
          format={lessonFormat}
          onFormatChange={setLessonFormat}
          error={errors.body}
          maxLength={LIMITS.body}
        />
      ) : type === 'assignment' ? (
        <>
          <div>
            <label htmlFor={`${idPrefix}-assignment-instructions`} className="block text-sm font-medium text-slate-800">
              {f.instructions}
            </label>
            <textarea
              id={`${idPrefix}-assignment-instructions`}
              rows={5}
              value={instructions}
              maxLength={LIMITS.assignmentInstructions}
              onChange={(e) => setInstructions(e.target.value)}
              aria-invalid={errors.instructions ? true : undefined}
              aria-describedby={errors.instructions ? `${idPrefix}-assignment-instructions-error` : undefined}
              className={`mt-1 block w-full rounded-lg border bg-white px-3 py-2 text-sm text-slate-900 shadow-sm ${errors.instructions ? 'border-red-500' : 'border-slate-300'}`}
            />
            {errors.instructions ? (
              <p id={`${idPrefix}-assignment-instructions-error`} className="mt-1 text-sm text-red-700">
                {errors.instructions}
              </p>
            ) : null}
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <TextField
              id={`${idPrefix}-due`}
              label={f.dueAt}
              type="datetime-local"
              value={dueAt}
              onChange={(e) => setDueAt(e.target.value)}
              error={errors.dueAt}
              hint={f.dueAtHint(institutionZone())}
              required
            />
            <TextField
              id={`${idPrefix}-late`}
              label={f.lateUntil}
              type="datetime-local"
              value={lateUntil}
              onChange={(e) => setLateUntil(e.target.value)}
              error={errors.lateUntil}
              hint={f.lateUntilHint}
            />
          </div>
          {courseId ?? initial?.courseId ? (
            <RubricTemplatePicker
              idPrefix={idPrefix}
              courseId={(courseId ?? initial?.courseId)!}
              activityId={initial?.id}
              criteria={criteria}
              defaultTitle={title.trim()}
              onApplied={(template, updated) => {
                const content = updated?.content;
                setCriteria(criterionDrafts(content && 'rubric' in content ? content.rubric : template.criteria));
                setLevelErrors({});
                if (updated) onRubricApplied?.(updated);
              }}
            />
          ) : null}
          <RubricEditor idPrefix={idPrefix} criteria={criteria} onChange={setCriteria} error={errors.rubric} fieldErrors={levelErrors} />
        </>
      ) : type === 'quiz' ? (
        <>
          <div>
            <label htmlFor={`${idPrefix}-instructions`} className="block text-sm font-medium text-slate-800">
              {f.instructionsOptional}
            </label>
            <textarea
              id={`${idPrefix}-instructions`}
              rows={3}
              value={instructions}
              maxLength={LIMITS.instructions}
              onChange={(e) => setInstructions(e.target.value)}
              aria-invalid={errors.instructions ? true : undefined}
              aria-describedby={errors.instructions ? `${idPrefix}-instructions-error` : undefined}
              className={`mt-1 block w-full rounded-lg border bg-white px-3 py-2 text-sm text-slate-900 shadow-sm ${errors.instructions ? 'border-red-500' : 'border-slate-300'}`}
            />
            {errors.instructions ? (
              <p id={`${idPrefix}-instructions-error`} className="mt-1 text-sm text-red-700">
                {errors.instructions}
              </p>
            ) : null}
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <TextField id={`${idPrefix}-attempts`} label={f.attempts} inputMode="numeric" value={attemptLimit} onChange={(e) => setAttemptLimit(e.target.value)} error={errors.attemptLimit} required />
            <TextField
              id={`${idPrefix}-time-limit`}
              label={f.timeLimit}
              inputMode="numeric"
              value={timeLimit}
              onChange={(e) => setTimeLimit(e.target.value)}
              error={errors.timeLimitMinutes}
              hint={f.timeLimitHint}
            />
          </div>
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium text-slate-800">{f.order}</legend>
            <label className="flex items-center gap-2 text-sm text-slate-700">
              <input type="checkbox" checked={shuffleQuestions} onChange={(e) => setShuffleQuestions(e.target.checked)} />
              {f.shuffleQuestions}
            </label>
            <label className="flex items-center gap-2 text-sm text-slate-700">
              <input type="checkbox" checked={shuffleOptions} onChange={(e) => setShuffleOptions(e.target.checked)} />
              {f.shuffleOptions}
            </label>
          </fieldset>
          <div className="grid gap-4 sm:grid-cols-2">
            <TextField
              id={`${idPrefix}-passing`}
              label={t.assessment.passingLabel}
              inputMode="numeric"
              value={passingScore}
              onChange={(e) => setPassingScore(e.target.value)}
              error={errors.passingScorePercent}
              hint={t.assessment.passingHint}
            />
            <TextField
              id={`${idPrefix}-pool`}
              label={t.assessment.poolLabel}
              inputMode="numeric"
              value={questionsPerAttempt}
              onChange={(e) => setQuestionsPerAttempt(e.target.value)}
              error={errors.questionsPerAttempt}
              hint={t.assessment.poolHint}
            />
          </div>
          <label className="flex items-start gap-2 text-sm text-slate-700">
            <input type="checkbox" className="mt-0.5" checked={showFeedback} onChange={(e) => setShowFeedback(e.target.checked)} />
            {t.assessment.feedbackLabel}
          </label>
          {initial ? null : <p className="text-xs text-slate-500">{f.questionsLater}</p>}
        </>
      ) : (
        <>
          <SelectField
            id={`${idPrefix}-kind`}
            label={t.resources.kindLabel}
            hint={t.resources.kindHint}
            value={kind}
            onChange={(event) => setKind(event.target.value as ResourceKind)}
            options={(['website', 'video', 'interactive'] as const).map((value) => ({ value, label: t.resources.kinds[value] }))}
          />
          <TextField id={`${idPrefix}-url`} label={f.url} type="url" value={url} onChange={(e) => setUrl(e.target.value)} error={errors.url} hint={f.urlHint} required />
          <TextField id={`${idPrefix}-description`} label={f.description} value={description} onChange={(e) => setDescription(e.target.value)} error={errors.description} maxLength={LIMITS.description} />
        </>
      )}
      {!initial && folders && folders.length > 0 && (type === 'page' || type === 'link') ? (
        <SelectField
          id={`${idPrefix}-folder`}
          label={t.resources.folder}
          hint={t.resources.folderHint}
          value={folderId}
          onChange={(event) => setFolderId(event.target.value)}
          options={[{ value: '', label: t.resources.noFolder }, ...folders.map((folder) => ({ value: folder.id, label: folder.title }))]}
        />
      ) : null}
      <div className="flex flex-wrap gap-3">
        {publishLabel ? (
          <Button type="submit" value="publish" disabled={pending}>
            {pending ? f.saving : publishLabel}
          </Button>
        ) : null}
        <Button type="submit" variant={publishLabel ? 'secondary' : 'primary'} disabled={pending}>
          {pending && !publishLabel ? f.saving : submitLabel}
        </Button>
        {onCancel ? (
          <Button variant="secondary" onClick={onCancel} disabled={pending}>
            {t.common.cancel}
          </Button>
        ) : null}
      </div>
    </form>
  );
}
