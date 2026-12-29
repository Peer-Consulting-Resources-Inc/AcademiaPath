'use client';

import { useCallback, useEffect, useRef, type ReactNode } from 'react';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { TutorConversation, useTutorConversation } from '@/components/tutor/TutorView';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { cn } from '@/lib/cn';
import type { StudyPackStudentOutline } from '@/lib/api/types';
import { SectionsBar } from './chrome';
import { percentOf } from './courseModules';

export type OutlineModule = StudyPackStudentOutline['modules'][number];
export type OutlineSection = OutlineModule['sections'][number];

/** The module's sections in order, grouped by the chapter of the document they come from (when it has several). */
export function chaptersOf(sections: readonly OutlineSection[]): Array<{ chapter: string | null; sections: OutlineSection[] }> {
  const groups: Array<{ chapter: string | null; sections: OutlineSection[] }> = [];
  for (const section of sections) {
    const last = groups.at(-1);
    if (last && last.chapter === section.chapter) last.sections.push(section);
    else groups.push({ chapter: section.chapter, sections: [section] });
  }
  return groups;
}

/** A read tick, or an empty circle. The words for screen readers go with the section's name. */
export function ReadTick({ read, className }: { read: boolean; className?: string }) {
  return (
    <span aria-hidden="true" className={cn('flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-xs', read ? 'bg-emerald-600 text-white' : 'bg-white ring-1 ring-slate-300 ring-inset', className)}>
      {read ? '✓' : ''}
    </span>
  );
}

/** The module at a glance: its number and title, progress, the overview, and every section with its read tick. */
export function ModuleOutline({
  module,
  label,
  name,
  language,
  current,
  readIds,
  onOpen,
  footer,
}: {
  module: OutlineModule;
  label: string;
  name: string;
  language: 'en' | 'es';
  /** The open section, or null on the module's overview. */
  current: string | null;
  readIds: ReadonlySet<string>;
  onOpen: (sectionId: string | null) => void;
  footer?: ReactNode;
}) {
  const { t, locale } = useLocale();
  const r = t.studyPacks.reader;
  const total = module.sections.length;
  const read = module.sections.filter((section) => readIds.has(section.id)).length;
  const item = (here: boolean) => cn('flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm leading-snug', here ? 'bg-brand-50 font-semibold text-brand-800' : 'text-slate-700 hover:bg-slate-100');
  return (
    <div className="space-y-4" data-testid="reader-outline">
      <div>
        <p className="eyebrow text-slate-500">{label}</p>
        <p lang={language} className="mt-1 leading-snug font-semibold break-words text-brand-600">
          {name}
        </p>
        <p className="mt-2 mb-1.5 text-xs text-slate-600">{r.sectionsRead(read, total)}</p>
        <SectionsBar read={read} total={total} percent={percentOf(read, total)} />
      </div>
      <div className="space-y-3">
        <button type="button" onClick={() => onOpen(null)} aria-current={current === null ? 'location' : undefined} className={item(current === null)}>
          <span aria-hidden="true" className="flex h-5 w-5 shrink-0 items-center justify-center text-brand-700">
            ☰
          </span>
          {r.overview}
        </button>
        {chaptersOf(module.sections).map((group, index) => (
          <div key={index}>
            {group.chapter ? (
              <p lang={language} className="mb-1 px-2.5 text-xs font-semibold break-words text-slate-500">
                {group.chapter}
              </p>
            ) : null}
            <ol className="space-y-0.5" lang={language}>
              {group.sections.map((section) => {
                const done = readIds.has(section.id);
                const here = section.id === current;
                return (
                  <li key={section.id}>
                    <button type="button" onClick={() => onOpen(section.id)} aria-current={here ? 'location' : undefined} className={item(here)}>
                      <ReadTick read={done} />
                      <span className="min-w-0 break-words">{section.title ?? <span lang={locale}>{r.untitledSection}</span>}</span>
                      <span className="sr-only" lang={locale}>
                        ({done ? r.read : r.notRead})
                      </span>
                    </button>
                  </li>
                );
              })}
            </ol>
          </div>
        ))}
      </div>
      {footer}
    </div>
  );
}

/** Phones and tablets: the outline in a dialog (Escape closes it and focus returns to the Contents button). */
export function ContentsDialog({ onClose, children }: { onClose: () => void; children: ReactNode }) {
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
export function AssistantPanel({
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
