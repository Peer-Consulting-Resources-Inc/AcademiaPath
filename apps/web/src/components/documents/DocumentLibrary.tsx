'use client';

import Link from 'next/link';
import { useState } from 'react';
import { lessonHref, ReviewStatusBadge, type ContentAbilities } from '@/components/content/contentDisplay';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import type { Activity, Section } from '@/lib/api/types';
import { DocumentUploadForm } from './DocumentUploadForm';

/** Documents listed before "Show all". */
const SHOWN = 4;

/**
 * Course document library: every `file` activity the API returns for the course team, in a compact panel, plus an
 * upload form that content editors open when they need it (AP-UX-01).
 */
export function DocumentLibrary({
  courseId,
  sections,
  activities,
  abilities,
  onUploaded,
}: {
  courseId: string;
  sections: Section[];
  activities: Record<string, Activity[]>;
  abilities: ContentAbilities;
  onUploaded: () => Promise<void>;
}) {
  const { t } = useLocale();
  const l = t.documents.library;
  const [uploading, setUploading] = useState(false);
  const [all, setAll] = useState(false);
  const documents = sections.flatMap((section) =>
    (activities[section.id] ?? []).filter((activity) => activity.type === 'file').map((activity) => ({ activity, section })),
  );

  const canUpload = abilities.edit && sections.length > 0;
  const shown = all ? documents : documents.slice(0, SHOWN);

  return (
    <Card as="section" aria-labelledby="documents-heading" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="documents-heading" className="text-lg font-semibold text-brand-600">
          {l.heading}
        </h2>
        {canUpload ? (
          <Button size="sm" variant="secondary" aria-expanded={uploading} aria-controls={uploading ? 'document-upload' : undefined} onClick={() => setUploading(!uploading)} data-upload-toggle>
            {uploading ? l.closeUpload : l.uploadHeading}
          </Button>
        ) : null}
      </div>
      {documents.length ? (
        <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200" aria-label={l.listLabel}>
          {shown.map(({ activity, section }) => {
            const content = 'documentId' in activity.content ? activity.content : null;
            return (
              <li key={activity.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2">
                <div className="min-w-0">
                  <Link href={lessonHref(courseId, activity.id)} className="font-medium break-words text-brand-700 hover:underline">
                    {activity.title}
                  </Link>
                  <p className="text-xs break-all text-slate-500">
                    {content ? `${t.documents.formats[content.format]} · ${content.fileName} · ` : ''}
                    {section.title}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {/* AP-STUDY-07A: the section's main study document is the one with a study pack. */}
                  {activity.mainStudyDocument ? (
                    <span data-main-study-document>
                      <Badge tone="brand">{l.mainBadge}</Badge>
                    </span>
                  ) : null}
                  {activity.review && activity.liveVersion && activity.review.status !== 'approved' ? <Badge tone="success">{t.content.section.livePublished}</Badge> : null}
                  {activity.review ? <ReviewStatusBadge status={activity.review.status} /> : null}
                </div>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-sm text-slate-500">{l.empty}</p>
      )}
      {documents.length > SHOWN ? (
        <Button size="sm" variant="ghost" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? l.showFewer : l.showAll(documents.length)}
        </Button>
      ) : null}
      {canUpload && uploading ? (
        <div id="document-upload" className="border-t border-slate-200 pt-4">
          <DocumentUploadForm
            courseId={courseId}
            sections={sections}
            sectionsWithMain={new Set(documents.filter(({ activity }) => activity.mainStudyDocument).map(({ section }) => section.id))}
            onUploaded={onUploaded}
          />
        </div>
      ) : null}
    </Card>
  );
}
