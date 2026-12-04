'use client';

import { useEffect, useRef, useState } from 'react';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { useSession } from '@/components/session/SessionProvider';
import { describeApiError, useCsrfAction } from '@/components/session/useCsrfAction';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { TextField } from '@/components/ui/Field';
import { isApiError } from '@/lib/api/client';
import { api } from '@/lib/api/endpoints';
import type { Activity, RubricTemplate } from '@/lib/api/types';
import { rubricInput, validateRubric, type CriterionDraft } from './RubricEditor';

type Panel = 'none' | 'apply' | 'save';
type Templates = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; items: RubricTemplate[] };

/**
 * AP-RUBRIC-02 in the rubric editor: "Apply template" (a course or shared template; replacing existing criteria asks
 * first) and "Save as template" (the rubric as it is in the editor becomes a course template). For an existing
 * assignment (`activityId`) the API applies the template to its stored draft (validated again, copied with new ids,
 * back to review); for a new one the template fills the editor and is validated, with new ids, when it is saved.
 */
export function RubricTemplatePicker({
  idPrefix,
  courseId,
  activityId,
  criteria,
  defaultTitle,
  onApplied,
}: {
  idPrefix: string;
  courseId: string;
  activityId?: string;
  criteria: CriterionDraft[];
  defaultTitle: string;
  /** The template that was applied, and the assignment as stored afterwards when it already existed. */
  onApplied: (template: RubricTemplate, activity: Activity | null) => void;
}) {
  const { t, locale } = useLocale();
  const m = t.assignments.templates;
  const { handleUnauthorized } = useSession();
  const { run, pending, result, clearResult } = useCsrfAction();
  const [panel, setPanel] = useState<Panel>('none');
  const [templates, setTemplates] = useState<Templates>({ status: 'loading' });
  const [chosen, setChosen] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const hasCriteria = criteria.some((criterion) => criterion.title.trim() || criterion.maxPoints.trim());

  useEffect(() => {
    if (panel === 'none') return;
    panelRef.current?.querySelector<HTMLElement>('input, button')?.focus();
    if (panel !== 'apply') return;
    setTemplates({ status: 'loading' });
    void (async () => {
      try {
        setTemplates({ status: 'ready', items: (await api.courseRubricTemplates(courseId)).items });
      } catch (failure) {
        if (isApiError(failure, 401)) handleUnauthorized();
        setTemplates({ status: 'error', message: describeApiError(failure, locale) });
      }
    })();
  }, [panel, courseId, handleUnauthorized, locale]);

  const open = (next: Panel) => {
    clearResult();
    setError(null);
    setNotice(null);
    setConfirming(false);
    setChosen('');
    setTitle(defaultTitle);
    setDescription('');
    setPanel(panel === next ? 'none' : next);
  };

  const apply = async () => {
    const template = templates.status === 'ready' ? templates.items.find((item) => item.id === chosen) : undefined;
    if (!template) return;
    if (hasCriteria && !confirming) {
      setConfirming(true);
      return;
    }
    setConfirming(false);
    if (!activityId) {
      onApplied(template, null);
      setNotice(m.appliedDraft(template.title));
      setPanel('none');
      return;
    }
    const updated = await run((csrf) => api.applyRubricTemplate(courseId, activityId, template.id, csrf));
    if (!updated) return;
    clearResult();
    onApplied(template, updated);
    setNotice(m.appliedStored(template.title));
    setPanel('none');
  };

  const save = async () => {
    const trimmed = title.trim();
    const problem = !trimmed || trimmed.length > 200 ? m.titleRequired : description.length > 1000 ? m.descriptionLength : validateRubric(criteria, t.assignments.rubric);
    setError(problem);
    if (problem) return;
    const saved = await run(
      (csrf) => api.createCourseRubricTemplate(courseId, { title: trimmed, description: description.trim() || null, criteria: rubricInput(criteria) }, csrf),
      (template) => m.savedAs(template.title),
    );
    if (saved) setPanel('none');
  };

  return (
    <div className="space-y-2" data-rubric-templates>
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" size="sm" aria-expanded={panel === 'apply'} aria-controls={`${idPrefix}-template-panel`} onClick={() => open('apply')}>
          {m.apply}
        </Button>
        <Button variant="secondary" size="sm" aria-expanded={panel === 'save'} aria-controls={`${idPrefix}-template-panel`} onClick={() => open('save')}>
          {m.saveAs}
        </Button>
      </div>
      {result && panel === 'none' ? <Alert tone={result.tone}>{result.message}</Alert> : null}
      {notice && panel === 'none' ? (
        <p role="status" className="text-sm text-emerald-800" data-template-notice>
          {notice}
        </p>
      ) : null}
      {panel !== 'none' ? (
        <div ref={panelRef} id={`${idPrefix}-template-panel`} role="group" aria-labelledby={`${idPrefix}-template-heading`} className="space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-3">
          <h4 id={`${idPrefix}-template-heading`} className="text-sm font-semibold text-slate-900">
            {panel === 'apply' ? m.applyHeading : m.saveAsHeading}
          </h4>
          {panel === 'apply' ? (
            templates.status === 'loading' ? (
              <p role="status" className="text-sm text-slate-600">
                {m.loadingTemplates}
              </p>
            ) : templates.status === 'error' ? (
              <Alert tone="error">{templates.message}</Alert>
            ) : templates.items.length === 0 ? (
              <p className="text-sm text-slate-600">{m.noTemplates}</p>
            ) : (
              <fieldset className="space-y-2" disabled={pending}>
                <legend className="text-sm font-medium text-slate-800">{m.choose}</legend>
                {templates.items.map((template) => (
                  <label key={template.id} className="flex cursor-pointer items-start gap-2 rounded-md border border-slate-200 bg-white p-2 text-sm" data-template-option={template.title}>
                    <input
                      type="radio"
                      name={`${idPrefix}-template`}
                      value={template.id}
                      checked={chosen === template.id}
                      onChange={() => {
                        setChosen(template.id);
                        setConfirming(false);
                      }}
                      className="mt-1"
                    />
                    <span className="min-w-0">
                      <span className="flex flex-wrap items-center gap-2 font-medium text-slate-900">
                        {template.title} <Badge tone={template.scope === 'shared' ? 'brand' : 'neutral'}>{m.scope[template.scope]}</Badge>
                      </span>
                      <span className="block text-xs text-slate-600">{m.summary(template.criteria.length, template.totalPoints)}</span>
                    </span>
                  </label>
                ))}
              </fieldset>
            )
          ) : (
            <div className="space-y-2">
              <TextField id={`${idPrefix}-template-title`} label={m.templateTitle} value={title} maxLength={200} onChange={(event) => setTitle(event.target.value)} />
              <TextField id={`${idPrefix}-template-description`} label={m.templateDescription} value={description} maxLength={1000} onChange={(event) => setDescription(event.target.value)} />
            </div>
          )}
          {confirming ? (
            <p role="alert" className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
              {m.replaceConfirm}
            </p>
          ) : null}
          {error ? (
            <p role="alert" className="text-sm text-red-700">
              {error}
            </p>
          ) : null}
          {result ? <Alert tone={result.tone}>{result.message}</Alert> : null}
          <div className="flex flex-wrap gap-2">
            {panel === 'apply' ? (
              <Button size="sm" disabled={pending || !chosen} onClick={() => void apply()}>
                {confirming ? m.replace : m.applyChosen}
              </Button>
            ) : (
              <Button size="sm" disabled={pending} onClick={() => void save()}>
                {m.create}
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={() => setPanel('none')}>
              {m.close}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
