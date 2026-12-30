'use client';

import Link from 'next/link';
import { useImperativeHandle, useRef, useState, type Ref } from 'react';
import { lessonHref } from '@/components/content/contentDisplay';
import { useContentReview } from '@/components/content/useContentReview';
import { ACCEPTED_DOCUMENTS, DOCUMENT_ACCEPT } from '@/components/documents/documentDisplay';
import { ReadingProgress, ReadingQuality, WorkBar } from '@/components/documents/DocumentReading';
import { useDocumentReading } from '@/components/documents/useDocumentReading';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { useLocalizedState } from '@/components/i18n/useLocalizedState';
import { useCsrfAction } from '@/components/session/useCsrfAction';
import { Alert } from '@/components/ui/Alert';
import { Badge, type BadgeTone } from '@/components/ui/Badge';
import { Button, buttonClasses } from '@/components/ui/Button';
import { api } from '@/lib/api/endpoints';
import type { ModuleDocument, ModuleDocumentItem } from '@/lib/api/types';

/** What the section card asks of the panel: open the file chooser, or take the files dropped on the card. */
export type ModuleUploadHandle = { choose: () => void; drop: (files: FileList) => void };

type Step = { kind: 'idle' } | { kind: 'confirm'; file: File } | { kind: 'sending'; name: string; percent: number };

/** Moves the keyboard to the question the page just asked (a stable function: it runs once, when the button appears). */
const focusOnMount = (node: HTMLButtonElement | null) => node?.focus();

const TONES: Record<ModuleDocument['state'], BadgeTone> = { published: 'success', draft: 'warning', in_review: 'gold', failed: 'danger', none: 'neutral' };

/**
 * AP-REBUILD-01: a module's one PDF, on the module's card. Editors choose or drop the file here; the page shows the upload,
 * then waits while the API reads it and builds the study content, then says whether students see it. A new file replaces
 * the module's PDF after a confirmation; the API keeps the current one when nothing can be built from the new file.
 * AP-REBUILD-01B: a long or scanned PDF is read a few pages per request while this page is open, and staff see how well
 * the file could be read.
 */
