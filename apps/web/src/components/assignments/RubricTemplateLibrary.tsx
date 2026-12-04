'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { contentAbilities } from '@/components/content/contentDisplay';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { useLocalizedState } from '@/components/i18n/useLocalizedState';
import { RequireAuth } from '@/components/session/RequireAuth';
import { useSession } from '@/components/session/SessionProvider';
import { describeApiError, useCsrfAction } from '@/components/session/useCsrfAction';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { TextField } from '@/components/ui/Field';
import { PageHeader } from '@/components/ui/PageHeader';
import { isApiError } from '@/lib/api/client';
import { api } from '@/lib/api/endpoints';
import type { Course, CurrentUser, RubricTemplate, RubricTemplateInput } from '@/lib/api/types';
import { criterionDrafts, emptyCriterion, RubricEditor, rubricFieldErrors, rubricInput, validateRubric, type CriterionDraft, type RubricFieldErrors } from './RubricEditor';

type Load = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; items: RubricTemplate[] };

/** AP-RUBRIC-02: a course's "Rubrics" page (its templates, plus the shared ones read-only). Assignment authors only. */
export function CourseRubricsView({ courseId }: { courseId: string }) {
  return <RequireAuth>{(user) => <CourseRubrics courseId={courseId} user={user} />}</RequireAuth>;
}

/** AP-RUBRIC-02: the administrators' "Shared rubrics" page. */
export function SharedRubricsView() {
  const { t } = useLocale();
  const m = t.assignments.templates;
  return (
    <RequireAuth role="administrator">
      {() => (
        <div className="space-y-6">
          <PageHeader title={m.sharedTitle} description={m.sharedIntro} breadcrumbLabel={t.common.breadcrumb} breadcrumbs={[{ label: t.nav.administration, href: '/admin' }, { label: m.sharedTitle }]} />
          <Library />
        </div>
      )}
    </RequireAuth>
  );
}

function CourseRubrics({ courseId, user }: { courseId: string; user: CurrentUser }) {
  const { t, locale } = useLocale();
  const m = t.assignments.templates;
  const { handleUnauthorized } = useSession();
  const [course, setCourse] = useState<{ status: 'loading' } | { status: 'missing' } | { status: 'error'; message: string } | { status: 'ready'; course: Course }>({ status: 'loading' });
  useEffect(() => {
    void (async () => {
      try {
        setCourse({ status: 'ready', course: await api.getCourse(courseId) });
      } catch (error) {
        if (isApiError(error, 401)) handleUnauthorized();
        else if (isApiError(error, 404)) setCourse({ status: 'missing' });
        else setCourse({ status: 'error', message: describeApiError(error, locale) });
      }
    })();
  }, [courseId, handleUnauthorized, locale]);
  if (course.status === 'loading') {
    return (
      <p role="status" className="text-sm text-slate-600">
        {m.loading}
      </p>
    );
  }
  if (course.status === 'error') return <Alert tone="error">{course.message}</Alert>;
  if (course.status === 'missing' || !contentAbilities(user, course.course.viewerRole).edit) {
    return <EmptyState titleAs="h1" title={t.assignments.book.notAvailableTitle} description={t.assignments.book.notAvailableDescription} />;
  }
  return (
    <div className="space-y-6">
      <PageHeader
        title={m.title}
        kicker={course.course.code}
        description={m.courseIntro}
        breadcrumbLabel={t.common.breadcrumb}
        breadcrumbs={[{ label: t.nav.myCourses, href: '/courses' }, { label: course.course.title, href: `/courses/${courseId}` }, { label: m.title }]}
      />
      <Library courseId={courseId} />
    </div>
  );
}

