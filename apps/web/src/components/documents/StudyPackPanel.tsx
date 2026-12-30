'use client';

import Link from 'next/link';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useContentReview } from '@/components/content/useContentReview';
import { WhoCanApprove } from '@/components/content/WhoCanApprove';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { useSession } from '@/components/session/SessionProvider';
import { useCsrfAction } from '@/components/session/useCsrfAction';
import { Alert } from '@/components/ui/Alert';
import { Badge, type BadgeTone } from '@/components/ui/Badge';
import { Button, buttonClasses } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { isApiError } from '@/lib/api/client';
import { api } from '@/lib/api/endpoints';
import type { DocumentDetail, StudyPack, StudyPackEdit, StudyPackModule, StudyPackRevision, StudyPackStaffView } from '@/lib/api/types';
import { segmentLabel } from './documentDisplay';
import { ReadingProgress, ReadingQuality } from './DocumentReading';
import { StudyPackInsights } from './StudyPackInsights';
import { StudyPackPreview } from './StudyPackPreview';
import { StudyPackTeamItems } from './StudyPackTeamItems';
import { useDocumentReading } from './useDocumentReading';

type State = { status: 'loading' } | { status: 'error' } | { status: 'ready'; view: StudyPackStaffView };
type Edit = (edit: StudyPackEdit) => Promise<boolean>;

const STATUS_TONES: Record<StudyPackRevision['status'], BadgeTone> = { draft: 'neutral', submitted: 'gold', approved: 'success', superseded: 'neutral', failed: 'danger' };
const LETTERS = ['A', 'B', 'C', 'D'];

/** The extraction's English label ("Page 3", "Slide 2", "Paragraph 5") in the interface language. */
function useSourceLabel() {
  const { t } = useLocale();
  return (label: string) => segmentLabel(t, label.startsWith('Slide') ? 'slide' : label.startsWith('Paragraph') ? 'paragraph' : 'page', label);
}

/**
 * AP-STUDY-01 staff panel on the document page: the study pack's status, quality stats, removed pages (with Restore),
 * a student preview, item edits and exclusions, rebuild, and publishing: at once without a content review (AP-REBUILD-01),
 * else the review flow (submit, then another person approves).
 * Every text shown is the document's own; only labels are interface wording. AP-STUDY-07A: only the section's main
 * study document has a pack (a material offers "Make this the main study document"); a main document without a pack
 * gets its draft built as soon as a content editor opens it; the extracted text is here, closed, to check against.
 */
