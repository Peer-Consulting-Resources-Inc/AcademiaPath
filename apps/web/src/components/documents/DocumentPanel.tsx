'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { useSession } from '@/components/session/SessionProvider';
import { useStudyHref } from '@/components/study/chrome';
import { StudyPackOverview } from '@/components/study/CourseStudyPacks';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { buttonClasses } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { isApiError } from '@/lib/api/client';
import { api } from '@/lib/api/endpoints';
import type { Activity, DocumentDetail, StudyPackCourseSummaryItem } from '@/lib/api/types';
import type { Messages } from '@/lib/i18n/messages';
import { DocumentDownloadLink } from './DocumentDownloadLink';
import { formatBytes, segmentCount } from './documentDisplay';
import { StudyPackPanel } from './StudyPackPanel';

type PanelState = { status: 'loading' } | { status: 'error' } | { status: 'ready'; detail: DocumentDetail };

/**
 * Extraction note in the interface language. The API's note is English, so in Spanish it is chosen
 * from the extraction status and format instead (the document's own text is never translated).
 */
function extractionNote(t: Messages, locale: 'en' | 'es', document: DocumentDetail['document']): string | null {
  const { detail, status } = document.extraction;
  if (locale === 'en' || detail === null) return detail;
  if (status === 'no_text') return t.documents.panel.noTextDetail[document.format];
  if (/pages contain selectable text/.test(detail)) return t.documents.panel.partialPdf;
  if (document.format === 'pptx') return t.documents.panel.slidesOnly;
  return detail;
}

/**
 * Document view (AP-STUDY-07A): the document's file (open or download) for everyone, never its raw extracted text or
 * the old summary. Staff manage the study pack below it, and can check the pack against the extracted text inside that
 * panel. Students see, for the section's main study document, its approved study pack (modules, states,
 * Start/Continue) or "Study pack coming soon"; other documents are materials: the file only.
 */
