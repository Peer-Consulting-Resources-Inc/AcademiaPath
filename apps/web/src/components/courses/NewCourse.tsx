'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { codeError, sectionLines, Textarea, textError, type Errors } from '@/components/admin/academics/AcademicForms';
import { ProgramTypeBadge, ProgramTypeField } from '@/components/courses/ProgramTypeBadge';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { useLocalizedState } from '@/components/i18n/useLocalizedState';
import { RequireAuth } from '@/components/session/RequireAuth';
import { useSession } from '@/components/session/SessionProvider';
import { useCsrfAction } from '@/components/session/useCsrfAction';
import { useWorkspace } from '@/components/session/WorkspaceProvider';
import { Alert } from '@/components/ui/Alert';
import { Button, buttonClasses } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { SelectField, TextField } from '@/components/ui/Field';
import { PageHeader } from '@/components/ui/PageHeader';
import { LoadingCards } from '@/components/ui/Skeleton';
import { isApiError } from '@/lib/api/client';
import { api, loadAll } from '@/lib/api/endpoints';
import type { CourseTemplate, CurrentUser, ProgramType, Term } from '@/lib/api/types';
import { localizeTermName, type Messages } from '@/lib/i18n/messages';
import { institutionZone, todayIn } from '@/lib/timeZone';

type ProgramChoice = { id: string; code: string; name: string; type: ProgramType };
type SubjectChoice = { id: string; programId: string | null; code: string; title: string };
type Data = { programs: ProgramChoice[]; subjects: SubjectChoice[]; terms: Term[] };
type Source = 'existing' | 'new';

const toSubject = ({ id, programId, code, title }: CourseTemplate): SubjectChoice => ({ id, programId, code, title });

/** The term being taught today, else the next one to start, else the latest. */
function currentTerm(terms: Term[], today: string): Term | undefined {
  const byStart = [...terms].sort((a, b) => a.startsOn.localeCompare(b.startsOn));
  return byStart.find((term) => term.startsOn <= today && today <= term.endsOn) ?? byStart.find((term) => term.startsOn > today) ?? byStart.at(-1);
}

/** `SUBJECT-TERM`, with a number when the term already has that course code. */
function suggestCode(subjectCode: string, term: Term | undefined, taken: Set<string>): string {
  if (!subjectCode.trim() || !term) return '';
  const base = `${subjectCode.trim()}-${term.code}`;
  for (let n = 1; n < 100; n += 1) {
    const suffix = n === 1 ? '' : `-${n}`;
    const code = `${base.slice(0, 32 - suffix.length)}${suffix}`;
    if (!taken.has(code)) return code;
  }
  return base.slice(0, 32);
}

/**
 * AP-UX-01: one page that takes an administrator from a program to an open course: program, subject and offering, each
 * picked or created. Program managers prepare a subject the same way; opening the offering stays with administrators.
 * Nothing here decides permissions: the API authorizes and validates each request.
 */
export function NewCourse({ initialProgram, initialSubject }: { initialProgram: string | null; initialSubject: string | null }) {
  return <RequireAuth>{(user) => <Loader user={user} initialProgram={initialProgram} initialSubject={initialSubject} />}</RequireAuth>;
}

type Initial = { initialProgram: string | null; initialSubject: string | null };