export function StudyPackPanel({
  courseId,
  activityId,
  segments,
  version,
  onMainChanged,
}: {
  courseId: string;
  activityId: string;
  segments: DocumentDetail['document']['segments'];
  /** Changes when the document's own status does: publishing the document publishes its study content too. */
  version: string;
  /** The document or its place in the section changed (it became the main one, or was published with its content). */
  onMainChanged: () => void;
}) {
  const { session, handleUnauthorized } = useSession();
  const { t } = useLocale();
  const s = t.studyPacks;
  const [state, setState] = useState<State>({ status: 'loading' });
  const [comment, setComment] = useState('');
  const [building, setBuilding] = useState(false);
  const { run, pending, result, clearResult } = useCsrfAction();
  const commentId = useId();
  const autoBuilt = useRef(false);

  const load = useCallback(async () => {
    try {
      setState({ status: 'ready', view: await api.getStudyPack(courseId, activityId) });
    } catch (error) {
      if (isApiError(error, 401)) handleUnauthorized();
      setState({ status: 'error' });
    }
  }, [courseId, activityId, handleUnauthorized]);

  useEffect(() => {
    void load();
  }, [load, version]);

  // AP-REBUILD-01: without a review, a build is published at once and edits are published by whoever makes them.
  const reviewOn = useContentReview();
  const direct = reviewOn === false;
  const p = t.publishing.pack;

  const apply = (view: StudyPackStaffView | null) => {
    if (view) setState({ status: 'ready', view });
    return view !== null;
  };
  const rebuild = async (restoredPages?: number[]) => {
    setBuilding(true);
    const built = await run(
      (csrf) => api.buildStudyPack(courseId, activityId, restoredPages, csrf),
      (view) => (view.reading?.status === 'reading' ? t.publishing.reading.first : view.working || !view.live ? s.rebuilt(view.working?.revision ?? 0) : p.publishedMessage(view.live.revision)),
    );
    apply(built);
    setBuilding(false);
    if (built && direct) onMainChanged();
  };
  const publish = async () => {
    if (apply(await run((csrf) => api.publishStudyPack(courseId, activityId, csrf), (view) => p.publishedMessage(view.live?.revision ?? 0)))) onMainChanged();
  };
  const openDraft = async () => apply(await run((csrf) => api.openStudyPackDraft(courseId, activityId, csrf), () => p.editing));
  const submit = async () => apply(await run((csrf) => api.submitStudyPack(courseId, activityId, csrf), () => s.submitted));
  const makeMain = async () => {
    setBuilding(true);
    const ok = apply(await run((csrf) => api.setMainStudyDocument(courseId, activityId, csrf), (view) => (view.reading?.status === 'reading' ? t.publishing.reading.first : s.main.made)));
    setBuilding(false);
    if (ok) onMainChanged();
  };

  // AP-STUDY-07A: a main study document without any pack gets its draft built when a content editor opens it (once).
  const view = state.status === 'ready' ? state.view : null;
  const needsBuild = view !== null && view.mainStudyDocument && !view.working && !view.live && view.reading?.status !== 'reading' && view.permissions.edit;
  useEffect(() => {
    if (!needsBuild || autoBuilt.current) return;
    autoBuilt.current = true;
    void rebuild();
    // rebuild only changes with the document; this runs once per opened main document without a pack.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needsBuild]);
  // AP-REBUILD-01B: a PDF that is still being read is read on while the page is open.
  const progress = useDocumentReading(courseId, activityId, view?.reading ?? null, view?.permissions.edit === true, async () => {
    clearResult();
    await load();
    onMainChanged();
  });
  const review = async (decision: 'approve' | 'return') => {
    const ok = apply(
      await run(
        (csrf) => api.reviewStudyPack(courseId, activityId, decision, comment.trim(), csrf),
        (view) => (decision === 'approve' ? s.approvedMessage(view.live?.revision ?? 0) : s.returnedMessage),
      ),
    );
    if (ok) setComment('');
  };

  if (state.status === 'loading') {
    return (
      <Card>
        <p role="status" className="text-sm text-slate-600">
          {s.loading}
        </p>
      </Card>
    );
  }
  if (state.status === 'error') {
    return (
      <Alert tone="error">
        {s.loadError}{' '}
        <button type="button" className="font-medium underline" onClick={() => void load()}>
          {s.retry}
        </button>
      </Alert>
    );
  }

  const { working, live, permissions, mainStudyDocument, reading } = state.view;
  const beingRead = reading?.status === 'reading';
  const readingPart = !reading ? null : beingRead ? (
    <ReadingProgress reading={progress.reading ?? reading} error={progress.error} drive={permissions.edit} onResume={progress.resume} />
  ) : reading.quality ? (
    <ReadingQuality quality={reading.quality} />
  ) : null;
  if (!mainStudyDocument) {
    return (
      <Card as="section" aria-labelledby="study-pack-heading" className="space-y-4" data-testid="study-pack-panel" data-main-study-document="false">
        <h2 id="study-pack-heading" className="text-lg font-semibold text-brand-600">
          {s.heading}
        </h2>
        <p className="text-sm text-slate-700">{s.main.notMain}</p>
        {working || live ? <p className="text-sm text-slate-600">{s.main.keptHidden}</p> : null}
        {readingPart}
        {permissions.edit && !beingRead ? (
          <div className="space-y-1">
            <Button size="sm" onClick={() => void makeMain()} disabled={pending} aria-describedby="study-pack-main-hint">
              {s.main.makeMain}
            </Button>
            <p id="study-pack-main-hint" className="text-xs text-slate-500">
              {direct ? p.makeMainHint : s.main.makeMainHint}
            </p>
          </div>
        ) : null}
        {building ? (
          <p role="status" className="text-sm text-slate-700">
            {s.building}
          </p>
        ) : null}
        {result ? <Alert tone={result.tone}>{result.message}</Alert> : null}
        <SourceText segments={segments} />
      </Card>
    );
  }
  const editable = permissions.edit && working?.status === 'draft' && !pending;
  const edit: Edit = async (change) => {
    if (!working) return false;
    return apply(await run((csrf) => api.editStudyPack(courseId, activityId, working.revision, [change], csrf), () => s.saved));
  };
  const shown = working?.pack ? working : null;
  return (
    <>
      <Card as="section" aria-labelledby="study-pack-heading" className="space-y-4" data-testid="study-pack-panel">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <h2 id="study-pack-heading" className="text-lg font-semibold text-brand-600">
              {s.heading}
            </h2>
            <p>
              <Badge tone="brand" wrap>
                {s.label}
              </Badge>
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {working ? (
              <Badge tone={STATUS_TONES[working.status]} wrap>
                {`${s.working(working.revision)} · ${(direct ? p.status : s.status)[working.status]}`}
              </Badge>
            ) : null}
            {live ? (
              <Badge tone="success" wrap>
                {s.liveLine(live.revision)}
              </Badge>
            ) : (
              <Badge wrap>{s.noLive}</Badge>
            )}
          </div>
        </div>
        <p className="text-sm text-slate-600">{direct ? p.intro : s.intro}</p>
        {live ? (
          <Link href={`/courses/${courseId}/activities/${activityId}/study`} className={buttonClasses({ variant: 'secondary', size: 'sm' })}>
            {s.reader.previewApproved}
          </Link>
        ) : null}
        {building ? (
          <p role="status" className="text-sm text-slate-700">
            {autoBuilt.current && !working && !live ? s.main.autoBuilding : s.building}
          </p>
        ) : null}
        {result ? <Alert tone={result.tone}>{result.message}</Alert> : null}

        {readingPart}
        {!working && !live && !beingRead ? (
          <div className="flex flex-wrap items-center gap-3">
            <p className="text-sm text-slate-700">{s.noPack}</p>
            {permissions.edit ? (
              <Button size="sm" onClick={() => void rebuild()} disabled={pending}>
                {s.build}
              </Button>
            ) : null}
          </div>
        ) : null}

        {working?.status === 'failed' && working.failure ? (
          <Alert tone="error">
            <span className="font-medium">{s.failedTitle}.</span> {s.failureReasons[working.failure.code]}{' '}
            {permissions.edit ? (
              <Button size="sm" variant="secondary" className="ml-2" onClick={() => void rebuild()} disabled={pending}>
                {s.retry}
              </Button>
            ) : null}
          </Alert>
        ) : null}
        {reviewOn && working?.status === 'draft' && working.reviewComment ? <Alert tone="info">{s.returned(working.reviewComment)}</Alert> : null}

        {working && working.status !== 'failed' ? (
          <div className="space-y-3">
            <div className="flex flex-wrap gap-2 empty:hidden">
              {direct && permissions.edit ? (
                <Button size="sm" onClick={() => void publish()} disabled={pending} data-pack-publish>
                  {p.publish}
                </Button>
              ) : null}
              {direct && permissions.edit && working.status === 'submitted' ? (
                <Button size="sm" variant="secondary" onClick={() => void openDraft()} disabled={pending}>
                  {p.edit}
                </Button>
              ) : null}
              {reviewOn && permissions.submit && working.status === 'draft' ? (
                <Button size="sm" onClick={() => void submit()} disabled={pending}>
                  {s.submit}
                </Button>
              ) : null}
              {permissions.edit && working.status === 'draft' ? (
                <Button size="sm" variant="secondary" onClick={() => void rebuild()} disabled={pending} aria-describedby="study-pack-rebuild-hint">
                  {direct ? p.rebuild : s.rebuild}
                </Button>
              ) : null}
            </div>
            {permissions.edit && working.status === 'draft' ? (
              <p id="study-pack-rebuild-hint" className="text-xs text-slate-500">
                {direct ? p.rebuildHint : s.rebuildHint}
              </p>
            ) : null}
            {reviewOn && permissions.review ? (
              <div className="space-y-2 rounded-lg border border-slate-200 p-3">
                <label htmlFor={commentId} className="block text-sm font-medium text-slate-800">
                  {s.comment}
                </label>
                <textarea
                  id={commentId}
                  value={comment}
                  onChange={(event) => setComment(event.target.value)}
                  rows={2}
                  maxLength={2000}
                  aria-describedby={`${commentId}-hint`}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                />
                <p id={`${commentId}-hint`} className="text-xs text-slate-500">
                  {s.commentHint}
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" onClick={() => void review('approve')} disabled={pending}>
                    {s.approve}
                  </Button>
                  <Button size="sm" variant="secondary" onClick={() => void review('return')} disabled={pending || !comment.trim()}>
                    {s.returnAction}
                  </Button>
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
        {reviewOn && working?.status === 'submitted' && session.status === 'authenticated' && working.submittedByUserId === session.user.id ? <WhoCanApprove courseId={courseId} /> : null}
        {live && permissions.edit && (!working || (direct && working.status === 'failed')) ? (
          <div className="space-y-3">
            {direct ? (
              <div className="space-y-1">
                <Button size="sm" onClick={() => void openDraft()} disabled={pending} aria-describedby="study-pack-edit-hint" data-pack-edit>
                  {p.edit}
                </Button>
                <p id="study-pack-edit-hint" className="text-xs text-slate-500">
                  {p.editHint}
                </p>
              </div>
            ) : null}
            <div className="space-y-1">
              <Button size="sm" variant="secondary" onClick={() => void rebuild()} disabled={pending} aria-describedby="study-pack-rebuild-hint">
                {direct ? p.rebuild : s.rebuild}
              </Button>
              <p id="study-pack-rebuild-hint" className="text-xs text-slate-500">
                {direct ? p.rebuildHint : s.rebuildHint}
              </p>
            </div>
          </div>
        ) : null}

        {shown?.pack ? (
          <>
            <QualityStats revision={shown} pack={shown.pack} />
            <RemovedList pack={shown.pack} restoredPages={shown.restoredPages} canRestore={permissions.edit && shown.status === 'draft' && !pending} onRestore={(page) => void rebuild([...shown.restoredPages, page])} />
            <div className="flex flex-wrap gap-2">
              <Link href={`/courses/${courseId}/activities/${activityId}/study?version=working`} className={buttonClasses({ variant: 'secondary', size: 'sm' })}>
                {s.reader.previewWorking}
              </Link>
            </div>
            <details className="rounded-lg border border-slate-200 p-3">
              <summary className="cursor-pointer text-sm font-medium text-slate-800">{s.preview.show}</summary>
              <div className="mt-3">
                <StudyPackPreview courseId={courseId} activityId={activityId} version="working" revision={shown.revision} updatedAt={shown.updatedAt} />
              </div>
            </details>
            <section aria-labelledby="study-pack-editor-heading" className="space-y-3">
              <h3 id="study-pack-editor-heading" className="text-base font-semibold text-slate-900">
                {s.editor.heading}
              </h3>
              {!editable ? <p className="text-xs text-slate-500">{s.editor.readOnly}</p> : null}
              {/* AP-STUDY-07B: the course team's own key terms and questions, and items a rebuild left without a module. */}
              {editable ? <StudyPackTeamItems courseId={courseId} activityId={activityId} revision={shown.revision} pack={shown.pack} onView={(next) => apply(next)} reload={load} /> : null}
              <MockExamEditor mockExam={shown.pack.mockExam} editable={editable} onEdit={edit} />
              {shown.pack.examBank?.length ? (
                <ItemGroup title={s.team.examBankHeading(shown.pack.examBank.length)}>
                  {shown.pack.examBank.map((question) => (
                    <QuestionEditor key={question.id} question={question} editable={editable} onEdit={edit} />
                  ))}
                </ItemGroup>
              ) : null}
              {shown.pack.modules.map((module) => (
                <ModuleEditor key={module.id} module={module} weakTermIds={shown.weakTermIds} editable={editable} onEdit={edit} />
              ))}
            </section>
          </>
        ) : null}
        <SourceText segments={segments} />
      </Card>
      {/* AP-STUDY-04: insights per module, for teaching staff and administrators once a pack is approved. */}
      {permissions.insights ? <StudyPackInsights courseId={courseId} activityId={activityId} /> : null}
    </>
  );
}

function QualityStats({ revision, pack }: { revision: StudyPackRevision; pack: StudyPack }) {
  const { t, locale } = useLocale();
  const q = t.studyPacks.quality;
  const number = new Intl.NumberFormat(locale);
  const rejected = Object.entries(pack.stats.rejected).filter(([, count]) => count > 0);
  return (
    <details className="rounded-lg border border-slate-200 p-3" data-testid="study-pack-quality">
      <summary className="cursor-pointer text-sm font-medium text-slate-800">
        {q.heading} · {t.studyPacks.structure[pack.structureSource]}
        {revision.buildMs !== null ? ` · ${q.buildTime(revision.buildMs)}` : ''}
      </summary>
      <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-3">
        {(Object.keys(q.labels) as Array<keyof typeof q.labels>).map((key) => (
          <div key={key} className="flex justify-between gap-2 border-b border-slate-100 py-1">
            <dt className="text-slate-600">{q.labels[key]}</dt>
            <dd className="font-medium text-slate-900">{number.format(pack.stats[key])}</dd>
          </div>
        ))}
      </dl>
      {rejected.length ? (
        <div className="mt-3 text-sm">
          <p className="font-medium text-slate-800">{q.rejected}</p>
          <ul className="mt-1 list-disc pl-5 text-slate-700">
            {rejected.map(([gate, count]) => (
              <li key={gate}>
                {q.gates[gate as keyof typeof q.gates]}: {count}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {pack.modules.some((module) => module.flags.length) ? (
        <ul className="mt-3 space-y-1 text-sm">
          {pack.modules.flatMap((module) =>
            module.flags.map((flag) => (
              <li key={`${module.id}-${flag}`}>
                <Badge tone="warning">{`${t.studyPacks.preview.module} ${module.number}`}</Badge> {t.studyPacks.flags[flag]}
              </li>
            )),
          )}
        </ul>
      ) : null}
    </details>
  );
}

function RemovedList({ pack, restoredPages, canRestore, onRestore }: { pack: StudyPack; restoredPages: number[]; canRestore: boolean; onRestore: (page: number) => void }) {
  const { t } = useLocale();
  const r = t.studyPacks.removed;
  const sourceLabel = useSourceLabel();
  return (
    <details className="rounded-lg border border-slate-200 p-3" data-testid="study-pack-removed">
      <summary className="cursor-pointer text-sm font-medium text-slate-800">
        {r.heading} ({pack.removed.length})
      </summary>
      <p className="mt-2 text-xs text-slate-500">{r.intro}</p>
      {restoredPages.length ? <p className="mt-2 text-sm text-slate-700">{r.restoredPages(restoredPages.join(', '))}</p> : null}
      {pack.removed.length ? (
        <ul className="mt-2 divide-y divide-slate-100 text-sm">
          {pack.removed.map((entry, index) => (
            <li key={index} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span className="min-w-0 break-words text-slate-700">
                <Badge wrap>{r.reasons[entry.reason]}</Badge> <span className="text-slate-500">{sourceLabel(entry.source.label)}</span>
                {entry.count > 1 ? <span className="text-slate-500"> · {r.times(entry.count)}</span> : null} — <span className="italic">{entry.sample}</span>
              </span>
              {entry.scope === 'page' && entry.source.page !== null && canRestore ? (
                <Button size="sm" variant="secondary" onClick={() => onRestore(entry.source.page!)}>
                  {r.restore}
                  <span className="sr-only"> {sourceLabel(entry.source.label)}</span>
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-2 text-sm text-slate-600">{r.none}</p>
      )}
    </details>
  );
}

/** Marks shown next to an item: "added by the course team" (AP-STUDY-07B), "edited by the course team" and "Excluded". */
function Marks({ edited, excluded, team = false, weak = false }: { edited: boolean; excluded: boolean; team?: boolean; weak?: boolean }) {
  const { t } = useLocale();
  return (
    <>
      {team ? (
        <Badge tone="brand" wrap>
          {t.studyPacks.team.badge}
        </Badge>
      ) : null}
      {edited ? (
        <Badge tone="gold" wrap>
          {t.studyPacks.edited}
        </Badge>
      ) : null}
      {excluded ? <Badge tone="warning">{t.studyPacks.excluded}</Badge> : null}
      {/* AP-REBUILD-01 C1: a key term students do not see. */}
      {weak && !excluded ? <Badge tone="warning">{t.studyPacks.editor.weakTerm}</Badge> : null}
    </>
  );
}

function ModuleEditor({ module, weakTermIds, editable, onEdit }: { module: StudyPackModule; weakTermIds: string[]; editable: boolean; onEdit: Edit }) {
  const { t } = useLocale();
  const e = t.studyPacks.editor;
  return (
    <details className="rounded-lg border border-slate-200 p-3" data-testid={`study-pack-module-${module.id}`}>
      <summary className="cursor-pointer text-sm font-medium text-slate-900">
        {module.number}. {module.title} <Marks edited={module.edited} excluded={module.excluded} />
      </summary>
      <div className="mt-3 space-y-4">
        <EditableText label={e.moduleTitle} value={module.title} max={200} editable={editable} excluded={module.excluded} onSave={(title) => onEdit({ target: 'module', id: module.id, title })} onExclude={(excluded) => onEdit({ target: 'module', id: module.id, excluded })} />
        {module.keyTakeaway ? (
          <EditableText label={e.keyTakeaway} value={module.keyTakeaway.text} source={module.keyTakeaway.source.label} max={1000} multiline editable={editable} edited={module.keyTakeaway.edited} excluded={module.keyTakeaway.excluded} onSave={(text) => onEdit({ target: 'keyPoint', id: module.keyTakeaway!.id, text })} onExclude={(excluded) => onEdit({ target: 'keyPoint', id: module.keyTakeaway!.id, excluded })} />
        ) : null}
        <ItemGroup title={e.keyPoints}>
          {module.keyPoints.map((point) => (
            <EditableText key={point.id} value={point.text} source={point.source.label} max={1000} multiline editable={editable} edited={point.edited} excluded={point.excluded} onSave={(text) => onEdit({ target: 'keyPoint', id: point.id, text })} onExclude={(excluded) => onEdit({ target: 'keyPoint', id: point.id, excluded })} />
          ))}
        </ItemGroup>
        {module.sections.map((section) => (
          <div key={section.id} className="space-y-2 rounded-md bg-slate-50 p-2">
            <EditableText label={e.sectionTitle} value={section.title ?? e.untitledSection} max={200} editable={editable} edited={section.edited} excluded={section.excluded} onSave={(title) => onEdit({ target: 'section', id: section.id, title })} onExclude={(excluded) => onEdit({ target: 'section', id: section.id, excluded })} />
            {section.keyPoints.map((point) => (
              <EditableText key={point.id} value={point.text} source={point.source.label} max={1000} multiline editable={editable} edited={point.edited} excluded={point.excluded} onSave={(text) => onEdit({ target: 'keyPoint', id: point.id, text })} onExclude={(excluded) => onEdit({ target: 'keyPoint', id: point.id, excluded })} />
            ))}
          </div>
        ))}
        <ItemGroup title={`${e.terms} (${module.keyTerms.length})`}>
          {module.keyTerms.some((term) => weakTermIds.includes(term.id)) ? <p className="text-xs text-slate-600">{e.weakTermsHint}</p> : null}
          {module.keyTerms.map((term) => (
            <PairEditor
              key={term.id}
              labels={[e.term, e.definition]}
              values={[term.term, term.definition]}
              source={term.source?.label}
              team={term.origin === 'team'}
              weak={weakTermIds.includes(term.id)}
              editable={editable}
              edited={term.edited}
              excluded={term.excluded}
              onSave={([value, definition]) => onEdit({ target: 'term', id: term.id, term: value, definition })}
              onExclude={(excluded) => onEdit({ target: 'term', id: term.id, excluded })}
            />
          ))}
        </ItemGroup>
        <ItemGroup title={`${e.flashcards} (${module.flashcards.length})`}>
          {module.flashcards.map((card) => (
            <PairEditor
              key={card.id}
              kind={t.studyPacks.flashcardKinds[card.kind]}
              labels={[e.front, e.back]}
              values={[card.front, card.back]}
              source={card.source?.label}
              team={card.origin === 'team'}
              editable={editable}
              edited={card.edited}
              excluded={card.excluded}
              onSave={([front, back]) => onEdit({ target: 'flashcard', id: card.id, front, back })}
              onExclude={(excluded) => onEdit({ target: 'flashcard', id: card.id, excluded })}
            />
          ))}
        </ItemGroup>
        <ItemGroup title={`${e.questions} (${module.questions.length})`}>
          {module.questions.map((question) => (
            <QuestionEditor key={question.id} question={question} editable={editable} onEdit={onEdit} />
          ))}
        </ItemGroup>
      </div>
    </details>
  );
}

/**
 * AP-STUDY-03/04: the mock exam's settings: how many questions each exam draws, the time limit (exam mode) and the pass
 * mark. Saved on the draft like any edit, so they are reviewed before students see them.
 */
const MOCK_FIELDS = [
  { key: 'questionCount', min: 1, max: 100 },
  { key: 'timeLimitMinutes', min: 5, max: 240 },
  { key: 'passPercent', min: 1, max: 100 },
] as const;
type MockField = (typeof MOCK_FIELDS)[number]['key'];

function MockExamEditor({ mockExam, editable, onEdit }: { mockExam: StudyPack['mockExam']; editable: boolean; onEdit: Edit }) {
  const { t } = useLocale();
  const e = t.studyPacks.editor;
  const id = useId();
  const [values, setValues] = useState<Record<MockField, string>>({
    questionCount: String(mockExam.questionCount),
    timeLimitMinutes: String(mockExam.timeLimitMinutes),
    passPercent: String(mockExam.passPercent),
  });
  useEffect(
    () => setValues({ questionCount: String(mockExam.questionCount), timeLimitMinutes: String(mockExam.timeLimitMinutes), passPercent: String(mockExam.passPercent) }),
    [mockExam.questionCount, mockExam.timeLimitMinutes, mockExam.passPercent],
  );
  const labels: Record<MockField, string> = { questionCount: e.mockExamCount, timeLimitMinutes: e.mockExamMinutes, passPercent: e.mockExamPass };
  const valid = (key: MockField) => {
    const field = MOCK_FIELDS.find((entry) => entry.key === key)!;
    const value = Number(values[key]);
    return /^\d{1,3}$/.test(values[key]) && value >= field.min && value <= field.max;
  };
  const changed = MOCK_FIELDS.filter(({ key }) => Number(values[key]) !== mockExam[key]).map(({ key }) => key);
  const allValid = MOCK_FIELDS.every(({ key }) => valid(key));
  const save = () => void onEdit({ target: 'mockExam', id: 'mockExam', ...Object.fromEntries(changed.map((key) => [key, Number(values[key])])) });
  return (
    <fieldset className="space-y-2 rounded-md border border-slate-200 p-3" data-testid="mock-exam-editor" aria-describedby={`${id}-hint`}>
      <legend className="px-1 text-sm font-semibold text-slate-800">{e.mockExamSettings}</legend>
      <div className="flex flex-wrap items-end gap-3">
        {MOCK_FIELDS.map(({ key, min, max }) => (
          <label key={key} className="text-sm font-medium text-slate-800">
            {labels[key]}
            <input
              type="number"
              inputMode="numeric"
              min={min}
              max={max}
              step={1}
              value={values[key]}
              disabled={!editable}
              aria-invalid={editable && !valid(key) ? true : undefined}
              onChange={(event) => setValues((current) => ({ ...current, [key]: event.target.value }))}
              className="mt-1 block w-28 rounded-md border border-slate-300 px-3 py-1.5 text-sm disabled:bg-slate-50"
            />
          </label>
        ))}
        {editable ? (
          <Button size="sm" variant="secondary" disabled={!allValid || !changed.length} onClick={save}>
            {e.save}
          </Button>
        ) : null}
      </div>
      <p id={`${id}-hint`} className="text-xs text-slate-500">
        {e.mockExamCountHint(mockExam.bankSize)} {e.mockExamSettingsHint}
      </p>
      <p className="text-xs text-slate-600" data-testid="mock-exam-summary">
        {t.studyPacks.exam.summary(Math.min(mockExam.questionCount || 100, mockExam.bankSize), mockExam.timeLimitMinutes, mockExam.passPercent)}
      </p>
    </fieldset>
  );
}

function ItemGroup({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <details className="rounded-md border border-slate-100 p-2">
      <summary className="cursor-pointer text-sm font-medium text-slate-800">{title}</summary>
      <div className="mt-2 space-y-2">{children}</div>
    </details>
  );
}

function ExcludeButton({ excluded, disabled, onExclude }: { excluded: boolean; disabled: boolean; onExclude: (excluded: boolean) => Promise<boolean> }) {
  const { t } = useLocale();
  return (
    <Button size="sm" variant="ghost" disabled={disabled} aria-pressed={excluded} onClick={() => void onExclude(!excluded)}>
      {excluded ? t.studyPacks.editor.include : t.studyPacks.editor.exclude}
    </Button>
  );
}

function EditableText(props: {
  label?: string;
  value: string;
  source?: string;
  max: number;
  multiline?: boolean;
  editable: boolean;
  edited?: boolean;
  excluded: boolean;
  onSave: (value: string) => Promise<boolean>;
  onExclude: (excluded: boolean) => Promise<boolean>;
}) {
  const { t } = useLocale();
  const e = t.studyPacks.editor;
  const sourceLabel = useSourceLabel();
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const save = async () => {
    if (draft !== null && (await props.onSave(draft))) setDraft(null);
  };
  return (
    <div className={`rounded-md p-2 text-sm ${props.excluded ? 'bg-amber-50/60 text-slate-500' : ''}`}>
      {props.label ? <p className="text-xs font-semibold tracking-wide text-slate-500 uppercase">{props.label}</p> : null}
      {draft === null ? (
        <div className="flex flex-wrap items-start justify-between gap-2">
          <p className={`min-w-0 flex-1 break-words ${props.excluded ? 'line-through' : 'text-slate-800'}`}>
            {props.value} <Marks edited={props.edited ?? false} excluded={props.excluded} />
            {props.source ? <span className="ml-1 text-xs text-slate-500">({t.studyPacks.source(sourceLabel(props.source))})</span> : null}
          </p>
          {props.editable ? (
            <span className="flex gap-1">
              <Button size="sm" variant="ghost" onClick={() => setDraft(props.value)}>
                {e.edit}
              </Button>
              <ExcludeButton excluded={props.excluded} disabled={false} onExclude={props.onExclude} />
            </span>
          ) : null}
        </div>
      ) : (
        <div className="space-y-2">
          <label htmlFor={id} className="sr-only">
            {props.label ?? e.edit}
          </label>
          {props.multiline ? (
            <textarea id={id} value={draft} maxLength={props.max} rows={3} onChange={(event) => setDraft(event.target.value)} className="w-full rounded-md border border-slate-300 px-3 py-2" />
          ) : (
            <input id={id} value={draft} maxLength={props.max} onChange={(event) => setDraft(event.target.value)} className="w-full rounded-md border border-slate-300 px-3 py-2" />
          )}
          <div className="flex gap-2">
            <Button size="sm" onClick={() => void save()} disabled={!draft.trim()}>
              {e.save}
            </Button>
            <Button size="sm" variant="secondary" onClick={() => setDraft(null)}>
              {e.cancel}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

function PairEditor(props: {
  kind?: string;
  labels: [string, string];
  values: [string, string];
  /** Null for a team item without a page (AP-STUDY-07B). */
  source: string | undefined;
  team?: boolean;
  weak?: boolean;
  editable: boolean;
  edited: boolean;
  excluded: boolean;
  onSave: (values: [string, string]) => Promise<boolean>;
  onExclude: (excluded: boolean) => Promise<boolean>;
}) {
  const { t } = useLocale();
  const e = t.studyPacks.editor;
  const sourceLabel = useSourceLabel();
  const id = useId();
  const [draft, setDraft] = useState<[string, string] | null>(null);
  const save = async () => {
    if (draft !== null && (await props.onSave([draft[0].trim(), draft[1].trim()]))) setDraft(null);
  };
  return (
    <div className={`rounded-md border border-slate-100 p-2 text-sm ${props.excluded ? 'bg-amber-50/60 text-slate-500' : ''}`}>
      {props.kind ? <p className="text-xs text-slate-500">{props.kind}</p> : null}
      {draft === null ? (
        <div className="flex flex-wrap items-start justify-between gap-2">
          <dl className={`min-w-0 flex-1 break-words ${props.excluded ? 'line-through' : ''}`}>
            <dt className="font-medium text-slate-900">{props.values[0]}</dt>
            <dd className="text-slate-700">{props.values[1]}</dd>
          </dl>
          <span className="flex flex-wrap items-center gap-1">
            <Marks edited={props.edited} excluded={props.excluded} team={props.team} weak={props.weak} />
            {props.source ? <span className="text-xs text-slate-500">{t.studyPacks.source(sourceLabel(props.source))}</span> : null}
            {props.editable ? (
              <>
                <Button size="sm" variant="ghost" onClick={() => setDraft([...props.values])}>
                  {e.edit}
                </Button>
                <ExcludeButton excluded={props.excluded} disabled={false} onExclude={props.onExclude} />
              </>
            ) : null}
          </span>
        </div>
      ) : (
        <div className="space-y-2">
          {props.labels.map((label, index) => (
            <div key={label}>
              <label htmlFor={`${id}-${index}`} className="block text-xs font-medium text-slate-700">
                {label}
              </label>
              <textarea
                id={`${id}-${index}`}
                rows={index === 0 ? 1 : 2}
                value={draft[index]}
                maxLength={index === 0 ? 120 : 600}
                onChange={(event) => setDraft(index === 0 ? [event.target.value, draft[1]] : [draft[0], event.target.value])}
                className="w-full rounded-md border border-slate-300 px-3 py-2"
              />
            </div>
          ))}
          <div className="flex gap-2">
            <Button size="sm" onClick={() => void save()} disabled={!draft[0].trim() || !draft[1].trim()}>
              {e.save}
            </Button>
            <Button size="sm" variant="secondary" onClick={() => setDraft(null)}>
              {e.cancel}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

function QuestionEditor({ question, editable, onEdit }: { question: StudyPackModule['questions'][number]; editable: boolean; onEdit: Edit }) {
  const { t } = useLocale();
  const e = t.studyPacks.editor;
  const sourceLabel = useSourceLabel();
  const id = useId();
  const [draft, setDraft] = useState<{ prompt: string; options: string[]; correct: number } | null>(null);
  const save = async () => {
    if (!draft) return;
    if (await onEdit({ target: 'question', id: question.id, prompt: draft.prompt.trim(), options: draft.options.map((option) => option.trim()), correct: draft.correct })) setDraft(null);
  };
  return (
    <div className={`rounded-md border border-slate-100 p-2 text-sm ${question.excluded ? 'bg-amber-50/60 text-slate-500' : ''}`}>
      {t.studyPacks.questionFrames[question.kind] ? <p className="text-xs text-slate-500">{t.studyPacks.questionFrames[question.kind]}</p> : null}
      {draft === null ? (
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className={`min-w-0 flex-1 break-words ${question.excluded ? 'line-through' : ''}`}>
            <p className="font-medium text-slate-900">{question.prompt}</p>
            <ol className="mt-1 space-y-0.5">
              {question.options.map((option, index) => (
                <li key={index} className={index === question.correct ? 'font-medium text-emerald-800' : 'text-slate-700'}>
                  {LETTERS[index]}. {option}
                  {index === question.correct ? ` (${e.correctMark})` : ''}
                </li>
              ))}
            </ol>
          </div>
          <span className="flex flex-wrap items-center gap-1">
            <Marks edited={question.edited} excluded={question.excluded} team={question.origin === 'team'} />
            {question.source ? <span className="text-xs text-slate-500">{t.studyPacks.source(sourceLabel(question.source.label))}</span> : null}
            {editable ? (
              <>
                <Button size="sm" variant="ghost" onClick={() => setDraft({ prompt: question.prompt, options: [...question.options], correct: question.correct })}>
                  {e.edit}
                </Button>
                <ExcludeButton excluded={question.excluded} disabled={false} onExclude={(excluded) => onEdit({ target: 'question', id: question.id, excluded })} />
              </>
            ) : null}
          </span>
        </div>
      ) : (
        <fieldset className="space-y-2">
          <legend className="sr-only">{e.edit}</legend>
          <label htmlFor={`${id}-prompt`} className="block text-xs font-medium text-slate-700">
            {e.prompt}
          </label>
          <textarea id={`${id}-prompt`} rows={2} maxLength={1000} value={draft.prompt} onChange={(event) => setDraft({ ...draft, prompt: event.target.value })} className="w-full rounded-md border border-slate-300 px-3 py-2" />
          {draft.options.map((option, index) => (
            <div key={index} className="flex items-center gap-2">
              <input type="radio" name={`${id}-correct`} checked={draft.correct === index} onChange={() => setDraft({ ...draft, correct: index })} aria-label={`${e.correct}: ${LETTERS[index]}`} />
              <label htmlFor={`${id}-option-${index}`} className="w-20 text-xs font-medium text-slate-700">
                {e.option(LETTERS[index]!)}
              </label>
              <input id={`${id}-option-${index}`} value={option} maxLength={600} onChange={(event) => setDraft({ ...draft, options: draft.options.map((value, other) => (other === index ? event.target.value : value)) })} className="min-w-0 flex-1 rounded-md border border-slate-300 px-2 py-1" />
            </div>
          ))}
          <div className="flex gap-2">
            <Button size="sm" onClick={() => void save()} disabled={!draft.prompt.trim() || draft.options.some((option) => !option.trim())}>
              {e.save}
            </Button>
            <Button size="sm" variant="secondary" onClick={() => setDraft(null)}>
              {e.cancel}
            </Button>
          </div>
        </fieldset>
      )}
    </div>
  );
}

/**
 * AP-STUDY-07A the document's extracted text, for staff only, closed by default: to check the study pack against the
 * source. A tutor or study-brief location (#segment-N) opens it at that page, slide or paragraph. Plain text only.
 */
function SourceText({ segments }: { segments: DocumentDetail['document']['segments'] }) {
  const { t } = useLocale();
  const r = t.studyPacks.sourceText;
  const details = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const hash = window.location.hash;
    if (!/^#segment-\d+$/.test(hash) || !details.current) return;
    details.current.open = true;
    const target = window.document.getElementById(hash.slice(1));
    if (target) {
      target.scrollIntoView({ block: 'center' });
      target.focus({ preventScroll: true });
    }
  }, []);
  return (
    <details ref={details} className="rounded-lg border border-slate-200 p-3" data-testid="study-pack-source">
      <summary className="cursor-pointer text-sm font-medium text-slate-800">{r.show}</summary>
      <p className="mt-2 text-xs text-slate-500">{r.intro}</p>
      {segments.length ? (
        <div tabIndex={0} aria-label={r.show} className="mt-3 max-h-[32rem] space-y-4 overflow-y-auto rounded-lg border border-slate-200 bg-slate-50 p-4">
          {segments.map((segment) => (
            <div key={segment.index} id={`segment-${segment.index}`} tabIndex={-1} className="scroll-mt-24 rounded focus:bg-gold-100/50">
              <p className="text-xs font-semibold tracking-wide text-slate-500 uppercase">{segmentLabel(t, segment.kind, segment.label)}</p>
              <p className="mt-1 text-sm break-words whitespace-pre-wrap text-slate-800">{segment.text}</p>
            </div>
          ))}
        </div>
      ) : (
        <p className="mt-2 text-sm text-slate-600">{r.empty}</p>
      )}
    </details>
  );
}