export function ModuleDocumentPanel({
  courseId,
  sectionId,
  sectionTitle,
  item,
  canEdit,
  onChanged,
  ref,
}: {
  courseId: string;
  sectionId: string;
  sectionTitle: string;
  item: ModuleDocumentItem | null;
  canEdit: boolean;
  /** Reads the section again, after which `item` describes the new state. */
  onChanged: () => Promise<void>;
  ref?: Ref<ModuleUploadHandle>;
}) {
  const { t } = useLocale();
  const m = t.publishing.module;
  const reviewOn = useContentReview();
  const input = useRef<HTMLInputElement>(null);
  const [step, setStep] = useState<Step>({ kind: 'idle' });
  const [refusal, setRefusal] = useLocalizedState<string | null>(null);
  /** The activity the last upload on this page created. */
  const [uploaded, setUploaded] = useState<string | null>(null);
  const [published, setPublished] = useState(false);
  const { run, pending, result, clearResult } = useCsrfAction();
  const busy = pending || step.kind === 'sending';
  const main = item?.main ?? null;
  // One reading at a time: the upload that takes the module over, else the module's own document.
  const incoming = item?.incomingUpload ?? null;
  const beingRead = incoming ?? (main?.reading?.status === 'reading' ? main : null);
  const progress = useDocumentReading(courseId, beingRead?.activityId ?? null, beingRead?.reading ?? null, canEdit, onChanged);

  const send = async (file: File) => {
    setRefusal(null);
    setUploaded(null);
    setPublished(false);
    clearResult();
    setStep({ kind: 'sending', name: file.name, percent: 0 });
    const detail = await run((csrf) =>
      api.uploadDocument(courseId, sectionId, file, { mainStudyDocument: true, onProgress: (percent) => setStep({ kind: 'sending', name: file.name, percent }) }, csrf),
    );
    if (detail) await onChanged();
    setStep({ kind: 'idle' });
    if (detail) setUploaded(detail.activityId);
  };
  const take = (files: FileList | null) => {
    if (!canEdit || busy || !files?.length) return;
    clearResult();
    const file = files[0]!;
    if (files.length > 1) return setRefusal((cat) => cat.publishing.module.onlyOne);
    // Convenience only: the API verifies the file's real content and enforces the size limit.
    if (!ACCEPTED_DOCUMENTS.test(file.name)) return setRefusal((cat) => cat.publishing.module.onlyAccepted);
    setRefusal(null);
    if (main) setStep({ kind: 'confirm', file });
    else void send(file);
  };
  useImperativeHandle(ref, () => ({ choose: () => input.current?.click(), drop: take }));

  const publish = async () => {
    if (!main) return;
    setUploaded(null);
    if (await run((csrf) => api.publishActivity(courseId, main.activityId, csrf))) {
      setPublished(true);
      await onChanged();
    }
  };
  const show = async () => {
    if (main && (await run((csrf) => api.organizeActivity(courseId, main.activityId, { isVisible: true }, csrf)))) await onChanged();
  };
  const build = async () => {
    if (main && (await run((csrf) => api.buildStudyPack(courseId, main.activityId, undefined, csrf)))) await onChanged();
  };

  if (!main && !canEdit) return null;
  const reason = (code: string) => t.studyPacks.failureReasons[code as keyof typeof t.studyPacks.failureReasons] ?? t.studyPacks.failureReasons.error;
  const headingId = `module-document-${sectionId}`;
  // The outcome of this page's own upload or publication, read from the state the API reported afterwards.
  const mine = main !== null && uploaded === main.activityId;
  const refused = item?.refusedUpload ?? null;
  const live = main?.state === 'published' && !main.pendingChanges;
  const outcome = !main || !(mine || published) ? null : live && !main.hiddenBecause ? 'done' : mine && main.state === 'draft' ? (reviewOn ? 'doneDraft' : 'builtNotPublished') : null;
  const refusedNow = refused !== null && uploaded === refused.activityId;
  const quality = beingRead ? null : ((refused ?? main)?.reading?.quality ?? null);

  return (
    <section
      aria-labelledby={headingId}
      className={main ? 'mt-3 space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-4' : 'mt-3 space-y-3 rounded-lg border-2 border-dashed border-slate-300 bg-slate-50 p-4'}
      data-module-document={main?.state ?? 'empty'}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 id={headingId} className="text-sm font-semibold text-slate-900">
          {m.heading}
          <span className="sr-only">: {sectionTitle}</span>
        </h4>
        {main ? <StateBadge main={main} reviewOn={reviewOn === true} beingRead={beingRead === main} /> : null}
      </div>

      {main ? (
        <div className="space-y-1">
          <p className="text-sm font-medium break-words text-slate-900">
            {main.title} <span className="font-normal break-all text-slate-500">({main.fileName})</span>
          </p>
          {main.counts ? (
            <p className="text-sm text-slate-700" data-module-counts>
              {m.counts(main.counts.sections, main.counts.terms, main.counts.flashcards, main.counts.questions)}
            </p>
          ) : null}
          <p className="text-xs text-slate-500">{m.label}</p>
          <ModuleNote main={main} reviewOn={reviewOn === true} beingRead={beingRead === main} reason={reason} />
        </div>
      ) : step.kind === 'idle' ? (
        <div className="space-y-1">
          <p className="text-sm font-medium text-slate-800">{m.dropHere}</p>
          <p className="text-xs text-slate-600">{m.dropHint}</p>
        </div>
      ) : null}

      {beingRead?.reading && step.kind !== 'sending' ? (
        <div className="space-y-2">
          {incoming ? <p className="text-sm break-words text-slate-700">{t.publishing.reading.incoming(incoming.fileName)}</p> : null}
          <ReadingProgress reading={progress.reading ?? beingRead.reading} error={progress.error} drive={canEdit} onResume={progress.resume} />
        </div>
      ) : null}
      {step.kind === 'sending' ? (
        <div className="space-y-2" data-module-upload={step.percent < 100 ? 'uploading' : 'building'}>
          <WorkBar label={m.uploadProgress} percent={step.percent < 100 ? step.percent : null} />
          {/* The percentage is not announced at every step: the progress bar carries it. */}
          <p className="text-sm break-words text-slate-700" role={step.percent < 100 ? undefined : 'status'}>
            {step.percent < 100 ? m.uploading(step.name, step.percent) : m.building}
          </p>
        </div>
      ) : null}
      {step.kind === 'confirm' && main ? (
        <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3" role="group" aria-label={m.replace} data-module-confirm>
          <p className="text-sm break-words text-amber-900">{m.confirmReplace(main.fileName, step.file.name)}</p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" ref={focusOnMount} onClick={() => void send(step.file)}>
              {m.confirmButton}
            </Button>
            <Button size="sm" variant="secondary" onClick={() => setStep({ kind: 'idle' })}>
              {t.common.cancel}
            </Button>
          </div>
        </div>
      ) : null}

      {outcome ? <Alert tone={outcome === 'builtNotPublished' ? 'info' : 'success'}>{m[outcome]}</Alert> : null}
      {refused && refusedNow ? <Alert tone="error">{m.refused(refused.fileName, reason(refused.failure.code))}</Alert> : null}
      {refused && !refusedNow && canEdit ? <p className="text-xs break-words text-slate-600">{m.refused(refused.fileName, reason(refused.failure.code))}</p> : null}
      {quality && step.kind !== 'sending' ? <ReadingQuality quality={quality} /> : null}
      {refusal ? <Alert tone="error">{refusal}</Alert> : null}
      {result?.tone === 'error' ? <Alert tone="error">{result.message}</Alert> : null}

      <div className="flex flex-wrap gap-2 empty:hidden">
        {main?.visibleToStudents ? (
          <Link href={`/courses/${courseId}/activities/${main.activityId}/study?view=student`} className={buttonClasses({ size: 'sm' })} data-view-as-student>
            {m.viewAsStudent}
            <span className="sr-only">: {sectionTitle}</span>
          </Link>
        ) : null}
        {canEdit && main && reviewOn === false && ((main.state === 'published' && main.pendingChanges) || main.state === 'draft' || main.state === 'in_review') ? (
          <Button size="sm" disabled={busy} onClick={() => void publish()} data-module-publish>
            {main.state === 'published' ? m.publishChanges : m.publish}
            <span className="sr-only">: {sectionTitle}</span>
          </Button>
        ) : null}
        {canEdit && main?.hiddenBecause === 'document_hidden' ? (
          <Button size="sm" disabled={busy} onClick={() => void show()}>
            {m.show}
            <span className="sr-only">: {sectionTitle}</span>
          </Button>
        ) : null}
        {canEdit && !beingRead && (main?.state === 'none' || main?.failure?.code === 'reading_failed') ? (
          <Button size="sm" disabled={busy} onClick={() => void build()}>
            {main.state === 'none' ? m.build : m.tryAgain}
            <span className="sr-only">: {sectionTitle}</span>
          </Button>
        ) : null}
        {main ? (
          <Link href={lessonHref(courseId, main.activityId)} className={buttonClasses({ size: 'sm', variant: 'secondary' })}>
            {m.openDocument}
            <span className="sr-only">: {sectionTitle}</span>
          </Link>
        ) : null}
        {canEdit ? (
          <Button size="sm" variant={main ? 'secondary' : 'primary'} disabled={busy} onClick={() => input.current?.click()} data-module-choose>
            {main ? m.replace : m.choose}
            <span className="sr-only">: {sectionTitle}</span>
          </Button>
        ) : null}
      </div>
      {canEdit ? (
        // Opened by the buttons (here and in "Add content"), so it is not a second stop for the keyboard.
        <input
          ref={input}
          type="file"
          accept={DOCUMENT_ACCEPT}
          tabIndex={-1}
          aria-hidden="true"
          className="hidden"
          data-module-file={sectionTitle}
          onChange={(event) => {
            take(event.target.files);
            event.target.value = '';
          }}
        />
      ) : null}
    </section>
  );
}

