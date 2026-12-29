'use client';

import Link from 'next/link';
import { useMemo } from 'react';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { useSession } from '@/components/session/SessionProvider';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Button, buttonClasses } from '@/components/ui/Button';
import { api } from '@/lib/api/endpoints';
import { useStudyHref } from './chrome';
import type { CourseModule } from './courseModules';
import { CourseContentLink, type ModuleDetail } from './ModulePage';
import { QuickCheck } from './QuickCheck';
import type { OutlineModule, OutlineSection } from './ReaderPanels';
import { BlockView, linkTerms, renderPieces, RevealCard, sourceLabel, type ReaderTerm } from './shared';
import { VisualBlock, visualTexts } from './Visuals';

type SectionDetail = ModuleDetail['sections'][number];
const MAX_POINTS = 4;

/** The lesson's texts key terms may appear in, by the keys `BlockView` renders them with. */
function lessonTexts(section: SectionDetail): Array<[string, string]> {
  return section.cards.flatMap((card) =>
    card.blocks.flatMap((block): Array<[string, string]> => {
      if (block.kind === 'paragraph') return [[block.id, block.text]];
      if (block.kind === 'bullets' || block.kind === 'steps') return block.items.map((item, index) => [`${block.id}:${index}`, item]);
      if (block.kind === 'cards' || block.kind === 'comparison') return block.items.map((item, index) => [`${block.id}:${index}`, item.text]);
      return [];
    }),
  );
}

/**
 * AP-REBUILD-01 C1: one section of a module, in this order: two to four key points, the visual blocks its text supports,
 * the full lesson (closed when there is something above it), a quick check, and what comes next. Whatever has no source
 * in the document is left out, headings included; a section with nothing but text shows its text at once.
 */
