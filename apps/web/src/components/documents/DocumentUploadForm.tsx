'use client';

import Link from 'next/link';
import { useRef, useState, type FormEvent } from 'react';
import { lessonHref } from '@/components/content/contentDisplay';
import { useContentReview } from '@/components/content/useContentReview';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { useLocalizedState } from '@/components/i18n/useLocalizedState';
import { useCsrfAction } from '@/components/session/useCsrfAction';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { FileInput } from '@/components/ui/FileInput';
import { SelectField, TextField } from '@/components/ui/Field';
import { api } from '@/lib/api/endpoints';
import type { DocumentDetail, Section } from '@/lib/api/types';
import { ACCEPTED_DOCUMENTS, DOCUMENT_ACCEPT, segmentCount } from './documentDisplay';

/**
 * Uploads one document. In the course's document library the section is chosen here, and the document can become the
 * section's main study document; from a section's "Add content" (`material`) it is always a material of that section.
 */
export function DocumentUploadForm({
  courseId,
  sections,
  sectionsWithMain,
  onUploaded,
  material,
}: {
  courseId: string;
  sections: Pick<Section, 'id' | 'title' | 'isVisible'>[];
  sectionsWithMain: Set<string>;
  onUploaded: () => Promise<void>;
  material?: { sectionId: string; onCancel: () => void };
}) {
  const prefix = material ? `material-${material.sectionId}` : 'document';
  const [chosenSection, setSectionId] = useState(sections[0]?.id ?? '');
  const sectionId = material?.sectionId ?? chosenSection;
  // AP-STUDY-07A: ticked by default when the chosen section has no main study document yet (chosen again per section).
  const [main, setMain] = useState<{ sectionId: string; value: boolean } | null>(null);
  const sectionHasMain = sectionsWithMain.has(sectionId);
  const mainChecked = !material && (main?.sectionId === sectionId ? main.value : !sectionHasMain);
  const [showNow, setShowNow] = useState(true);
  const [title, setTitle] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useLocalizedState<string | undefined>(undefined);
  const [uploaded, setUploaded] = useState<{ detail: DocumentDetail; title: string } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const { run, pending, result, clearResult } = useCsrfAction();
  const { t } = useLocale();
  const l = t.documents.library;
  const p = t.publishing;
  const reviewOn = useContentReview();

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setUploaded(null);
    clearResult();
    if (!file) return setFileError((m) => m.documents.library.chooseFile);
    // Convenience only: the API verifies the file's real content and enforces the size limit.
    if (!ACCEPTED_DOCUMENTS.test(file.name)) return setFileError((m) => m.documents.library.onlyAccepted);
    setFileError(undefined);
    const chosenTitle = title.trim() || file.name.replace(ACCEPTED_DOCUMENTS, '');
    const detail = await run((csrf) => api.uploadDocument(courseId, sectionId, file, { title, mainStudyDocument: mainChecked, ...(reviewOn === false ? { publish: showNow } : {}) }, csrf));
    if (detail) {
      setUploaded({ detail, title: chosenTitle });
      setMain(null);
      setTitle('');
      setFile(null);
      if (fileInput.current) fileInput.current.value = '';
      await onUploaded();
    }
  };

  const heading = material ? p.upload.materialHeading : l.uploadHeading;
  return (
    <form noValidate onSubmit={submit} aria-labelledby={`${prefix}-upload-heading`} className="space-y-4" data-document-upload={material ? 'material' : 'library'}>
      <div>
        <h3 id={`${prefix}-upload-heading`} className="font-semibold text-slate-900">
          {heading}
        </h3>
        <p className="mt-1 text-sm text-slate-600">{material ? p.add.hints.material : reviewOn ? l.staffIntroReview : l.staffIntro}</p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        {material ? null : (
          <SelectField
            id="document-section"
            label={l.section}
            value={sectionId}
            onChange={(event) => setSectionId(event.target.value)}
            options={sections.map((section) => ({ value: section.id, label: section.isVisible ? section.title : l.hiddenSection(section.title) }))}
          />
        )}
        <TextField id={`${prefix}-title`} label={l.title} value={title} maxLength={200} onChange={(event) => setTitle(event.target.value)} hint={l.titleHint} />
      </div>
      <div>
        <label htmlFor={`${prefix}-file`} className="block text-sm font-medium text-slate-800">
          {l.file}
        </label>
        <FileInput
          ref={fileInput}
          id={`${prefix}-file`}
          accept={DOCUMENT_ACCEPT}
          aria-invalid={fileError ? true : undefined}
          aria-describedby={fileError ? `${prefix}-file-hint ${prefix}-file-error` : `${prefix}-file-hint`}
          selectedName={file?.name ?? null}
          onChange={(event) => setFile(event.target.files?.[0] ?? null)}
        />
        <p id={`${prefix}-file-hint`} className="mt-1 text-xs text-slate-500">
          {l.fileHint}
        </p>
        {fileError ? (
          <p id={`${prefix}-file-error`} className="mt-1 text-sm text-red-700">
            {fileError}
          </p>
        ) : null}
      </div>
      {material ? null : (
        <div>
          <label className="flex items-start gap-2 text-sm font-medium text-slate-800">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={mainChecked}
              onChange={(event) => setMain({ sectionId, value: event.target.checked })}
              aria-describedby="document-main-hint"
              data-testid="document-main-study"
            />
            {l.mainStudyDocument}
          </label>
          <p id="document-main-hint" className="mt-1 text-xs text-slate-500">
            {l.mainHint} {sectionHasMain && mainChecked ? l.replacesMain : null}
          </p>
        </div>
      )}
      {reviewOn === false ? (
        <div>
          <label className="flex items-start gap-2 text-sm font-medium text-slate-800">
            <input type="checkbox" className="mt-0.5" checked={showNow} onChange={(event) => setShowNow(event.target.checked)} aria-describedby={`${prefix}-show-hint`} data-testid="document-show-now" />
            {p.upload.showNow}
          </label>
          <p id={`${prefix}-show-hint`} className="mt-1 text-xs text-slate-500">
            {p.upload.showNowHint}
          </p>
        </div>
      ) : null}
      <p className="text-xs text-slate-500">{l.notice}</p>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={pending || reviewOn === null}>
          {pending ? l.uploading : material ? p.upload.submit : l.upload}
        </Button>
        {material ? (
          <Button variant="secondary" onClick={material.onCancel} disabled={pending}>
            {uploaded ? p.add.close : t.common.cancel}
          </Button>
        ) : null}
        {pending ? (
          <p role="status" className="text-sm text-slate-600">
            {l.progress}
          </p>
        ) : null}
      </div>
      {result?.tone === 'error' ? <Alert tone="error">{result.message}</Alert> : null}
      {uploaded ? <UploadResult courseId={courseId} {...uploaded} /> : null}
    </form>
  );
}

function UploadResult({ courseId, detail, title }: { courseId: string; detail: DocumentDetail; title: string }) {
  const { t } = useLocale();
  const l = t.documents.library;
  const { extraction, format } = detail.document;
  const extracted = extraction.status === 'extracted';
  // The API sends the published version's data back only when the upload was published (AP-REBUILD-01).
  const published = detail.liveSummary !== null;
  const segments = segmentCount(t, format, extraction.segmentCount);
  return (
    <Alert tone={extracted ? 'success' : 'info'}>
      <p>
        {published ? t.publishing.upload.published(title) : l.uploadedDraft(title)}{' '}
        {detail.reading?.status === 'reading' ? l.reading : !extracted ? l.noText : detail.mainStudyDocument && published ? l.extractedPublished(segments) : l.extracted(segments, detail.mainStudyDocument)}
      </p>
      <Link href={lessonHref(courseId, detail.activityId)} className="mt-1 inline-block font-medium underline">
        {l.openDocument}
      </Link>
    </Alert>
  );
}
