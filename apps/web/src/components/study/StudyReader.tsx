'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { contentAbilities } from '@/components/content/contentDisplay';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { RequireAuth } from '@/components/session/RequireAuth';
import { useSession } from '@/components/session/SessionProvider';
import { Alert } from '@/components/ui/Alert';
import { Button, buttonClasses } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { isApiError } from '@/lib/api/client';
import { api } from '@/lib/api/endpoints';
import type { Course, CurrentUser, StudyPackProgress, StudyPackStudentOutline } from '@/lib/api/types';
import { StudyTopBar, useDocumentHref, useStudyHref } from './chrome';
import { courseModules, type CourseModule } from './courseModules';
import { ModulePage, type ModuleDetail } from './ModulePage';
import { AssistantPanel, ContentsDialog, ModuleOutline } from './ReaderPanels';
import { SectionNotes } from './SectionNotes';
import { SectionPage } from './SectionPage';
import { AskAssistantContext } from './shared';

type Version = 'approved' | 'working';
type ReaderProps = { courseId: string; activityId: string; version: Version; initialSegment: number | null };
type Loaded = { course: Course; outline: StudyPackStudentOutline; detail: ModuleDetail; progress: StudyPackProgress | null; modules: CourseModule[] };
type Notes = { status: 'loading' } | { status: 'error' } | { status: 'ready'; value: Record<string, string> };

/**
 * AP-STUDY-02 study pack reader, laid out by module and section (AP-REBUILD-01 C1). A document is one module: its first
 * page has the key takeaway and where to start (`?module=…`), and every section has its own page (`?section=…`), with the
 * module's sections, read ticks and progress beside it, private notes saved automatically, and the guided study
 * assistant in a side panel. Students read the approved pack; staff can preview the working revision
 * (`?version=working`). Every text shown is the document's own; only labels are interface wording. Opened without an
 * address of its own, the reader resumes at the section read last.
 */
export function StudyReader(props: ReaderProps) {
  return <RequireAuth>{(user) => <Reader {...props} user={user} />}</RequireAuth>;
}