export function SectionPage({
  courseId,
  activityId,
  version,
  module,
  detail,
  section,
  label,
  language,
  read,
  readIds,
  readError,
  resumed,
  nextModule,
  onToggleRead,
  onOpen,
}: {
  courseId: string;
  activityId: string;
  version: 'approved' | 'working';
  module: OutlineModule;
  detail: ModuleDetail;
  section: OutlineSection;
  label: string;
  language: 'en' | 'es';
  read: boolean;
  readIds: ReadonlySet<string>;
  readError: boolean;
  resumed: boolean;
  nextModule: CourseModule | null;
  onToggleRead: (read: boolean) => void;
  onOpen: (id: string) => void;
}) {
  const { t } = useLocale();
  const r = t.studyPacks.reader;
  const { getCsrfToken } = useSession();
  const index = module.sections.findIndex((entry) => entry.id === section.id);
  const previous = module.sections[index - 1] ?? null;
  const next = module.sections[index + 1] ?? null;
  const content = detail.sections.find((entry) => entry.id === section.id) ?? null;

  // A key term is tappable where it first appears: once in the points and visual blocks, and once in the full lesson.
  const [summaryPieces, lessonPieces] = useMemo(() => {
    if (!content) return [new Map(), new Map()];
    const terms: ReaderTerm[] = detail.keyTerms.map((term) => ({
      id: term.id,
      term: term.term,
      definition: term.definition,
      example: term.example,
      sourceLabel: term.source ? sourceLabel(t, term.source.label) : null,
      team: term.team,
    }));
    return [linkTerms([...content.keyPoints.map((point) => [point.id, point.text] as [string, string]), ...content.visuals.flatMap(visualTexts)], terms), linkTerms(lessonTexts(content), terms)];
  }, [detail, content, t]);

  if (!content) return <Alert tone="error">{r.loadError}</Alert>;
  const points = content.keyPoints.length >= 2 ? content.keyPoints.slice(0, MAX_POINTS) : [];
  const covered = new Set(content.visuals.flatMap((visual) => visual.blockIds));
  const blocks = content.cards.flatMap((card) => card.blocks);
  // A visual that already shows every word of the section needs no copy of it below.
  const lesson = blocks.some((block) => !covered.has(block.id));
  const collapsed = points.length > 0 || content.visuals.length > 0;
  const title = section.title ?? r.untitledSection;
  const lessonBody = (
    <div className="space-y-5 text-[1.0625rem] leading-[1.75] text-slate-800">
      {content.cards.map((card) => (
        <RevealCard key={card.id}>
          <div lang={language} className="space-y-4">
            {card.blocks.map((block) => (
              <BlockView key={block.id} block={block} headings renderText={(text, key) => renderPieces(lessonPieces.get(key), text)} />
            ))}
          </div>
        </RevealCard>
      ))}
    </div>
  );
  const unread = module.sections.filter((entry) => !readIds.has(entry.id)).length;

  return (
    <article aria-labelledby="reader-section-heading" className="mx-auto w-full max-w-[760px] min-w-0 space-y-8" data-testid="reader-section">
      <header className="space-y-3">
        <p className="eyebrow text-slate-500">
          {label} · {r.sectionOf(index + 1, module.sections.length)}
        </p>
        <h1 id="reader-section-heading" tabIndex={-1} lang={section.title ? language : undefined} className="scroll-mt-56 text-[1.75rem] leading-tight font-bold break-words text-brand-600 focus:outline-none sm:text-[2.25rem]">
          {title}
        </h1>
        <p className="flex flex-wrap items-center gap-2 text-sm text-slate-600">
          {r.minutes(section.readingMinutes)}
          {section.edited ? (
            <Badge tone="gold" wrap>
              {t.studyPacks.edited}
            </Badge>
          ) : null}
        </p>
        {resumed ? (
          <p role="status" className="text-sm text-slate-600">
            {r.resumed}
          </p>
        ) : null}
      </header>

      {points.length ? (
        <section aria-labelledby="section-points-heading" className="rounded-2xl border-l-4 border-brand-600 bg-white p-5 shadow-panel sm:p-7" data-testid="section-points">
          <h2 id="section-points-heading" className="eyebrow !text-brand-700">
            {r.keyPoints}
          </h2>
          <ul lang={language} className="mt-3 space-y-3">
            {points.map((point) => (
              <li key={point.id} className="flex gap-3 text-[1.0625rem] leading-relaxed text-slate-900">
                <span aria-hidden="true" className="mt-[0.6rem] h-2 w-2 shrink-0 rounded-full bg-gold-400" />
                <span className="min-w-0 break-words">{renderPieces(summaryPieces.get(point.id), point.text)}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {content.visuals.map((visual) => (
        <VisualBlock key={visual.id} visual={visual} language={language} renderText={(text, key) => renderPieces(summaryPieces.get(key), text)} />
      ))}

      {!lesson ? null : collapsed ? (
        <details className="group rounded-2xl border border-slate-200 bg-white shadow-panel" data-testid="full-lesson">
          <summary className="flex cursor-pointer list-none items-center gap-3 rounded-2xl px-5 py-4 hover:bg-slate-50 sm:px-7 sm:py-5 [&::-webkit-details-marker]:hidden">
            <h2 className="min-w-0 flex-1 text-lg font-semibold text-brand-600">
              {r.fullLesson}
              <span className="mt-0.5 block text-sm font-normal text-slate-600">{r.fullLessonHint}</span>
            </h2>
            <svg aria-hidden="true" viewBox="0 0 20 20" className="h-5 w-5 shrink-0 fill-none stroke-brand-700 stroke-2 transition-transform group-open:rotate-180 motion-reduce:transition-none">
              <path d="m5 7.5 5 5 5-5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </summary>
          <div className="border-t border-slate-200 px-5 py-6 sm:px-7 sm:py-8">{lessonBody}</div>
        </details>
      ) : (
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-panel sm:p-7" data-testid="full-lesson">
          {lessonBody}
        </div>
      )}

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

      <footer className="space-y-5 border-t border-slate-200 pt-6">
        <div className="flex flex-col gap-3 sm:flex-row-reverse sm:items-start sm:justify-between lg:flex-col lg:items-stretch xl:flex-row-reverse xl:items-start">
          {next ? (
            <Button size="lg" onClick={() => onOpen(next.id)} data-testid="section-continue">
              <span className="min-w-0 break-words">{r.continueTo(next.title ?? r.untitledSection)}</span>
              <span aria-hidden="true">→</span>
            </Button>
          ) : null}
          <Button size="lg" variant="secondary" aria-pressed={read} onClick={() => onToggleRead(!read)} data-testid="mark-read" className="shrink-0">
            {read ? <span aria-hidden="true">✓</span> : null}
            {read ? r.markedRead : r.markRead}
          </Button>
        </div>
        {readError ? <Alert tone="error">{r.notSaved}</Alert> : null}
        {next ? null : <ModuleEnd courseId={courseId} activityId={activityId} unread={unread} practice={version === 'approved' && module.practiceQuestionCount > 0} nextModule={nextModule} />}
        {previous ? (
          <button type="button" onClick={() => onOpen(previous.id)} className="text-left text-sm font-semibold text-brand-700 hover:underline">
            ← {r.previous}
            <span className="sr-only">: {previous.title ?? r.untitledSection}</span>
          </button>
        ) : null}
      </footer>
    </article>
  );
}

/** After the last section: what is left to mark as read, the module's practice, and the next module. */
function ModuleEnd({ courseId, activityId, unread, practice, nextModule }: { courseId: string; activityId: string; unread: number; practice: boolean; nextModule: CourseModule | null }) {
  const { t } = useLocale();
  const r = t.studyPacks.reader;
  const studyHref = useStudyHref();
  return (
    <section aria-labelledby="module-end-heading" className="rounded-2xl bg-white p-5 shadow-panel ring-1 ring-slate-200 sm:p-7" data-testid="module-end">
      <h2 id="module-end-heading" className="text-lg font-semibold text-brand-600">
        {r.moduleEnd}
      </h2>
      {unread ? <p className="mt-1 text-sm text-slate-600">{r.moduleEndUnread(unread)}</p> : null}
      <div className="mt-4 flex flex-wrap gap-3">
        {practice ? (
          <Link href={studyHref(courseId, activityId, 'practice', '?module=m1')} className={buttonClasses()}>
            {r.goToPractice}
          </Link>
        ) : null}
        {nextModule ? (
          <Link href={studyHref(courseId, nextModule.activityId, 'read', '?module=m1')} className={buttonClasses({ variant: practice ? 'secondary' : 'primary' })}>
            <span className="min-w-0 break-words">{r.nextModule(nextModule.name)}</span>
          </Link>
        ) : (
          <CourseContentLink courseId={courseId} />
        )}
      </div>
    </section>
  );
}
