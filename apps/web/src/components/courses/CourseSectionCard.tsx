'use client';

import { useRef, useState, type ComponentProps, type DragEvent } from 'react';
import { SectionActivities } from '@/components/content/SectionActivities';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { Badge } from '@/components/ui/Badge';
import { Card } from '@/components/ui/Card';
import type { ModuleDocumentItem, Section } from '@/lib/api/types';
import { ModuleDocumentPanel, type ModuleUploadHandle } from './ModuleDocumentPanel';

const hasFiles = (event: DragEvent) => event.dataTransfer.types.includes('Files');

/**
 * One section (module) of the course team's course page: its PDF, its content and "Add content". Editors can drop the
 * module's PDF anywhere on the card (AP-REBUILD-01).
 */
export function CourseSectionCard({
  section,
  number,
  moduleDocument,
  ...content
}: { section: Section; number: number; moduleDocument: ModuleDocumentItem | null } & Pick<
  ComponentProps<typeof SectionActivities>,
  'courseId' | 'items' | 'folders' | 'abilities' | 'scormAvailable' | 'onChanged'
>) {
  const { t } = useLocale();
  const upload = useRef<ModuleUploadHandle>(null);
  // Entering a child fires "leave" on its parent, so the card counts how deep the pointer is.
  const depth = useRef(0);
  const [over, setOver] = useState(false);
  const editor = content.abilities.edit;
  const leave = () => {
    depth.current = 0;
    setOver(false);
  };
  return (
    <Card
      as="li"
      id={`section-${section.id}`}
      className={`relative scroll-mt-24 ${over ? 'ring-2 ring-brand-600' : ''}`}
      data-drop-target={over ? 'true' : undefined}
      onDragEnter={(event) => {
        if (!editor || !hasFiles(event)) return;
        event.preventDefault();
        depth.current += 1;
        setOver(true);
      }}
      onDragOver={(event) => {
        if (!editor || !hasFiles(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
      }}
      onDragLeave={(event) => {
        if (!editor || !hasFiles(event)) return;
        depth.current -= 1;
        if (depth.current <= 0) leave();
      }}
      onDrop={(event) => {
        if (!editor || !hasFiles(event)) return;
        event.preventDefault();
        leave();
        upload.current?.drop(event.dataTransfer.files);
      }}
    >
      {over ? (
        <p aria-hidden="true" className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-xl bg-brand-50/95 p-6 text-center text-base font-semibold text-brand-700">
          {t.publishing.module.dropOverlay(section.title)}
        </p>
      ) : null}
      <div className="flex items-start justify-between gap-3">
        <h3 className="font-semibold text-slate-900">
          <span className="mr-2 text-slate-500">{number}.</span>
          {section.title}
        </h3>
        {section.isVisible ? null : <Badge tone="warning">{t.courses.hiddenFromStudents}</Badge>}
      </div>
      {section.summary ? <p className="mt-2 text-sm whitespace-pre-line text-slate-600">{section.summary}</p> : null}
      <ModuleDocumentPanel ref={upload} courseId={content.courseId} sectionId={section.id} sectionTitle={section.title} item={moduleDocument} canEdit={editor} onChanged={content.onChanged} />
      <SectionActivities {...content} sectionId={section.id} sectionTitle={section.title} hasModuleDocument={moduleDocument !== null} onModuleDocument={() => upload.current?.choose()} />
    </Card>
  );
}
