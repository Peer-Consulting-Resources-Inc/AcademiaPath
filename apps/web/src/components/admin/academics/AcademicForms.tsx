'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ProgramTypeField } from '@/components/courses/ProgramTypeBadge';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { useLocalizedState } from '@/components/i18n/useLocalizedState';
import { useCsrfAction } from '@/components/session/useCsrfAction';
import { SyllabusStructure } from '@/components/syllabus/SyllabusStructure';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { TextField } from '@/components/ui/Field';
import { api } from '@/lib/api/endpoints';
import type { CourseTemplateDetail, Program, ProgramType } from '@/lib/api/types';
import type { Messages } from '@/lib/i18n/messages';

/**
 * The program and subject forms, shared by the academic structure, Programs & subjects, Academic management and the
 * guided new course (AP-UX-01). They only save early feedback: the API validates and authorizes every request.
 */

const CODE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
export type Errors = Record<string, string>;

export function codeError(code: string, t: Messages): string | undefined {
  const value = code.trim();
  if (!value) return t.errors.enterCode;
  if (value.length > 32 || !CODE_PATTERN.test(value)) return t.errors.codeFormat;
  return undefined;
}

/** `missing` is the localized "enter a name/title" message. */
export function textError(value: string, missing: string, t: Messages, max = 200): string | undefined {
  if (!value.trim()) return missing;
  if (value.length > max) return t.errors.maxChars(max);
  return undefined;
}

export const sectionLines = (text: string) =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