function Loader({ user, ...initial }: { user: CurrentUser } & Initial) {
  const { t } = useLocale();
  const n = t.newCourse;
  const { handleUnauthorized } = useSession();
  const { status, managedPrograms } = useWorkspace();
  const isAdmin = user.systemRole === 'administrator';
  const allowed = isAdmin || managedPrograms.length > 0;
  const [data, setData] = useState<Data | null>(null);
  const [failed, setFailed] = useState(false);

  // Managers' programs come from the workspace; its reloads must not start this form again.
  const managed = managedPrograms.map((program) => program.id).join(',');
  const load = useCallback(async () => {
    setFailed(false);
    try {
      if (isAdmin) {
        const [programs, subjects, terms] = await Promise.all([
          loadAll((page) => api.listPrograms(page)),
          loadAll((page) => api.listCourseTemplates(page)),
          loadAll((page) => api.listTerms(page)),
        ]);
        setData({ programs: programs.filter((program) => program.isActive), subjects: subjects.map(toSubject), terms });
      } else {
        const { items } = await api.myManagedPrograms();
        const subjects = await Promise.all(items.map((program) => loadAll((page) => api.listCourseTemplates(page, program.id))));
        setData({ programs: items.filter((program) => program.isActive), subjects: subjects.flat().map(toSubject), terms: [] });
      }
    } catch (error) {
      if (isApiError(error, 401)) handleUnauthorized();
      setFailed(true);
    }
  }, [isAdmin, handleUnauthorized]);
  useEffect(() => {
    if (isAdmin || managed) void load();
  }, [isAdmin, managed, load]);

  if (!allowed && status === 'ready') return <EmptyState titleAs="h1" title={n.notAllowedTitle} description={n.notAllowedDescription} />;
  const header = (
    <PageHeader
      title={n.title}
      description={isAdmin ? n.intro : n.managerIntro}
      breadcrumbLabel={t.common.breadcrumb}
      breadcrumbs={[isAdmin ? { label: t.nav.programsSubjects, href: '/admin/programs' } : { label: t.nav.academicManagement, href: '/academic' }, { label: n.title }]}
    />
  );
  return (
    <div className="space-y-6">
      {header}
      {failed ? (
        <Alert tone="error">
          {t.common.loadError}{' '}
          <button type="button" className="font-medium underline" onClick={() => void load()}>
            {t.common.retry}
          </button>
        </Alert>
      ) : data ? (
        <Steps data={data} isAdmin={isAdmin} {...initial} />
      ) : (
        <LoadingCards label={t.common.loading} count={3} />
      )}
    </div>
  );
}

function Step({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <Card as="section" aria-labelledby={`${id}-heading`} className="space-y-4" data-new-course-step={id}>
      <h2 id={`${id}-heading`} className="text-lg font-semibold text-brand-600">
        {title}
      </h2>
      {children}
    </Card>
  );
}