function Reader({ courseId, activityId, version, initialSegment, user }: ReaderProps & { user: CurrentUser }) {
  const { t } = useLocale();
  const r = t.studyPacks.reader;
  const { handleUnauthorized, getCsrfToken } = useSession();
  const params = useSearchParams();
  const documentHref = useDocumentHref(courseId, activityId);
  const studyHref = useStudyHref();
  const [state, setState] = useState<{ status: 'loading' | 'missing' | 'error' } | { status: 'ready'; data: Loaded }>({ status: 'loading' });
  const [resumed, setResumed] = useState<string | null>(null);
  const [readIds, setReadIds] = useState<ReadonlySet<string>>(new Set());
  const [notes, setNotes] = useState<Notes>({ status: 'loading' });
  const [contentsOpen, setContentsOpen] = useState(false);
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [assistantStarted, setAssistantStarted] = useState(false);
  // AP-STUDY-04: a question a key term's popover asked the study assistant (the panel asks it once).
  const [assistantQuestion, setAssistantQuestion] = useState<{ text: string; key: number } | null>(null);
  const [readError, setReadError] = useState(false);
  const focusHeading = useRef(false);
  const saving = version === 'approved';

  /** The address is the reader's state, so a section can be linked, reloaded and left with the Back button. */
  const goTo = useCallback((sectionId: string | null, method: 'push' | 'replace') => {
    const url = new URL(window.location.href);
    for (const key of ['section', 'segment', 'module']) url.searchParams.delete(key);
    if (sectionId) url.searchParams.set('section', sectionId);
    else url.searchParams.set('module', 'm1');
    window.history[method === 'push' ? 'pushState' : 'replaceState'](null, '', url);
  }, []);

  const load = useCallback(async () => {
    try {
      const [course, outline, progress, packs] = await Promise.all([
        api.getCourse(courseId),
        api.getStudyPackOutline(courseId, activityId, version),
        version === 'approved' ? api.getStudyPackProgress(courseId, activityId) : Promise.resolve(null),
        // Only for the module's number and its neighbours in the course: the reader works without them.
        api.myCourseStudyPacks(courseId, undefined, true).catch(() => ({ items: [] })),
      ]);
      const [module] = outline.modules;
      if (!module) return setState({ status: 'missing' });
      const detail = (await api.getStudyPackModule(courseId, activityId, module.id, version)).module;
      const query = new URLSearchParams(window.location.search);
      const known = (id: string | null) => module.sections.some((section) => section.id === id);
      const last = progress?.lastSectionId ?? null;
      if (!known(query.get('section'))) {
        if (initialSegment !== null) goTo([...module.sections].reverse().find((section) => section.segmentIndex <= initialSegment)?.id ?? module.sections[0]?.id ?? null, 'replace');
        else if (!query.has('module') && last && known(last)) {
          setResumed(last);
          goTo(last, 'replace');
        }
      }
      setReadIds(new Set(progress?.readSectionIds ?? []));
      setState({ status: 'ready', data: { course, outline, detail, progress, modules: courseModules(packs.items) } });
    } catch (failure) {
      if (isApiError(failure, 401)) handleUnauthorized();
      setState({ status: isApiError(failure, 404) || isApiError(failure, 403) ? 'missing' : 'error' });
    }
  }, [courseId, activityId, version, initialSegment, goTo, handleUnauthorized]);
  useEffect(() => {
    void load();
  }, [load]);

  const data = state.status === 'ready' ? state.data : null;
  const requested = params.get('section');
  const section = useMemo(() => data?.outline.modules[0]!.sections.find((entry) => entry.id === requested) ?? null, [data, requested]);
  const sectionId = section?.id ?? null;
  const ready = data !== null;

  // The reader's notes on the module, loaded once.
  useEffect(() => {
    if (!ready || !saving) return;
    let active = true;
    api.listStudyPackNotes(courseId, activityId, 'm1').then(
      (value) => active && setNotes({ status: 'ready', value: Object.fromEntries(value.items.map((item) => [item.sectionId, item.body])) }),
      () => active && setNotes({ status: 'error' }),
    );
    return () => {
      active = false;
    };
  }, [ready, saving, courseId, activityId]);

  // Remember where the reader is, to resume there.
  useEffect(() => {
    if (!sectionId || !saving) return;
    void getCsrfToken()
      .then((csrf) => api.setStudyPackPosition(courseId, activityId, sectionId, csrf))
      .catch((failure: unknown) => {
        if (isApiError(failure, 401)) handleUnauthorized();
      });
  }, [sectionId, saving, courseId, activityId, getCsrfToken, handleUnauthorized]);

  // Moving to another page starts at its heading (for keyboard and screen reader users too).
  useEffect(() => {
    if (!focusHeading.current) return;
    const heading = document.getElementById(sectionId ? 'reader-section-heading' : 'reader-heading');
    if (!heading) return;
    focusHeading.current = false;
    heading.scrollIntoView({ block: 'start' });
    heading.focus({ preventScroll: true });
  });

  // Stable, so the dialog and panel move focus only when they open and close.
  const closeContents = useCallback(() => setContentsOpen(false), []);
  const closeAssistant = useCallback(() => setAssistantOpen(false), []);
  const askAssistant = useCallback((text: string) => {
    setAssistantStarted(true);
    setAssistantOpen(true);
    setAssistantQuestion((current) => ({ text, key: (current?.key ?? 0) + 1 }));
  }, []);
  const askedAssistant = useCallback(() => setAssistantQuestion(null), []);

  const open = (id: string | null) => {
    focusHeading.current = true;
    setResumed(null);
    setContentsOpen(false);
    setReadError(false);
    goTo(id, 'push');
  };

  const toggleRead = async (id: string, read: boolean) => {
    setReadError(false);
    if (!saving) {
      setReadIds((ids) => (read ? new Set([...ids, id]) : new Set([...ids].filter((entry) => entry !== id))));
      return;
    }
    try {
      const progress = await api.markStudyPackSection(courseId, activityId, id, read, await getCsrfToken());
      setReadIds(new Set(progress.readSectionIds));
    } catch (failure) {
      if (isApiError(failure, 401)) handleUnauthorized();
      setReadError(true);
    }
  };

  const noteSaved = useCallback((id: string, body: string) => {
    setNotes((current) => (current.status === 'ready' ? { status: 'ready', value: { ...current.value, [id]: body } } : current));
  }, []);

  if (state.status === 'loading') {
    return (
      <p role="status" className="text-sm text-slate-600">
        {r.loading}
      </p>
    );
  }
  if (!data) {
    return (
      <EmptyState
        titleAs="h1"
        title={t.studyPacks.heading}
        description={state.status === 'missing' ? r.unavailable : r.loadError}
        action={
          <Link href={documentHref} className={buttonClasses({ variant: 'secondary', size: 'sm' })}>
            {r.backToDocument}
          </Link>
        }
      />
    );
  }

  const { course, outline, detail, progress, modules } = data;
  const module = outline.modules[0]!;
  const language = outline.language;
  const tutorAllowed = contentAbilities(user, course.viewerRole).tutor && version === 'approved';
  const position = modules.findIndex((entry) => entry.activityId === activityId);
  const mine = position < 0 ? null : modules[position]!;
  const label = mine?.number != null ? r.moduleNumber(mine.number) : t.studyPacks.module;
  const name = mine?.name ?? module.title;
  const previousModule = position > 0 ? modules[position - 1]! : null;
  const nextModule = position >= 0 ? (modules[position + 1] ?? null) : null;
  const readCount = module.sections.filter((entry) => readIds.has(entry.id)).length;
  const startAt = module.sections.find((entry) => !readIds.has(entry.id) && entry.id === progress?.lastSectionId)?.id ?? module.sections.find((entry) => !readIds.has(entry.id))?.id ?? null;
  const contents = (
    <ModuleOutline
      module={module}
      label={label}
      name={name}
      language={language}
      current={sectionId}
      readIds={readIds}
      onOpen={open}
      footer={
        version === 'approved' && module.practiceQuestionCount > 0 ? (
          <Link href={studyHref(courseId, activityId, 'practice', '?module=m1')} className={buttonClasses({ variant: 'secondary', size: 'sm', className: 'w-full' })}>
            {r.goToPractice}
          </Link>
        ) : null
      }
    />
  );
  const toggleAssistant = () => {
    setAssistantStarted(true);
    setAssistantOpen((value) => !value);
  };

  return (
    <AskAssistantContext.Provider value={tutorAllowed ? askAssistant : null}>
      <div className="space-y-8" data-testid="study-reader">
        <StudyTopBar
          courseId={courseId}
          activityId={activityId}
          outline={outline}
          read={readCount}
          current="read"
          {...(version === 'working' ? { back: { href: documentHref, label: r.backToDocument } } : {})}
          actions={
            <>
              <Button size="sm" variant="secondary" className="shrink-0 lg:hidden" aria-expanded={contentsOpen} aria-controls="reader-contents-dialog" onClick={() => setContentsOpen(true)}>
                {r.contents}
              </Button>
              {tutorAllowed ? (
                <Button size="sm" variant={assistantOpen ? 'primary' : 'secondary'} className="shrink-0" aria-expanded={assistantOpen} aria-controls="reader-assistant" onClick={toggleAssistant}>
                  {r.assistant}
                </Button>
              ) : null}
            </>
          }
        />

        {version === 'working' ? <Alert tone="info">{r.preview}</Alert> : null}

        <div className="grid gap-8 lg:grid-cols-[14.5rem_minmax(0,1fr)] lg:gap-6 xl:grid-cols-[17rem_minmax(0,760px)] xl:justify-center xl:gap-8">
          <nav aria-label={r.contents} className="hidden rounded-2xl bg-white p-4 shadow-panel ring-1 ring-slate-200 lg:sticky lg:top-52 lg:row-span-2 lg:block lg:max-h-[calc(100vh-14rem)] lg:self-start lg:overflow-y-auto">
            {contents}
          </nav>
          {section ? (
            <SectionPage
              key={section.id}
              courseId={courseId}
              activityId={activityId}
              version={version}
              module={module}
              detail={detail}
              section={section}
              label={label}
              language={language}
              read={readIds.has(section.id)}
              readIds={readIds}
              readError={readError}
              resumed={resumed === section.id}
              nextModule={nextModule}
              onToggleRead={(read) => void toggleRead(section.id, read)}
              onOpen={open}
            />
          ) : (
            <ModulePage
              courseId={courseId}
              activityId={activityId}
              module={module}
              detail={detail}
              label={label}
              name={name}
              language={language}
              readIds={readIds}
              startAt={startAt}
              previous={previousModule}
              next={nextModule}
              preview={version === 'working'}
              onOpen={open}
            />
          )}
          {section ? (
            <aside className="mx-auto w-full max-w-[760px] space-y-3 lg:col-start-2">
              {!saving ? (
                <p className="rounded-2xl bg-white p-4 text-sm text-slate-600 ring-1 ring-slate-200">{r.notesPreview}</p>
              ) : notes.status === 'ready' ? (
                <SectionNotes
                  key={section.id}
                  courseId={courseId}
                  activityId={activityId}
                  sectionId={section.id}
                  sectionTitle={section.title ?? r.untitledSection}
                  initial={notes.value[section.id] ?? ''}
                  onSaved={noteSaved}
                />
              ) : notes.status === 'error' ? (
                <Alert tone="error">{r.loadError}</Alert>
              ) : null}
            </aside>
          ) : null}
        </div>

        {contentsOpen ? <ContentsDialog onClose={closeContents}>{contents}</ContentsDialog> : null}
        {tutorAllowed && assistantStarted ? (
          <AssistantPanel courseId={courseId} activityId={activityId} open={assistantOpen} onClose={closeAssistant} question={assistantQuestion} onAsked={askedAssistant} />
        ) : null}
      </div>
    </AskAssistantContext.Provider>
  );
}