function StateBadge({ main, reviewOn, beingRead }: { main: ModuleDocument; reviewOn: boolean; beingRead: boolean }) {
  const { t } = useLocale();
  const s = t.publishing.module.states;
  if (beingRead && main.state !== 'published') return <Badge tone="brand">{t.publishing.module.reading}</Badge>;
  if (main.hiddenBecause) return <Badge tone="warning">{s.hidden}</Badge>;
  return <Badge tone={TONES[main.state]}>{main.state === 'in_review' && !reviewOn ? s.in_review_off : s[main.state]}</Badge>;
}

/** Why students do not see the module (or its newest version) yet. */
function ModuleNote({ main, reviewOn, beingRead, reason }: { main: ModuleDocument; reviewOn: boolean; beingRead: boolean; reason: (code: string) => string }) {
  const { t } = useLocale();
  const m = t.publishing.module;
  // The progress of the reading says it all while nothing is published.
  if (beingRead && main.state !== 'published') return null;
  const notes = [
    main.state === 'draft' ? (reviewOn ? m.draftReview : m.draft) : null,
    main.state === 'in_review' ? (reviewOn ? m.inReview : m.draft) : null,
    main.state === 'none' ? m.none : null,
    main.state === 'failed' ? m.failed(reason(main.failure?.code ?? 'error')) : null,
    main.hiddenBecause === 'section_hidden' ? m.sectionHidden : null,
    main.hiddenBecause === 'document_hidden' ? m.documentHidden : null,
    main.state === 'published' && main.pendingChanges ? m.pendingChanges : null,
  ].filter((note) => note !== null);
  return notes.map((note) => (
    <p key={note} className="text-sm text-slate-700">
      {note}
    </p>
  ));
}
