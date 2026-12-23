'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { contentAbilities } from '@/components/content/contentDisplay';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { RequireAuth } from '@/components/session/RequireAuth';
import { useSession } from '@/components/session/SessionProvider';
import { TutorConversation, useTutorConversation } from '@/components/tutor/TutorView';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Button, buttonClasses } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { isApiError } from '@/lib/api/client';
import { api } from '@/lib/api/endpoints';
import type { Activity, Course, CurrentUser, StudyPackProgress, StudyPackStudentModule, StudyPackStudentOutline } from '@/lib/api/types';
import { QuickCheck } from './QuickCheck';
import { SectionNotes } from './SectionNotes';
import { SectionsBar, StudyTopBar, useDocumentHref, useStudyHref } from './chrome';
import { AskAssistantContext, BlockView, linkTerms, renderPieces, RevealCard, sourceLabel, type ReaderTerm } from './shared';

type Version = 'approved' | 'working';
type ReaderProps = { courseId: string; activityId: string; version: Version; initialSection: string | null; initialSegment: number | null };
type Loaded = { course: Course; activity: Activity; outline: StudyPackStudentOutline; progress: StudyPackProgress | null };
type ModuleDetail = StudyPackStudentModule['module'];
type FlatSection = StudyPackStudentOutline['modules'][number]['sections'][number] & { moduleId: string; moduleIndex: number; first: boolean };
type Loadable<T> = { status: 'loading' } | { status: 'error' } | { status: 'ready'; value: T };
type ModuleProgress = StudyPackProgress['modules'][number];
const STATE_TONES = { not_started: 'neutral', reading: 'gold', practising: 'warning', mastered: 'success' } as const;

/**
 * AP-STUDY-02 study pack reader. Students read the approved pack of a document (staff can preview the working revision
 * with `?version=working`): modules and sections with read ticks, the key takeaway, reading cards that appear as they
 * scroll in, key-term popovers, quick checks checked by the server, Mark read, private notes saved automatically, and
 * the guided study assistant in a side panel. Every text shown is the document's own; only labels are interface
 * wording. The reader resumes at the section read last.
 */
export function StudyReader(props: ReaderProps) {
  return <RequireAuth>{(user) => <Reader {...props} user={user} />}</RequireAuth>;
}