/** Course mode (`courseId`): the course's templates, editable, and the shared ones, read-only. Shared mode: administrators manage shared templates. */
function Library({ courseId }: { courseId?: string }) {
  const { t, locale } = useLocale();
  const m = t.assignments.templates;
  const { handleUnauthorized } = useSession();
  const { run, pending, result, clearResult } = useCsrfAction();
  const [state, setState] = useState<Load>({ status: 'loading' });
  const [editing, setEditing] = useState<string | 'new' | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      const list = courseId ? await api.courseRubricTemplates(courseId) : await api.sharedRubricTemplates();
      setState({ status: 'ready', items: list.items });
    } catch (error) {
      if (isApiError(error, 401)) handleUnauthorized();
      setState({ status: 'error', message: describeApiError(error, locale) });
    }
  }, [courseId, handleUnauthorized, locale]);
  useEffect(() => {
    void load();
  }, [load]);

  const manageable = (template: RubricTemplate) => !courseId || template.scope === 'course';
  const save = async (body: RubricTemplateInput, template?: RubricTemplate) => {
    const saved = await run(
      (csrf) =>
        courseId
          ? template
            ? api.updateCourseRubricTemplate(courseId, template.id, body, csrf)
            : api.createCourseRubricTemplate(courseId, body, csrf)
          : template
            ? api.updateSharedRubricTemplate(template.id, body, csrf)
            : api.createSharedRubricTemplate(body, csrf),
      () => (template ? m.saved : m.created),
    );
    if (saved) {
      setEditing(null);
      await load();
    }
    return saved !== null;
  };
  const remove = async (template: RubricTemplate) => {
    const done = await run(
      (csrf) => (courseId ? api.deleteCourseRubricTemplate(courseId, template.id, csrf) : api.deleteSharedRubricTemplate(template.id, csrf)),
      () => m.deleted,
    );
    if (done !== null) {
      setRemoving(null);
      await load();
    }
  };

  return (
    <Card as="section" aria-labelledby="rubric-library-heading" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="rubric-library-heading" className="text-lg font-semibold text-brand-600">
          {courseId ? m.title : m.sharedTitle}
        </h2>
        {editing === null ? (
          <Button
            size="sm"
            onClick={() => {
              clearResult();
              setEditing('new');
            }}
          >
            {m.newTemplate}
          </Button>
        ) : null}
      </div>
      {result ? <Alert tone={result.tone}>{result.message}</Alert> : null}
      {editing === 'new' ? <TemplateForm idPrefix="template-new" pending={pending} onSave={(body) => save(body)} onCancel={() => setEditing(null)} /> : null}
      {state.status === 'loading' ? (
        <p role="status" className="text-sm text-slate-600">
          {m.loading}
        </p>
      ) : state.status === 'error' ? (
        <Alert tone="error">{state.message}</Alert>
      ) : state.items.length === 0 ? (
        <p className="text-sm text-slate-600">{m.none}</p>
      ) : (
        <ul className="space-y-3">
          {state.items.map((template) => (
            <li key={template.id} className="space-y-2 rounded-lg border border-slate-200 p-3" data-template={template.title}>
              {editing === template.id ? (
                <TemplateForm idPrefix={`template-${template.id}`} template={template} pending={pending} onSave={(body) => save(body, template)} onCancel={() => setEditing(null)} />
              ) : (
                <>
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="font-semibold text-slate-900">{template.title}</h3>
                    <Badge tone={template.scope === 'shared' ? 'brand' : 'neutral'}>{m.scope[template.scope]}</Badge>
                  </div>
                  {template.description ? <p className="text-sm break-words text-slate-700">{template.description}</p> : null}
                  <p className="text-xs text-slate-600">{m.summary(template.criteria.length, template.totalPoints)}</p>
                  <ul className="list-disc pl-5 text-sm text-slate-700">
                    {template.criteria.map((criterion) => (
                      <li key={criterion.id}>
                        {criterion.title} ({criterion.maxPoints}){criterion.levels.length ? ` — ${criterion.levels.map((level) => level.title).join(' / ')}` : ''}
                      </li>
                    ))}
                  </ul>
                  {manageable(template) ? (
                    removing === template.id ? (
                      <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3">
                        <p className="text-sm text-amber-900">{m.deleteConfirm(template.title)}</p>
                        <div className="flex flex-wrap gap-2">
                          <Button size="sm" disabled={pending} onClick={() => void remove(template)}>
                            {m.delete}
                          </Button>
                          <Button size="sm" variant="secondary" disabled={pending} onClick={() => setRemoving(null)}>
                            {m.keep}
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex flex-wrap gap-2">
                        <Button
                          size="sm"
                          variant="secondary"
                          aria-label={m.editLabel(template.title)}
                          disabled={pending || editing !== null}
                          onClick={() => {
                            clearResult();
                            setEditing(template.id);
                          }}
                        >
                          {m.edit}
                        </Button>
                        <Button size="sm" variant="ghost" aria-label={m.deleteLabel(template.title)} disabled={pending} onClick={() => setRemoving(template.id)}>
                          {m.delete}
                        </Button>
                      </div>
                    )
                  ) : (
                    <p className="text-xs text-slate-500">{m.readOnlyShared}</p>
                  )}
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/** Title, description and criteria (the assignment rubric editor, levels included) of one template. */
function TemplateForm({
  idPrefix,
  template,
  pending,
  onSave,
  onCancel,
}: {
  idPrefix: string;
  template?: RubricTemplate;
  pending: boolean;
  onSave: (body: RubricTemplateInput) => Promise<boolean>;
  onCancel: () => void;
}) {
  const { t } = useLocale();
  const m = t.assignments.templates;
  const [title, setTitle] = useState(template?.title ?? '');
  const [description, setDescription] = useState(template?.description ?? '');
  const [criteria, setCriteria] = useState<CriterionDraft[]>(template ? criterionDrafts(template.criteria) : [emptyCriterion()]);
  const [errors, setErrors] = useLocalizedState<{ title?: string; description?: string; rubric?: string }>({});
  const [levelErrors, setLevelErrors] = useLocalizedState<RubricFieldErrors>({});

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const check = (cat: typeof t) => {
      const next: { title?: string; description?: string; rubric?: string } = {};
      if (!title.trim() || title.trim().length > 200) next.title = cat.assignments.templates.titleRequired;
      if (description.length > 1000) next.description = cat.assignments.templates.descriptionLength;
      const rubric = validateRubric(criteria, cat.assignments.rubric);
      if (rubric) next.rubric = rubric;
      return next;
    };
    const next = check(t);
    setErrors((cat) => check(cat));
    setLevelErrors((cat) => rubricFieldErrors(criteria, cat.assignments.rubric));
    if (Object.keys(next).length) return;
    await onSave({ title: title.trim(), description: description.trim() || null, criteria: rubricInput(criteria) });
  };

  return (
    <form noValidate onSubmit={(event) => void submit(event)} className="space-y-3" aria-label={m.formHeading} data-template-form>
      <TextField id={`${idPrefix}-title`} label={m.templateTitle} value={title} maxLength={200} onChange={(event) => setTitle(event.target.value)} error={errors.title} required />
      <TextField id={`${idPrefix}-description`} label={m.templateDescription} value={description} maxLength={1000} onChange={(event) => setDescription(event.target.value)} error={errors.description} />
      <RubricEditor idPrefix={idPrefix} criteria={criteria} onChange={setCriteria} error={errors.rubric} fieldErrors={levelErrors} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={pending}>
          {template ? m.save : m.create}
        </Button>
        <Button variant="secondary" disabled={pending} onClick={onCancel}>
          {m.cancel}
        </Button>
      </div>
    </form>
  );
}