export function Textarea({ id, label, value, onChange, hint, error, rows = 3 }: { id: string; label: string; value: string; onChange: (value: string) => void; hint?: string; error?: string; rows?: number }) {
  return (
    <div>
      <label htmlFor={id} className="block text-sm font-medium text-slate-800">
        {label}
      </label>
      <textarea
        id={id}
        rows={rows}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={[hint ? `${id}-hint` : null, error ? `${id}-error` : null].filter(Boolean).join(' ') || undefined}
        className={`mt-1 block w-full rounded-lg border bg-white px-3 py-2 text-sm text-slate-900 shadow-sm ${error ? 'border-red-500' : 'border-slate-300'}`}
      />
      {hint ? (
        <p id={`${id}-hint`} className="mt-1 text-xs text-slate-500">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={`${id}-error`} className="mt-1 text-sm text-red-700">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** Create a program (administrators). Programs belong to no year or term. */
export function NewProgramForm({ onCreated, headingAs: Heading = 'h4' }: { onCreated: (program: Program) => Promise<void>; headingAs?: 'h2' | 'h3' | 'h4' }) {
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [type, setType] = useState<ProgramType>('academic');
  const [errors, setErrors] = useLocalizedState<Errors>({});
  const { run, pending, result } = useCsrfAction();
  const { t } = useLocale();
  const h = t.setup.hierarchy;
  const f = t.setup.fields;
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    // Built with the catalog shown at render, so the messages follow the EN/ES switch (AP-I18N-01).
    const check = (cat: Messages) => {
      const next: Errors = {};
      const c = codeError(code, cat);
      const n = textError(name, cat.errors.enterName, cat);
      if (c) next.code = c;
      if (n) next.name = n;
      if (description.length > 2000) next.description = cat.errors.maxChars(2000);
      return next;
    };
    const next = check(t);
    setErrors(check);
    if (Object.keys(next).length) return;
    const created = await run(
      (csrf) => api.createProgram({ code: code.trim(), name: name.trim(), type, ...(description.trim() ? { description: description.trim() } : {}) }, csrf),
      (p) => h.programCreated(p.name),
    );
    if (created) {
      setCode('');
      setName('');
      setDescription('');
      setType('academic');
      await onCreated(created);
    }
  };
  return (
    <form noValidate onSubmit={submit} className="space-y-4 border-t border-slate-200 pt-4" aria-labelledby="new-program-heading">
      <Heading id="new-program-heading" className="font-semibold text-slate-900">
        {h.newProgram}
      </Heading>
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField id="program-code" label={f.code} value={code} onChange={(e) => setCode(e.target.value)} error={errors.code} placeholder="IT-MGMT" />
        <TextField id="program-name" label={f.name} value={name} onChange={(e) => setName(e.target.value)} error={errors.name} placeholder={h.programNamePlaceholder} />
      </div>
      <Textarea id="program-description" label={f.descriptionOptional} value={description} onChange={setDescription} error={errors.description} rows={2} />
      <ProgramTypeField id="program-type" value={type} onChange={setType} />
      {result ? <Alert tone={result.tone}>{result.message}</Alert> : null}
      <Button type="submit" variant="secondary" disabled={pending}>
        {pending ? f.saving : h.createProgram}
      </Button>
    </form>
  );
}

/** Edit a program's name, description, type and whether it is active (administrators). */
export function EditProgramForm({ program, onSaved }: { program: Program; onSaved: () => Promise<void> }) {
  const [name, setName] = useState(program.name);
  const [description, setDescription] = useState(program.description ?? '');
  const [isActive, setIsActive] = useState(program.isActive);
  const [type, setType] = useState<ProgramType>(program.type);
  const [errors, setErrors] = useLocalizedState<Errors>({});
  const edit = useCsrfAction();
  const { t } = useLocale();
  const h = t.setup.hierarchy;
  const f = t.setup.fields;

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    // Built with the catalog shown at render, so the messages follow the EN/ES switch (AP-I18N-01).
    const check = (cat: Messages) => {
      const next: Errors = {};
      const n = textError(name, cat.errors.enterName, cat);
      if (n) next.name = n;
      if (description.length > 2000) next.description = cat.errors.maxChars(2000);
      return next;
    };
    const next = check(t);
    setErrors(check);
    if (Object.keys(next).length) return;
    const saved = await edit.run(
      (csrf) => api.updateProgram(program.id, { name: name.trim(), description: description.trim() || null, isActive, type }, csrf),
      (p) => h.programSaved(p.name),
    );
    if (saved) await onSaved();
  };

  return (
    <form noValidate onSubmit={save} className="space-y-4" aria-label={h.editProgram}>
      <TextField id="edit-program-name" label={f.name} value={name} onChange={(e) => setName(e.target.value)} error={errors.name} />
      <Textarea id="edit-program-description" label={f.descriptionOptional} value={description} onChange={setDescription} error={errors.description} rows={2} />
      <ProgramTypeField id="edit-program-type" value={type} onChange={setType} />
      <label className="flex items-center gap-2 text-sm text-slate-800">
        <input type="checkbox" checked={isActive} onChange={(event) => setIsActive(event.target.checked)} />
        {h.activeLabel}
      </label>
      <p className="text-xs text-slate-500">{h.programFixed}</p>
      {edit.result ? <Alert tone={edit.result.tone}>{edit.result.message}</Alert> : null}
      <Button type="submit" variant="secondary" disabled={edit.pending}>
        {edit.pending ? f.saving : h.saveProgram}
      </Button>
    </form>
  );
}

export type SubjectFormMode = { kind: 'create'; programId: string } | { kind: 'edit'; detail: CourseTemplateDetail };

/** Create a subject or save a new version of one (also used by the Academic management workspace). */
export function SubjectForm({ mode, onSaved, headingAs: Heading = 'h4' }: { mode: SubjectFormMode; onSaved: () => Promise<void>; headingAs?: 'h3' | 'h4' }) {
  const detail = mode.kind === 'edit' ? mode.detail : null;
  const [code, setCode] = useState(detail?.code ?? '');
  const [title, setTitle] = useState(detail?.latestVersion?.title ?? detail?.title ?? '');
  const [description, setDescription] = useState(detail?.latestVersion?.description ?? '');
  const [sections, setSections] = useState((detail?.latestVersion?.sections ?? []).map((s) => s.title).join('\n'));
  const [errors, setErrors] = useLocalizedState<Errors>({});
  const { run, pending, result } = useCsrfAction();
  const { t } = useLocale();
  const h = t.setup.hierarchy;
  const f = t.setup.fields;
  const baseVersion = detail ? (detail.latestVersion?.version ?? 0) : 0;

  // AP-SETUP-01: a version saved elsewhere (a syllabus applied) refreshes the fields, so the next save builds on it.
  const latest = useRef(detail);
  latest.current = detail;
  const latestVersionId = detail?.latestVersion?.id;
  useEffect(() => {
    const current = latest.current;
    if (!current) return;
    setTitle(current.latestVersion?.title ?? current.title);
    setDescription(current.latestVersion?.description ?? '');
    setSections((current.latestVersion?.sections ?? []).map((section) => section.title).join('\n'));
  }, [latestVersionId]);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    // Built with the catalog shown at render, so the messages follow the EN/ES switch (AP-I18N-01).
    const check = (cat: Messages) => {
      const h = cat.setup.hierarchy;
      const next: Errors = {};
      const c = detail ? undefined : codeError(code, cat);
      const titleProblem = textError(title, cat.errors.enterTitle, cat);
      const lines = sectionLines(sections);
      if (c) next.code = c;
      if (titleProblem) next.title = titleProblem;
      if (description.length > 2000) next.description = cat.errors.maxChars(2000);
      if (!lines.length) next.sections = h.sectionsRequired;
      else if (lines.length > 100 || lines.some((line) => line.length > 200)) next.sections = h.sectionsLimit;
      return next;
    };
    const next = check(t);
    setErrors(check);
    if (Object.keys(next).length) return;
    const lines = sectionLines(sections);
    const programId = detail ? detail.programId : mode.kind === 'create' ? mode.programId : null;
    // A new version keeps each existing section's visibility and (AP-SETUP-01) description, matched by title; new
    // sections are visible.
    const visibility = new Map((detail?.latestVersion?.sections ?? []).map((section) => [section.title, section.isVisible]));
    const summaries = new Map((detail?.latestVersion?.sections ?? []).map((section) => [section.title, section.summary]));
    const saved = await run(
      (csrf) =>
        api.createCourseTemplate(
          {
            code: detail ? detail.code : code.trim(),
            programId,
            title: title.trim(),
            ...(description.trim() ? { description: description.trim() } : {}),
            baseVersion,
            sections: lines.map((line) => {
              const summary = summaries.get(line);
              return { title: line, ...(summary ? { summary } : {}), isVisible: visibility.get(line) ?? true };
            }),
          },
          csrf,
        ),
      (version) => (detail ? h.savedVersion(version.version) : h.subjectCreated(version.code)),
    );
    if (saved) {
      if (!detail) {
        setCode('');
        setTitle('');
        setDescription('');
        setSections('');
      }
      await onSaved();
    }
  };

  const idp = detail ? 'edit-subject' : 'subject';
  return (
    <>
      {detail?.latestVersion ? (
        <div className="border-t border-slate-200 pt-4">
          <SyllabusStructure target={{ kind: 'subject', templateId: detail.id, baseVersion: detail.latestVersion.version }} onApplied={onSaved} />
        </div>
      ) : null}
      <form noValidate onSubmit={submit} className="space-y-4 border-t border-slate-200 pt-4" aria-labelledby={`${idp}-heading`}>
        <Heading id={`${idp}-heading`} className="font-semibold text-slate-900">
          {detail ? h.editSubject(baseVersion + 1) : h.newSubject}
        </Heading>
        <div className="grid gap-4 sm:grid-cols-2">
          {detail ? null : <TextField id={`${idp}-code`} label={f.code} value={code} onChange={(e) => setCode(e.target.value)} error={errors.code} placeholder="OPS-101" />}
          <TextField id={`${idp}-title`} label={f.title} value={title} onChange={(e) => setTitle(e.target.value)} error={errors.title} placeholder={h.subjectTitlePlaceholder} className={detail ? 'sm:col-span-2' : undefined} />
        </div>
        <Textarea id={`${idp}-description`} label={f.descriptionOptional} value={description} onChange={setDescription} error={errors.description} rows={2} />
        <Textarea id={`${idp}-sections`} label={h.sections} value={sections} onChange={setSections} error={errors.sections} hint={h.sectionsHint} rows={4} />
        {result ? <Alert tone={result.tone}>{result.message}</Alert> : null}
        <Button type="submit" variant={detail ? 'secondary' : 'primary'} disabled={pending}>
          {pending ? f.saving : detail ? h.saveVersion : h.createSubject}
        </Button>
      </form>
    </>
  );
}
