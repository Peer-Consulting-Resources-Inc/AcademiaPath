'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { EditProgramForm, NewProgramForm, SubjectForm } from '@/components/admin/academics/AcademicForms';
import { ProgramTypeBadge } from '@/components/courses/ProgramTypeBadge';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { RequireAuth } from '@/components/session/RequireAuth';
import { useSession } from '@/components/session/SessionProvider';
import { describeApiError } from '@/components/session/useCsrfAction';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Button, buttonClasses } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { PageHeader } from '@/components/ui/PageHeader';
import { LoadingCards } from '@/components/ui/Skeleton';
import { isApiError } from '@/lib/api/client';
import { api } from '@/lib/api/endpoints';
import type { CourseTemplateDetail } from '@/lib/api/types';
import { useAdminRecords } from './AdminOverview';

/** The one form open on the page: they share their field ids. */
type OpenForm = { kind: 'new-program' } | { kind: 'edit-program' | 'new-subject' | 'edit-subject'; id: string };
const FORM_ID = 'programs-form';

export function ProgramsOverview() {
  return <RequireAuth role="administrator">{() => <ProgramsContent />}</RequireAuth>;
}

/** Programs and their reusable subjects, created and edited here (AP-UX-01). Terms and offerings are not needed. */
function ProgramsContent() {
  const { t } = useLocale();
  const h = t.setup.hierarchy;
  const { state, load } = useAdminRecords();
  const [open, setOpen] = useState<OpenForm | null>(null);

  const isOpen = (form: OpenForm) => open?.kind === form.kind && ('id' in open ? 'id' in form && open.id === form.id : true);
  /** Opens a form, or closes it. `of` names what the form is about for screen readers. */
  const toggle = (form: OpenForm, label: string, of?: string) => (
    <Button size="sm" variant="secondary" aria-expanded={isOpen(form)} aria-controls={isOpen(form) ? FORM_ID : undefined} onClick={() => setOpen(isOpen(form) ? null : form)}>
      {isOpen(form) ? t.admin.closeForm : label}
      {of ? <span className="sr-only">: {of}</span> : null}
    </Button>
  );

  const header = (
    <PageHeader
      breadcrumbs={[{ label: t.nav.adminOverview, href: '/admin' }, { label: t.admin.programsTitle }]}
      breadcrumbLabel={t.common.breadcrumb}
      title={t.admin.programsTitle}
      description={t.admin.programsIntro}
      actions={
        <>
          <Link href="/courses/new" className={buttonClasses({ size: 'sm' })}>
            {t.newCourse.action}
          </Link>
          {toggle({ kind: 'new-program' }, h.newProgram)}
          <Link href="/admin/academics" className={buttonClasses({ variant: 'ghost', size: 'sm' })}>
            {t.admin.openStructure}
          </Link>
        </>
      }
    />
  );
  if (state.status === 'loading') return <div className="space-y-6">{header}<LoadingCards label={t.common.loading} /></div>;
  if (state.status === 'error') {
    return (
      <div className="space-y-6">
        {header}
        <Alert tone="error">
          {t.common.loadError}{' '}
          <button type="button" className="font-medium underline" onClick={() => void load()}>
            {t.common.retry}
          </button>
        </Alert>
      </div>
    );
  }
  const { programs, subjects, courses } = state.data;
  return (
    <div className="space-y-6">
      {header}
      {open?.kind === 'new-program' ? (
        <Card id={FORM_ID}>
          <NewProgramForm headingAs="h2" onCreated={load} />
        </Card>
      ) : null}
      {programs.length === 0 ? (
        <EmptyState title={t.admin.noPrograms} description={h.newProgramNote} />
      ) : (
        <ul className="grid gap-4 md:grid-cols-2">
          {programs.map((program) => {
            const own = subjects.filter((subject) => subject.programId === program.id);
            const openHere = open !== null && 'id' in open && (open.id === program.id || own.some((subject) => subject.id === open.id));
            return (
              <Card as="li" key={program.id} className={`space-y-3 ${openHere ? 'md:col-span-2' : ''}`} data-program={program.code}>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <h2 className="text-base font-semibold text-brand-600">{program.name}</h2>
                    <p className="text-xs text-slate-500">
                      {program.code} · {t.admin.subjectCount(own.length)} · {courses.filter((c) => c.programId === program.id).length} {t.admin.courses.toLowerCase()}
                    </p>
                  </div>
                  <span className="flex flex-wrap items-center gap-2">
                    <ProgramTypeBadge type={program.type} />
                    <Badge tone={program.isActive ? 'success' : 'warning'}>{program.isActive ? t.status.active : t.status.inactive}</Badge>
                  </span>
                </div>
                {program.description ? <p className="text-sm text-slate-600">{program.description}</p> : null}
                <div className="flex flex-wrap gap-2">
                  {toggle({ kind: 'edit-program', id: program.id }, h.editProgram, program.name)}
                  {toggle({ kind: 'new-subject', id: program.id }, h.newSubject, program.name)}
                  {program.isActive ? (
                    <Link href={`/courses/new?program=${program.id}`} className={buttonClasses({ variant: 'ghost', size: 'sm' })}>
                      {t.newCourse.action}
                      <span className="sr-only">: {program.name}</span>
                    </Link>
                  ) : null}
                </div>
                {isOpen({ kind: 'edit-program', id: program.id }) ? (
                  <div id={FORM_ID} className="border-t border-slate-200 pt-4">
                    <EditProgramForm program={program} onSaved={load} />
                  </div>
                ) : null}
                {isOpen({ kind: 'new-subject', id: program.id }) ? (
                  <div id={FORM_ID}>
                    <SubjectForm headingAs="h3" mode={{ kind: 'create', programId: program.id }} onSaved={load} />
                  </div>
                ) : null}
                {own.length ? (
                  <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200">
                    {own.map((subject) => (
                      <li key={subject.id} className="space-y-3 px-3 py-2 text-sm">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="min-w-0">
                            <span className="block font-medium break-words text-slate-800">{subject.title}</span>
                            <span className="block text-xs text-slate-500">
                              {subject.code} · {t.admin.version(subject.latestVersion?.version ?? 0)}
                            </span>
                          </span>
                          {toggle({ kind: 'edit-subject', id: subject.id }, t.admin.editSubject, subject.title)}
                        </div>
                        {isOpen({ kind: 'edit-subject', id: subject.id }) ? (
                          <div id={FORM_ID}>
                            <SubjectEditor subjectId={subject.id} onSaved={load} />
                          </div>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-sm text-slate-500">{t.admin.noSubjects}</p>
                )}
              </Card>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** Loads a subject's current version, then edits it (saving makes a new version; existing courses keep theirs). */
function SubjectEditor({ subjectId, onSaved }: { subjectId: string; onSaved: () => Promise<void> }) {
  const { t, locale } = useLocale();
  const { handleUnauthorized } = useSession();
  const [state, setState] = useState<{ detail: CourseTemplateDetail } | { error: unknown } | null>(null);
  const load = useCallback(async () => {
    try {
      setState({ detail: await api.getCourseTemplate(subjectId) });
    } catch (error) {
      if (isApiError(error, 401)) handleUnauthorized();
      setState({ error });
    }
  }, [subjectId, handleUnauthorized]);
  useEffect(() => {
    void load();
  }, [load]);
  if (!state) {
    return (
      <p role="status" className="text-sm text-slate-600">
        {t.setup.hierarchy.loadingSubject}
      </p>
    );
  }
  if ('error' in state) return <Alert tone="error">{describeApiError(state.error, locale)}</Alert>;
  return (
    <SubjectForm
      headingAs="h3"
      mode={{ kind: 'edit', detail: state.detail }}
      onSaved={async () => {
        await load();
        await onSaved();
      }}
    />
  );
}