function Reader({ courseId, activityId, version, initialSection, initialSegment, user }: ReaderProps & { user: CurrentUser }) {
  const { t } = useLocale();
  const r = t.studyPacks.reader;
  const { handleUnauthorized, getCsrfToken } = useSession();
  const backHref = useDocumentHref(courseId, activityId);
  const [state, setState] = useState<{ status: 'loading' | 'missing' | 'error' } | { status: 'ready'; data: Loaded }>({ status: 'loading' });
  const [sectionId, setSectionId] = useState<string | null>(null);
  const [resumed, setResumed] = useState<string | null>(null);
  const [readIds, setReadIds] = useState<Set<string>>(new Set());
  // AP-STUDY-03: Not started · Reading · Practising · Mastered, as the API computes them.
  const [moduleStates, setModuleStates] = useState<Record<string, ModuleProgress>>({});
  const [modules, setModules] = useState<Record<string, Loadable<ModuleDetail>>>({});
  const [notes, setNotes] = useState<Record<string, Loadable<Record<string, string>>>>({});
  const [contentsOpen, setContentsOpen] = useState(false);
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [assistantStarted, setAssistantStarted] = useState(false);
  // AP-STUDY-04: a question a key term's popover asked the study assistant (the panel asks it once).
  const [assistantQuestion, setAssistantQuestion] = useState<{ text: string; key: number } | null>(null);
  const [readError, setReadError] = useState(false);
  const focusSection = useRef(false);
  const saving = version === 'approved';

  const load = useCallback(async () => {
    try {
      const [course, activity, outline, progress] = await Promise.all([
        api.getCourse(courseId),
        api.getActivity(courseId, activityId),
        api.getStudyPackOutline(courseId, activityId, version),
        version === 'approved' ? api.getStudyPackProgress(courseId, activityId) : Promise.resolve(null),
      ]);
      const sections = outline.modules.flatMap((module) => module.sections);
      let start: string | null = null;
      if (initialSection && sections.some((section) => section.id === initialSection)) start = initialSection;
      else if (initialSegment !== null) start = [...sections].reverse().find((section) => section.segmentIndex <= initialSegment)?.id ?? sections[0]?.id ?? null;
      else if (progress?.lastSectionId) {
        start = progress.lastSectionId;
        setResumed(start);
      }
      setReadIds(new Set(progress?.readSectionIds ?? []));
      setModuleStates(Object.fromEntries((progress?.modules ?? []).map((module) => [module.moduleId, module])));
      setSectionId(start);
      setState({ status: 'ready', data: { course, activity, outline, progress } });
    } catch (failure) {
      if (isApiError(failure, 401)) handleUnauthorized();
      setState({ status: isApiError(failure, 404) || isApiError(failure, 403) ? 'missing' : 'error' });
    }
  }, [courseId, activityId, version, initialSection, initialSegment, handleUnauthorized]);

  useEffect(() => {
    void load();
  }, [load]);

  const data = state.status === 'ready' ? state.data : null;
  const flat: FlatSection[] = useMemo(
    () =>
      data?.outline.modules.flatMap((module, moduleIndex) =>
        module.sections.map((section, index) => ({ ...section, moduleId: module.id, moduleIndex, first: index === 0 })),
      ) ?? [],
    [data],
  );
  const current = flat.find((section) => section.id === sectionId) ?? null;
  const moduleId = current?.moduleId ?? null;

  // The current module's content and the reader's notes on it, loaded once.
  useEffect(() => {
    if (!moduleId || modules[moduleId]) return;
    setModules((all) => ({ ...all, [moduleId]: { status: 'loading' } }));
    api.getStudyPackModule(courseId, activityId, moduleId, version).then(
      (value) => setModules((all) => ({ ...all, [moduleId]: { status: 'ready', value: value.module } })),
      (failure: unknown) => {
        if (isApiError(failure, 401)) handleUnauthorized();
        setModules((all) => ({ ...all, [moduleId]: { status: 'error' } }));
      },
    );
  }, [moduleId, modules, courseId, activityId, version, handleUnauthorized]);
  useEffect(() => {
    if (!moduleId || !saving || notes[moduleId]) return;
    setNotes((all) => ({ ...all, [moduleId]: { status: 'loading' } }));
    api.listStudyPackNotes(courseId, activityId, moduleId).then(
      (value) => setNotes((all) => ({ ...all, [moduleId]: { status: 'ready', value: Object.fromEntries(value.items.map((item) => [item.sectionId, item.body])) } })),
      () => setNotes((all) => ({ ...all, [moduleId]: { status: 'error' } })),
    );
  }, [moduleId, saving, notes, courseId, activityId]);

  // Remember where the reader is (to resume there) and keep the address shareable.
  useEffect(() => {
    if (!data) return;
    const url = new URL(window.location.href);
    if (sectionId) url.searchParams.set('section', sectionId);
    else url.searchParams.delete('section');
    url.searchParams.delete('segment');
    window.history.replaceState(window.history.state, '', url);
    if (!sectionId || !saving) return;
    void getCsrfToken()
      .then((csrf) => api.setStudyPackPosition(courseId, activityId, sectionId, csrf))
      .catch((failure: unknown) => {
        if (isApiError(failure, 401)) handleUnauthorized();
      });
  }, [data, sectionId, saving, courseId, activityId, getCsrfToken, handleUnauthorized]);

  // Moving to another section starts at its heading (for keyboard and screen reader users too).
  useEffect(() => {
    if (!focusSection.current) return;
    const heading = document.getElementById(sectionId ? 'reader-section-heading' : 'reader-heading');
    if (!heading) return;
    focusSection.current = false;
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
    focusSection.current = true;
    setResumed(null);
    setContentsOpen(false);
    setReadError(false);
    setSectionId(id);
  };

  const toggleRead = async (id: string, read: boolean) => {
    setReadError(false);
    if (!saving) {
      setReadIds((ids) => {
        const next = new Set(ids);
        if (read) next.add(id);
        else next.delete(id);
        return next;
      });
      return;
    }
    try {
      const progress = await api.markStudyPackSection(courseId, activityId, id, read, await getCsrfToken());
      setReadIds(new Set(progress.readSectionIds));
      setModuleStates(Object.fromEntries(progress.modules.map((module) => [module.moduleId, module])));
    } catch (failure) {
      if (isApiError(failure, 401)) handleUnauthorized();
      setReadError(true);
    }
  };

  const noteSaved = useCallback(
    (id: string, body: string) => {
      setNotes((all) => {
        const module = flat.find((section) => section.id === id)?.moduleId;
        const entry = module ? all[module] : undefined;
        if (!module || entry?.status !== 'ready') return all;
        return { ...all, [module]: { status: 'ready', value: { ...entry.value, [id]: body } } };
      });
    },
    [flat],
  );

  if (state.status === 'loading') {
    return (
      <p role="status" className="text-sm text-slate-600">
        {r.loading}
      </p>
    );
  }
  if (state.status !== 'ready') {
    return (
      <EmptyState
        titleAs="h1"
        title={t.studyPacks.heading}
        description={state.status === 'missing' ? r.unavailable : r.loadError}
        action={
          <Link href={backHref} className={buttonClasses({ variant: 'secondary', size: 'sm' })}>
            {r.backToDocument}
          </Link>
        }
      />
    );
  }

  const { course, activity, outline } = state.data;
  const tutorAllowed = contentAbilities(user, course.viewerRole).tutor && version === 'approved';
  const total = flat.length;
  const readCount = flat.filter((section) => readIds.has(section.id)).length;
  const percent = total ? Math.round((readCount / total) * 100) : 0;
  const index = current ? flat.indexOf(current) : -1;
  const lastId = state.data.progress?.lastSectionId ?? null;
  const toggleAssistant = () => {
    setAssistantStarted(true);
    setAssistantOpen((value) => !value);
  };

  return (
    <AskAssistantContext.Provider value={tutorAllowed ? askAssistant : null}>
      <div className="space-y-6" data-testid="study-reader">
        <StudyTopBar
          courseId={courseId}
          activityId={activityId}
          title={activity.title}
          read={readCount}
          total={total}
          current="read"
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

        {current ? (
          <div className="grid gap-6 lg:grid-cols-[14rem_minmax(0,1fr)] xl:grid-cols-[14rem_minmax(0,760px)_18rem] xl:justify-center">
            <nav aria-label={r.contents} className="hidden lg:row-span-2 lg:block lg:self-start lg:sticky lg:top-40 lg:max-h-[calc(100vh-11rem)] lg:overflow-y-auto">
              <Outline outline={outline} current={current.id} readIds={readIds} onOpen={open} onOverview={() => open(null)} />
            </nav>
            <SectionView
              key={current.id}
              courseId={courseId}
              activityId={activityId}
              version={version}
              outline={outline}
              section={current}
              module={modules[current.moduleId] ?? { status: 'loading' }}
              read={readIds.has(current.id)}
              readError={readError}
              resumed={resumed === current.id}
              previous={index > 0 ? flat[index - 1]! : null}
              next={index < flat.length - 1 ? flat[index + 1]! : null}
              onToggleRead={(read) => void toggleRead(current.id, read)}
              onOpen={open}
            />
            <aside className="space-y-3 lg:col-start-2 xl:col-start-3 xl:row-start-1 xl:self-start xl:sticky xl:top-40">
              {saving ? (
                notes[current.moduleId]?.status === 'ready' ? (
                  <SectionNotes
                    key={current.id}
                    courseId={courseId}
                    activityId={activityId}
                    sectionId={current.id}
                    sectionTitle={current.title ?? r.untitledSection}
                    initial={(notes[current.moduleId] as { value: Record<string, string> }).value[current.id] ?? ''}
                    onSaved={noteSaved}
                  />
                ) : notes[current.moduleId]?.status === 'error' ? (
                  <Alert tone="error">{r.loadError}</Alert>
                ) : null
              ) : (
                <p className="rounded-2xl bg-white p-4 text-sm text-slate-600 ring-1 ring-slate-200">{r.notesPreview}</p>
              )}
            </aside>
          </div>
        ) : (
          <Overview
            course={course}
            activity={activity}
            outline={outline}
            readIds={readIds}
            readCount={readCount}
            total={total}
            percent={percent}
            lastId={lastId && flat.some((section) => section.id === lastId) ? lastId : null}
            firstId={flat[0]?.id ?? null}
            states={version === 'approved' ? moduleStates : null}
            courseId={courseId}
            activityId={activityId}
            onOpen={open}
          />
        )}

        {contentsOpen ? (
          <ContentsDialog onClose={closeContents}>
            <Outline outline={outline} current={current?.id ?? null} readIds={readIds} onOpen={open} onOverview={() => open(null)} />
          </ContentsDialog>
        ) : null}
        {tutorAllowed && assistantStarted ? (
          <AssistantPanel courseId={courseId} activityId={activityId} open={assistantOpen} onClose={closeAssistant} question={assistantQuestion} onAsked={askedAssistant} />
        ) : null}
      </div>
    </AskAssistantContext.Provider>
  );
}

function Overview({
  course,
  activity,
  outline,
  readIds,
  readCount,
  total,
  percent,
  lastId,
  firstId,
  states,
  courseId,
  activityId,
  onOpen,
}: {
  states: Record<string, ModuleProgress> | null;
  courseId: string;
  activityId: string;
  course: Course;
  activity: Activity;
  outline: StudyPackStudentOutline;
  readIds: Set<string>;
  readCount: number;
  total: number;
  percent: number;
  lastId: string | null;
  firstId: string | null;
  onOpen: (id: string) => void;
}) {
  const studyHref = useStudyHref();
  const { t } = useLocale();
  const r = t.studyPacks.reader;
  return (
    <section aria-labelledby="reader-heading" className="mx-auto max-w-[760px] space-y-6">
      <div className="space-y-3">
        <p className="eyebrow text-slate-500">{course.title}</p>
        <h1 id="reader-heading" tabIndex={-1} className="text-[1.9rem] leading-tight font-bold text-brand-700 sm:text-[2.4rem]">
          {activity.title}
        </h1>
        <Badge tone="brand" wrap>
          {t.studyPacks.label}
        </Badge>
        <div className="rounded-2xl bg-white p-4 ring-1 ring-slate-200">
          <p className="text-sm font-semibold text-slate-900">{r.progressHeading}</p>
          <p className="mt-1 text-sm text-slate-600">{r.sectionsRead(readCount, total)}</p>
          <div className="mt-2">
            <SectionsBar read={readCount} total={total} percent={percent} />
          </div>
          {lastId || firstId ? (
            <Button className="mt-3" onClick={() => onOpen((lastId ?? firstId)!)}>
              {lastId ? r.continue : r.start}
            </Button>
          ) : null}
        </div>
      </div>
      {states ? (
        <div className="rounded-2xl bg-white p-4 ring-1 ring-slate-200" data-testid="reader-mock-exam">
          <h2 className="text-base font-semibold text-slate-900">{t.studyPacks.exam.heading}</h2>
          <p className="mt-1 text-sm text-slate-600">{t.studyPacks.exam.intro(outline.mockExam.questionCount, outline.mockExam.timeLimitMinutes, outline.mockExam.passPercent)}</p>
          <p className="mt-1 text-xs text-slate-500">{t.studyPacks.masteryHint}</p>
          <Link href={studyHref(courseId, activityId, 'exam')} className={buttonClasses({ variant: 'secondary', size: 'sm', className: 'mt-3' })}>
            {t.studyPacks.exam.start}
          </Link>
        </div>
      ) : null}
      <div>
        <h2 className="text-lg font-semibold text-slate-900">{r.modulesHeading}</h2>
        <ol className="mt-3 grid gap-4 sm:grid-cols-2">
          {outline.modules.map((module) => {
            const read = module.sections.filter((section) => readIds.has(section.id)).length;
            const next = module.sections.find((section) => !readIds.has(section.id)) ?? module.sections[0];
            const modulePercent = module.sections.length ? Math.round((read / module.sections.length) * 100) : 0;
            return (
              <li key={module.id} className="flex flex-col gap-3 rounded-2xl bg-white p-4 shadow-panel ring-1 ring-slate-200" data-testid={`reader-module-${module.id}`}>
                <div>
                  <p className="eyebrow text-slate-500">{r.moduleOf(module.number, outline.modules.length)}</p>
                  <h3 lang={outline.language} className="mt-1 text-base font-semibold break-words text-slate-900">
                    {module.title}
                  </h3>
                  {module.edited ? (
                    <Badge tone="gold" wrap>
                      {t.studyPacks.edited}
                    </Badge>
                  ) : null}
                  <p className="mt-1 text-xs text-slate-500">
                    {r.sectionsRead(read, module.sections.length)} · {r.minutes(module.readingMinutes)}
                  </p>
                </div>
                <SectionsBar read={read} total={module.sections.length} percent={modulePercent} />
                {states?.[module.id] ? (
                  <p className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
                    <Badge tone={STATE_TONES[states[module.id]!.state]} wrap>
                      {t.studyPacks.states[states[module.id]!.state]}
                    </Badge>
                    {states[module.id]!.bestPracticePercent !== null ? <span>{t.studyPacks.practice.best(states[module.id]!.bestPracticePercent!)}</span> : null}
                  </p>
                ) : null}
                <div className="flex flex-wrap gap-2">
                  {next ? (
                    <Button size="sm" variant="secondary" onClick={() => onOpen(next.id)}>
                      {read ? r.continue : r.start}
                      <span className="sr-only">: {module.title}</span>
                    </Button>
                  ) : null}
                  {states ? (
                    <>
                      <Link href={studyHref(courseId, activityId, 'flashcards', `?module=${module.id}`)} className={buttonClasses({ variant: 'ghost', size: 'sm' })}>
                        {t.studyPacks.tabs.flashcards}
                        <span className="sr-only">: {module.title}</span>
                      </Link>
                      <Link href={studyHref(courseId, activityId, 'practice', `?module=${module.id}`)} className={buttonClasses({ variant: 'ghost', size: 'sm' })}>
                        {t.studyPacks.tabs.practice}
                        <span className="sr-only">: {module.title}</span>
                      </Link>
                    </>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ol>
      </div>
    </section>
  );
}

function Outline({
  outline,
  current,
  readIds,
  onOpen,
  onOverview,
}: {
  outline: StudyPackStudentOutline;
  current: string | null;
  readIds: Set<string>;
  onOpen: (id: string) => void;
  onOverview: () => void;
}) {
  const { t } = useLocale();
  const r = t.studyPacks.reader;
  return (
    <div className="space-y-4" data-testid="reader-outline">
      <button type="button" onClick={onOverview} className="text-sm font-semibold text-brand-700 hover:underline">
        {r.allModules}
      </button>
      <ol className="space-y-4">
        {outline.modules.map((module) => (
          <li key={module.id}>
            <p className="text-xs font-semibold tracking-wide text-slate-500 uppercase">{r.moduleOf(module.number, outline.modules.length)}</p>
            <p lang={outline.language} className="text-sm font-semibold break-words text-slate-900">
              {module.title}
            </p>
            <ol className="mt-1 space-y-0.5">
              {module.sections.map((section) => {
                const read = readIds.has(section.id);
                const here = section.id === current;
                return (
                  <li key={section.id}>
                    <button
                      type="button"
                      onClick={() => onOpen(section.id)}
                      aria-current={here ? 'location' : undefined}
                      className={`flex w-full items-start gap-2 rounded-lg px-2 py-1.5 text-left text-sm ${here ? 'bg-brand-50 font-semibold text-brand-800' : 'text-slate-700 hover:bg-slate-100'}`}
                    >
                      <span
                        aria-hidden="true"
                        className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[0.65rem] ${read ? 'bg-emerald-600 text-white' : 'ring-1 ring-slate-300'}`}
                      >
                        {read ? '✓' : ''}
                      </span>
                      <span lang={outline.language} className="min-w-0 break-words">
                        {section.title ?? r.untitledSection}
                      </span>
                      <span className="sr-only">({read ? r.read : r.notRead})</span>
                    </button>
                  </li>
                );
              })}
            </ol>
          </li>
        ))}
      </ol>
    </div>
  );
}

function SectionView({
  courseId,
  activityId,
  version,
  outline,
  section,
  module,
  read,
  readError,
  resumed,
  previous,
  next,
  onToggleRead,
  onOpen,
}: {
  courseId: string;
  activityId: string;
  version: Version;
  outline: StudyPackStudentOutline;
  section: FlatSection;
  module: Loadable<ModuleDetail>;
  read: boolean;
  readError: boolean;
  resumed: boolean;
  previous: FlatSection | null;
  next: FlatSection | null;
  onToggleRead: (read: boolean) => void;
  onOpen: (id: string) => void;
}) {
  const { t } = useLocale();
  const r = t.studyPacks.reader;
  const { getCsrfToken } = useSession();
  const language = outline.language;
  const moduleOutline = outline.modules[section.moduleIndex]!;
  const detail = module.status === 'ready' ? module.value : null;
  const content = detail?.sections.find((entry) => entry.id === section.id) ?? null;

  // Key terms of the module become popovers at their first appearance in this section's text.
  const pieces = useMemo(() => {
    if (!detail || !content) return new Map();
    const terms: ReaderTerm[] = detail.keyTerms.map((term) => ({ id: term.id, term: term.term, definition: term.definition, example: term.example, sourceLabel: term.source ? sourceLabel(t, term.source.label) : null, team: term.team }));
    const texts: Array<[string, string]> = [];
    for (const card of content.cards) {
      for (const block of card.blocks) {
        if (block.kind === 'paragraph') texts.push([block.id, block.text]);
        else if (block.kind === 'bullets' || block.kind === 'steps') block.items.forEach((item, index) => texts.push([`${block.id}:${index}`, item]));
        else if (block.kind === 'cards' || block.kind === 'comparison') block.items.forEach((item, index) => texts.push([`${block.id}:${index}`, item.text]));
      }
    }
    return linkTerms(texts, terms);
  }, [detail, content, t]);

  return (
    <article aria-labelledby="reader-section-heading" className="mx-auto w-full max-w-[760px] min-w-0 space-y-6" data-testid="reader-section">
      <header className="space-y-2">
        <p className="eyebrow text-slate-500">{r.moduleOf(moduleOutline.number, outline.modules.length)}</p>
        <h1 lang={language} className="text-[1.6rem] leading-tight font-bold break-words text-brand-700 sm:text-[2rem]">
          {moduleOutline.title}
        </h1>
        {moduleOutline.edited ? (
          <Badge tone="gold" wrap>
            {t.studyPacks.edited}
          </Badge>
        ) : null}
        {resumed ? (
          <p role="status" className="text-sm text-slate-600">
            {r.resumed(section.title ?? r.untitledSection)}
          </p>
        ) : null}
      </header>

      {section.first && detail?.keyTakeaway ? (
        <div className="rounded-2xl border-l-4 border-brand-600 bg-white p-4 shadow-panel ring-1 ring-slate-200 sm:p-5" data-testid="key-takeaway">
          <p className="eyebrow text-brand-700">{r.keyTakeaway}</p>
          <p lang={language} className="mt-2 text-lg leading-relaxed font-medium text-slate-900">
            {detail.keyTakeaway.text}
          </p>
        </div>
      ) : null}
      {section.first && detail?.keyPoints.length ? (
        <div className="rounded-2xl bg-white p-4 ring-1 ring-slate-200 sm:p-5">
          <h2 className="text-sm font-semibold text-slate-900">{r.inThisModule}</h2>
          <ul lang={language} className="mt-2 list-disc space-y-1.5 pl-5 text-slate-700">
            {detail.keyPoints.map((point) => (
              <li key={point.id}>
                {point.text}
                {point.edited ? <span className="ml-1 text-xs text-slate-500">({t.studyPacks.edited})</span> : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="space-y-1">
        <h2 id="reader-section-heading" tabIndex={-1} lang={language} className="text-xl font-semibold break-words text-slate-900 sm:text-2xl">
          {section.title ?? r.untitledSection}
        </h2>
        <p className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
          {r.minutes(section.readingMinutes)}
          {section.edited ? (
            <Badge tone="gold" wrap>
              {t.studyPacks.edited}
            </Badge>
          ) : null}
        </p>
      </div>

      {module.status === 'loading' ? (
        <p role="status" className="text-sm text-slate-600">
          {r.loading}
        </p>
      ) : module.status === 'error' || !content ? (
        <Alert tone="error">{r.loadError}</Alert>
      ) : (
        <>
          {content.keyPoints.length ? (
            <div className="rounded-2xl bg-brand-50/50 p-4 ring-1 ring-brand-100">
              <h3 className="text-sm font-semibold text-brand-800">{r.keyPoints}</h3>
              <ul lang={language} className="mt-2 list-disc space-y-1 pl-5 text-slate-800">
                {content.keyPoints.map((point) => (
                  <li key={point.id}>{point.text}</li>
                ))}
              </ul>
            </div>
          ) : null}
          <div className="space-y-4">
            {content.cards.map((card) => (
              <RevealCard key={card.id} className="space-y-3 rounded-2xl bg-white p-4 text-[1.0625rem] leading-relaxed text-slate-800 shadow-panel ring-1 ring-slate-200 sm:p-6">
                <div lang={language} className="space-y-3">
                  {card.blocks.map((block) => (
                    <BlockView key={block.id} block={block} renderText={(text, key) => renderPieces(pieces.get(key), text)} />
                  ))}
                </div>
              </RevealCard>
            ))}
          </div>
          {content.quickCheck ? (
            <QuickCheck
              question={content.quickCheck}
              language={language}
              onAnswered={() => {
                if (!read) onToggleRead(true);
              }}
              check={async (choice) => api.checkStudyPackAnswer(courseId, activityId, content.quickCheck!.id, choice, version, await getCsrfToken())}
            />
          ) : null}
        </>
      )}

      <div className="flex flex-col gap-3 border-t border-slate-200 pt-4 sm:flex-row sm:items-center sm:justify-between">
        <Button variant={read ? 'secondary' : 'primary'} aria-pressed={read} onClick={() => onToggleRead(!read)} data-testid="mark-read">
          <span aria-hidden="true">{read ? '✓ ' : ''}</span>
          {read ? r.markedRead : r.markRead}
        </Button>
        <div className="flex flex-wrap gap-2">
          {previous ? (
            <Button variant="secondary" onClick={() => onOpen(previous.id)}>
              {r.previous}
            </Button>
          ) : null}
          {next ? <Button onClick={() => onOpen(next.id)}>{r.next}</Button> : <p className="text-sm text-slate-600">{r.finished}</p>}
        </div>
      </div>
      {readError ? <Alert tone="error">{r.notSaved}</Alert> : null}
    </article>
  );
}

/** Phones: the outline in a dialog (Escape closes it and focus returns to the Contents button). */
function ContentsDialog({ onClose, children }: { onClose: () => void; children: React.ReactNode }) {
  const { t } = useLocale();
  const r = t.studyPacks.reader;
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    close.current?.focus();
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      opener?.focus();
    };
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex bg-slate-900/40 lg:hidden" onClick={onClose}>
      <div
        id="reader-contents-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="reader-contents-heading"
        className="h-full w-[min(22rem,90vw)] overflow-y-auto bg-white p-4 shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="mb-3 flex items-center justify-between gap-2">
          <h2 id="reader-contents-heading" className="text-base font-semibold text-slate-900">
            {r.contents}
          </h2>
          <Button ref={close} size="sm" variant="ghost" onClick={onClose}>
            {r.closeContents}
          </Button>
        </div>
        {children}
      </div>
    </div>
  );
}

/** The guided study assistant (rule-based, no generative AI) for this document, in a side panel. */
function AssistantPanel({
  courseId,
  activityId,
  open,
  onClose,
  question,
  onAsked,
}: {
  courseId: string;
  activityId: string;
  open: boolean;
  onClose: () => void;
  question: { text: string; key: number } | null;
  onAsked: () => void;
}) {
  const { t } = useLocale();
  const r = t.studyPacks.reader;
  const noop = useCallback(() => undefined, []);
  const conversation = useTutorConversation({ courseId, allowed: true, lessonId: activityId, onLessonUnavailable: noop });
  const { askText } = conversation;
  // A key term's "Ask the study assistant": asked once, then cleared.
  const asked = useRef(0);
  useEffect(() => {
    if (!question || asked.current === question.key) return;
    asked.current = question.key;
    void askText(question.text);
    onAsked();
  }, [question, askText, onAsked]);
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement as HTMLElement | null;
    close.current?.focus();
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      opener?.focus();
    };
  }, [open, onClose]);
  return (
    <aside
      id="reader-assistant"
      aria-labelledby="reader-assistant-heading"
      hidden={!open}
      className="fixed inset-y-0 right-0 z-50 flex w-full max-w-md flex-col bg-ivory shadow-2xl ring-1 ring-slate-200"
      data-testid="reader-assistant"
    >
      <div className="flex items-start justify-between gap-3 border-b border-slate-200 bg-white p-4">
        <div className="min-w-0 space-y-1">
          <h2 id="reader-assistant-heading" className="text-base font-semibold text-slate-900">
            {r.assistant}
          </h2>
          <Badge tone="warning" wrap>
            {t.tutor.badge}
          </Badge>
        </div>
        <Button ref={close} size="sm" variant="ghost" onClick={onClose}>
          {r.close}
          <span className="sr-only"> ({r.closeAssistant})</span>
        </Button>
      </div>
      <div className="flex-1 overflow-y-auto p-4">
        <TutorConversation courseId={courseId} conversation={conversation} />
      </div>
    </aside>
  );
}