/** A labelled group of radio buttons, each choice as large as its label. */
function Choices<T extends string>({ name, legend, value, options, onChange }: { name: string; legend: string; value: T; options: Array<{ value: T; label: string; hint?: string }>; onChange: (value: T) => void }) {
  return (
    <fieldset>
      <legend className="text-sm font-medium text-slate-800">{legend}</legend>
      <div className="mt-1 grid gap-2 sm:grid-cols-2">
        {options.map((option) => (
          <label key={option.value} className="flex min-h-11 cursor-pointer items-start gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800 has-checked:border-brand-600 has-checked:bg-brand-50">
            <input type="radio" name={name} value={option.value} checked={value === option.value} onChange={() => onChange(option.value)} className="mt-0.5" />
            <span>
              <span className="block font-medium">{option.label}</span>
              {option.hint ? <span className="block text-xs text-slate-600">{option.hint}</span> : null}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** The fields in page order, to move to the first one with a problem. */
const FIELD_ORDER = ['programId', 'programCode', 'programName', 'subjectId', 'subjectCode', 'subjectTitle', 'subjectSections', 'term', 'courseCode', 'courseTitle'] as const;
const fieldId = (key: (typeof FIELD_ORDER)[number]) => `new-course-${key}`;

function Steps({ data, isAdmin, initialProgram, initialSubject }: { data: Data; isAdmin: boolean } & Initial) {
  const { t, locale } = useLocale();
  const n = t.newCourse;
  const h = t.setup.hierarchy;
  const f = t.setup.fields;
  const router = useRouter();
  const { courses, reload } = useWorkspace();
  const { run, pending, result } = useCsrfAction();
  const [errors, setErrors] = useLocalizedState<Errors>({});

  const [programs, setPrograms] = useState(data.programs);
  const [subjects, setSubjects] = useState(data.subjects);
  const fromSubject = data.subjects.find((subject) => subject.id === initialSubject && data.programs.some((program) => program.id === subject.programId));
  const [programSource, setProgramSource] = useState<Source>(data.programs.length || !isAdmin ? 'existing' : 'new');
  const [programId, setProgramId] = useState(
    fromSubject?.programId ?? data.programs.find((program) => program.id === initialProgram)?.id ?? (data.programs.length === 1 ? data.programs[0]!.id : ''),
  );
  const [programCode, setProgramCode] = useState('');
  const [programName, setProgramName] = useState('');
  const [programType, setProgramType] = useState<ProgramType>('academic');

  const [subjectSource, setSubjectSource] = useState<Source>('existing');
  const [subjectId, setSubjectId] = useState(fromSubject?.id ?? '');
  const [subjectCode, setSubjectCode] = useState('');
  const [subjectTitle, setSubjectTitle] = useState('');
  const [sections, setSections] = useState('');
  // AP-REBUILD-01 C1: no sections yet; the team sets them up from the syllabus file on the course page.
  const [sectionSource, setSectionSource] = useState<'write' | 'syllabus'>('write');
  const newSections = sectionSource === 'write' ? sectionLines(sections) : [];

  const [termId, setTermId] = useState(() => currentTerm(data.terms, todayIn(institutionZone()))?.id ?? '');
  // Null: still the suggestion, which follows the subject and the term.
  const [typedCode, setTypedCode] = useState<string | null>(null);
  const [typedTitle, setTypedTitle] = useState<string | null>(null);
  const [status, setStatus] = useState<'draft' | 'published'>('draft');
  const [kept, setKept] = useState<string[]>([]);
  const [opening, setOpening] = useState<string | null>(null);

  const newProgram = programSource === 'new';
  const ownSubjects = newProgram ? [] : subjects.filter((subject) => subject.programId === programId);
  const mustCreateSubject = newProgram || (programId !== '' && ownSubjects.length === 0);
  const newSubject = mustCreateSubject || subjectSource === 'new';
  const chosenSubject = newSubject ? null : (ownSubjects.find((subject) => subject.id === subjectId) ?? null);
  const term = data.terms.find((entry) => entry.id === termId);
  const taken = useMemo(() => new Set(courses.filter((course) => course.termId === termId).map((course) => course.code)), [courses, termId]);
  const courseCode = typedCode ?? suggestCode(newSubject ? subjectCode : (chosenSubject?.code ?? ''), term, taken);
  const courseTitle = typedTitle ?? (newSubject ? subjectTitle : (chosenSubject?.title ?? ''));
  // A manager has nothing to save when the subject already exists.
  const canSubmit = isAdmin || newSubject;

  const check = (cat: Messages): Errors => {
    const next: Errors = {};
    const set = (key: (typeof FIELD_ORDER)[number], message: string | undefined) => {
      if (message) next[key] = message;
    };
    if (newProgram) {
      set('programCode', codeError(programCode, cat));
      set('programName', textError(programName, cat.errors.enterName, cat));
    } else if (!programId) set('programId', cat.newCourse.chooseProgram);
    if (newSubject) {
      set('subjectCode', codeError(subjectCode, cat));
      set('subjectTitle', textError(subjectTitle, cat.errors.enterTitle, cat));
      if (sectionSource === 'write' && !newSections.length) set('subjectSections', cat.setup.hierarchy.sectionsRequired);
      else if (newSections.length > 100 || newSections.some((line) => line.length > 200)) set('subjectSections', cat.setup.hierarchy.sectionsLimit);
    } else if (programId && !chosenSubject) set('subjectId', cat.newCourse.chooseSubject);
    if (isAdmin) {
      set('courseCode', codeError(courseCode, cat));
      set('courseTitle', textError(courseTitle, cat.errors.enterTitle, cat));
    }
    return next;
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const problems = check(t);
    setErrors(check);
    const first = FIELD_ORDER.find((key) => problems[key]);
    if (first) return document.getElementById(fieldId(first))?.focus();
    const done: string[] = [];
    const saved = await run(async (csrf) => {
      // Each thing created is selected at once: if a later step fails, trying again never creates it twice.
      let inProgram = programId;
      if (newProgram) {
        const program = await api.createProgram({ code: programCode.trim(), name: programName.trim(), type: programType }, csrf);
        setPrograms((list) => [...list, program]);
        setProgramSource('existing');
        setProgramId(program.id);
        setSubjectSource('new');
        inProgram = program.id;
        done.push(program.name);
        setKept([...done]);
      }
      let ofSubject = chosenSubject?.id ?? '';
      if (newSubject) {
        const created = await api.createCourseTemplate(
          { code: subjectCode.trim(), programId: inProgram, title: subjectTitle.trim(), baseVersion: 0, sections: newSections.map((title) => ({ title, isVisible: true })) },
          csrf,
        );
        setSubjects((list) => [...list, { id: created.templateId, programId: inProgram, code: created.code, title: created.title }]);
        setSubjectSource('existing');
        setSubjectId(created.templateId);
        ofSubject = created.templateId;
        done.push(created.title);
        setKept([...done]);
      }
      return isAdmin ? await api.createCourse({ programId: inProgram, termId, templateId: ofSubject, code: courseCode.trim(), title: courseTitle.trim(), status }, csrf) : null;
    });
    if (!saved) return;
    setOpening(saved.title);
    await reload();
    router.push(`/courses/${saved.id}`);
  };

  const sources = (labels: Record<Source, string>) => (['existing', 'new'] as const).map((value) => ({ value, label: labels[value] }));
  const selectedProgram = programs.find((program) => program.id === programId);
  return (
    <form noValidate onSubmit={submit} aria-label={n.title} className="space-y-6" data-new-course>
      <Step id="program" title={n.step(1, n.program)}>
        {isAdmin && programs.length ? <Choices name="program-source" legend={n.programSource} value={programSource} options={sources(n.programOptions)} onChange={setProgramSource} /> : null}
        {newProgram ? (
          <>
            <TextField id={fieldId('programCode')} label={f.code} value={programCode} onChange={(event) => setProgramCode(event.target.value)} error={errors.programCode} placeholder="IT-MGMT" />
            <TextField id={fieldId('programName')} label={f.name} value={programName} onChange={(event) => setProgramName(event.target.value)} error={errors.programName} placeholder={h.programNamePlaceholder} />
            <ProgramTypeField id="new-course-program-type" value={programType} onChange={setProgramType} />
          </>
        ) : (
          <>
            <SelectField
              id={fieldId('programId')}
              label={n.program}
              value={programId}
              onChange={(event) => {
                setProgramId(event.target.value);
                setSubjectId('');
              }}
              error={errors.programId}
              options={[...(programId ? [] : [{ value: '', label: n.chooseProgram }]), ...programs.map((program) => ({ value: program.id, label: `${program.name} (${program.code})` }))]}
            />
            {selectedProgram ? <ProgramTypeBadge type={selectedProgram.type} /> : null}
          </>
        )}
      </Step>

      <Step id="subject" title={n.step(2, n.subject)}>
        {mustCreateSubject ? (
          <p className="text-sm text-slate-600">{newProgram ? n.subjectOfNewProgram : n.noSubjects}</p>
        ) : (
          <Choices name="subject-source" legend={n.subjectSource} value={subjectSource} options={sources(n.subjectOptions)} onChange={setSubjectSource} />
        )}
        {newSubject ? (
          <>
            <TextField id={fieldId('subjectCode')} label={f.code} value={subjectCode} onChange={(event) => setSubjectCode(event.target.value)} error={errors.subjectCode} />
            <TextField id={fieldId('subjectTitle')} label={f.title} value={subjectTitle} onChange={(event) => setSubjectTitle(event.target.value)} error={errors.subjectTitle} />
            <Choices
              name="section-source"
              legend={n.sectionSource}
              value={sectionSource}
              options={[
                { value: 'write', label: n.sectionOptions.write },
                { value: 'syllabus', label: n.sectionOptions.syllabus, hint: n.syllabusHint },
              ]}
              onChange={setSectionSource}
            />
            {sectionSource === 'write' ? (
              <Textarea id={fieldId('subjectSections')} label={h.sections} value={sections} onChange={setSections} error={errors.subjectSections} hint={h.sectionsHint} rows={5} />
            ) : null}
          </>
        ) : (
          <SelectField
            id={fieldId('subjectId')}
            label={n.subject}
            value={chosenSubject?.id ?? ''}
            disabled={!programId}
            onChange={(event) => setSubjectId(event.target.value)}
            error={errors.subjectId}
            options={[...(chosenSubject ? [] : [{ value: '', label: n.chooseSubject }]), ...ownSubjects.map((subject) => ({ value: subject.id, label: `${subject.title} (${subject.code})` }))]}
          />
        )}
      </Step>

      <Step id="offering" title={n.step(3, n.offering)}>
        {!isAdmin ? (
          <p className="text-sm text-slate-700">{n.managerOffering}</p>
        ) : data.terms.length === 0 ? (
          <Alert tone="info">
            {n.noTerms}{' '}
            <Link href="/admin/academics" className="font-medium underline">
              {n.openStructure}
            </Link>
          </Alert>
        ) : (
          <>
            <p className="text-sm text-slate-600">{n.offeringHint}</p>
            <SelectField
              id={fieldId('term')}
              label={f.term}
              value={termId}
              onChange={(event) => setTermId(event.target.value)}
              options={[...data.terms].sort((a, b) => b.startsOn.localeCompare(a.startsOn)).map((entry) => ({ value: entry.id, label: `${entry.code} · ${localizeTermName(entry.name, locale)}` }))}
            />
            <TextField id={fieldId('courseCode')} label={f.courseCode} suggested value={courseCode} onChange={(event) => setTypedCode(event.target.value)} error={errors.courseCode} />
            <TextField id={fieldId('courseTitle')} label={f.title} suggested value={courseTitle} onChange={(event) => setTypedTitle(event.target.value)} error={errors.courseTitle} />
            <Choices
              name="offering-status"
              legend={f.status}
              value={status}
              options={[
                { value: 'draft', label: t.status.draft, hint: n.draftHint },
                { value: 'published', label: t.status.published, hint: n.publishedHint },
              ]}
              onChange={setStatus}
            />
          </>
        )}
      </Step>

      <div className="space-y-3">
        {result?.tone === 'error' ? <Alert tone="error">{result.message}</Alert> : null}
        {result?.tone === 'error' && kept.length ? <Alert tone="info">{n.kept(kept)}</Alert> : null}
        {!isAdmin && kept.length && !result ? <Alert tone="success">{n.subjectReady(kept.at(-1)!)}</Alert> : null}
        {opening ? <Alert tone="success">{n.opening(opening)}</Alert> : null}
        <div className="flex flex-wrap gap-3">
          {canSubmit && (!isAdmin || data.terms.length > 0) ? (
            <Button type="submit" size="lg" disabled={pending || opening !== null}>
              {pending || opening ? n.creating : isAdmin ? n.createOpen : h.createSubject}
            </Button>
          ) : null}
          {isAdmin ? null : (
            <Link href="/academic" className={buttonClasses({ variant: 'secondary', size: 'lg' })}>
              {n.openSubjects}
            </Link>
          )}
        </div>
      </div>
    </form>
  );
}