export function DocumentPanel({ courseId, activity, onChanged }: { courseId: string; activity: Activity; onChanged: () => void }) {
  const { handleUnauthorized } = useSession();
  const { t, locale } = useLocale();
  const p = t.documents.panel;
  const [state, setState] = useState<PanelState>({ status: 'loading' });
  const router = useRouter();

  const load = useCallback(async () => {
    try {
      setState({ status: 'ready', detail: await api.getDocument(courseId, activity.id) });
    } catch (error) {
      if (isApiError(error, 401)) handleUnauthorized();
      setState({ status: 'error' });
    }
  }, [courseId, activity.id, handleUnauthorized]);

  useEffect(() => {
    void load();
  }, [load]);

  // A tutor or study-brief location (#segment-N): students of a main document with an approved study pack read it in
  // the reader, at that page's section (staff find the page in the study pack panel's source text).
  useEffect(() => {
    if (state.status !== 'ready') return;
    const segment = /^#segment-(\d+)$/.exec(window.location.hash)?.[1];
    if (segment && state.detail.studyPack && activity.review === null) router.replace(`/courses/${courseId}/activities/${activity.id}/study?segment=${segment}`);
  }, [state, activity.review, activity.id, courseId, router]);

  if (state.status === 'loading') {
    return (
      <Card>
        <p role="status" className="text-sm text-slate-600">
          {p.loading}
        </p>
      </Card>
    );
  }
  if (state.status === 'error') {
    return (
      <Alert tone="error">
        {p.loadError}{' '}
        <button type="button" className="font-medium underline" onClick={() => void load()}>
          {t.common.retry}
        </button>
      </Alert>
    );
  }

  const { document, mainStudyDocument, studyPack } = state.detail;
  const staff = activity.review !== null;
  const note = staff ? extractionNote(t, locale, document) : null;
  return (
    <div className="space-y-6">
      <Card as="section" aria-labelledby="document-file-heading" className="space-y-3" data-testid="document-file">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 id="document-file-heading" className="text-lg font-semibold text-brand-600">
              {p.heading}
            </h2>
            <p className="mt-1 text-sm break-all text-slate-600">
              {document.fileName} · {t.documents.formats[document.format]} · {formatBytes(document.byteSize, locale)}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {mainStudyDocument ? <Badge tone="brand">{t.studyPacks.main.badge}</Badge> : null}
            <DocumentDownloadLink courseId={courseId} activityId={activity.id} className={buttonClasses({ variant: 'secondary', size: 'sm' })}>
              {p.download}
              <span className="sr-only"> ({document.fileName})</span>
            </DocumentDownloadLink>
          </div>
        </div>
        {staff ? (
          <div className="flex flex-wrap items-center gap-2">
            {/* Long badges wrap so the card never overflows a phone screen. */}
            {document.extraction.status === 'extracted' ? (
              <Badge tone="success" wrap>
                {p.textExtracted(segmentCount(t, document.format, document.extraction.segmentCount))}
              </Badge>
            ) : (
              <Badge tone="warning" wrap>
                {p.noSelectableText}
              </Badge>
            )}
            {document.extraction.truncated ? (
              <Badge tone="warning" wrap>
                {p.truncated}
              </Badge>
            ) : null}
            {document.malwareScan.status === 'not_scanned' ? <Badge wrap>{p.notScanned}</Badge> : null}
          </div>
        ) : null}
        {note ? <p className="text-sm text-slate-600">{note}</p> : null}
      </Card>

      {/* AP-STUDY-01/07A: staff manage the study pack here, and check it against the source text inside the panel. */}
      {staff ? (
        <StudyPackPanel
          courseId={courseId}
          activityId={activity.id}
          segments={document.segments}
          version={activity.review?.status ?? ''}
          onMainChanged={() => {
            void load();
            onChanged();
          }}
        />
      ) : null}
      {!staff && mainStudyDocument && studyPack ? <DocumentStudyPack courseId={courseId} activityId={activity.id} /> : null}
      {!staff && mainStudyDocument && !studyPack ? (
        <Card as="section" aria-labelledby="study-pack-soon-heading" className="space-y-2" data-testid="study-pack-coming-soon">
          <h2 id="study-pack-soon-heading" className="text-lg font-semibold text-brand-600">
            {p.comingSoon}
          </h2>
          <p className="text-sm text-slate-700">{p.comingSoonText}</p>
        </Card>
      ) : null}
    </div>
  );
}

/** AP-STUDY-07A: a student's view of this document's approved study pack: modules, their states and Start/Continue. */
function DocumentStudyPack({ courseId, activityId }: { courseId: string; activityId: string }) {
  const { t } = useLocale();
  const { handleUnauthorized } = useSession();
  const studyHref = useStudyHref();
  const [item, setItem] = useState<StudyPackCourseSummaryItem | null | 'error' | undefined>(undefined);
  useEffect(() => {
    let active = true;
    api.myCourseStudyPacks(courseId, activityId).then(
      (summary) => active && setItem(summary.items[0] ?? null),
      (failure: unknown) => {
        if (isApiError(failure, 401)) handleUnauthorized();
        if (active) setItem('error');
      },
    );
    return () => {
      active = false;
    };
  }, [courseId, activityId, handleUnauthorized]);
  if (item === undefined) return null;
  if (item === 'error' || item === null) {
    return (
      <Card as="section" aria-labelledby="study-pack-entry-heading" className="space-y-3" data-testid="study-pack-entry">
        <h2 id="study-pack-entry-heading" className="text-lg font-semibold text-brand-600">
          {t.studyPacks.heading}
        </h2>
        <Link href={studyHref(courseId, activityId)} className={buttonClasses()}>
          {t.studyPacks.reader.openReader}
        </Link>
      </Card>
    );
  }
  return (
    <div data-testid="study-pack-entry">
      <StudyPackOverview courseId={courseId} item={item} />
    </div>
  );
}
