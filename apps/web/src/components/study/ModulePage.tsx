'use client';

import Link from 'next/link';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { Badge } from '@/components/ui/Badge';
import { Button, buttonClasses } from '@/components/ui/Button';
import { cn } from '@/lib/cn';
import type { StudyPackStudentModule } from '@/lib/api/types';
import { useCourseStudyHref, useDocumentHref, useStudyHref } from './chrome';
import type { CourseModule } from './courseModules';
import { chaptersOf, ReadTick, type OutlineModule } from './ReaderPanels';

export type ModuleDetail = StudyPackStudentModule['module'];

/**
 * AP-REBUILD-01 C1: a module's first page: its key takeaway and main points in the document's own words, then where to
 * start. The sections are listed on phones and tablets (from desktops up the sidebar shows them), and always when the
 * document gave no takeaway and no points, so the page never looks empty.
 */
export function ModulePage({
  courseId,
  activityId,
  module,
  detail,
  label,
  name,
  language,
  readIds,
  startAt,
  previous,
  next,
  preview,
  onOpen,
}: {
  courseId: string;
  activityId: string;
  module: OutlineModule;
  detail: ModuleDetail;
  label: string;
  name: string;
  language: 'en' | 'es';
  readIds: ReadonlySet<string>;
  /** The section the main button opens: the one read last, else the first one not read. */
  startAt: string | null;
  previous: CourseModule | null;
  next: CourseModule | null;
  preview: boolean;
  onOpen: (sectionId: string) => void;
}) {
  const { t, locale } = useLocale();
  const r = t.studyPacks.reader;
  const studyHref = useStudyHref();
  const documentHref = useDocumentHref(courseId, activityId);
  const read = module.sections.filter((section) => readIds.has(section.id)).length;
  const first = module.sections[0] ?? null;
  const target = (read === module.sections.length ? null : module.sections.find((section) => section.id === startAt)) ?? first;
  const targetTitle = target?.title ?? r.untitledSection;
  const points = detail.keyPoints.slice(0, 6);
  const bare = !detail.keyTakeaway && points.length === 0;
  return (
    <article aria-labelledby="reader-heading" className="mx-auto w-full max-w-[760px] min-w-0 space-y-8" data-testid="reader-module">
      <header className="space-y-3">
        <p className="eyebrow text-slate-500">
          {label} · {r.overview}
        </p>
        <h1 id="reader-heading" tabIndex={-1} lang={language} className="scroll-mt-56 text-[1.9rem] leading-tight font-bold break-words text-brand-600 focus:outline-none sm:text-[2.5rem]">
          {name}
        </h1>
        <p className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-slate-600">
          <span>{r.sectionCount(module.sections.length)}</span>
          <span aria-hidden="true">·</span>
          <span>{r.minutes(module.readingMinutes)}</span>
          {module.edited ? (
            <Badge tone="gold" wrap>
              {t.studyPacks.edited}
            </Badge>
          ) : null}
        </p>
      </header>

      {detail.keyTakeaway ? (
        <section aria-labelledby="key-takeaway-heading" className="rounded-2xl bg-brand-600 p-6 text-white shadow-raised sm:p-8" data-testid="key-takeaway">
          <h2 id="key-takeaway-heading" className="eyebrow !text-gold-200">
            {r.keyTakeaway}
          </h2>
          <p lang={language} className="mt-3 text-xl leading-relaxed font-medium break-words sm:text-[1.375rem]">
            {detail.keyTakeaway.text}
          </p>
        </section>
      ) : null}

      {points.length ? (
        <section aria-labelledby="module-points-heading">
          <h2 id="module-points-heading" className="text-xl font-semibold text-brand-600">
            {r.inThisModule}
          </h2>
          <ul lang={language} className="mt-4 space-y-3">
            {points.map((point) => (
              <li key={point.id} className="flex gap-3 text-[1.0625rem] leading-relaxed text-slate-800">
                <span aria-hidden="true" className="mt-[0.6rem] h-2 w-2 shrink-0 rounded-full bg-gold-400" />
                <span className="min-w-0 break-words">
                  {point.text}
                  {point.edited ? (
                    <span lang={locale} className="ml-1 text-xs text-slate-500">
                      ({t.studyPacks.edited})
                    </span>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {target ? (
        <Button size="lg" className="w-full sm:w-auto" onClick={() => onOpen(target.id)} data-testid="module-start">
          {read === module.sections.length ? r.readAgain(targetTitle) : target === first && read === 0 ? r.startWith(targetTitle) : r.continueWith(targetTitle)}
        </Button>
      ) : null}

      <section aria-labelledby="module-sections-heading" className={cn(!bare && 'lg:hidden')}>
        <h2 id="module-sections-heading" className="text-xl font-semibold text-brand-600">
          {r.sectionsHeading}
        </h2>
        <div className="mt-4 space-y-5">
          {chaptersOf(module.sections).map((group, index) => (
            <div key={index}>
              {group.chapter ? (
                <h3 lang={language} className="mb-2 text-sm font-semibold break-words text-slate-600">
                  {group.chapter}
                </h3>
              ) : null}
              <ol className="divide-y divide-slate-100 rounded-2xl border border-slate-200 bg-white shadow-panel">
                {group.sections.map((section) => {
                  const done = readIds.has(section.id);
                  return (
                    <li key={section.id}>
                      <button type="button" onClick={() => onOpen(section.id)} className="flex w-full items-center gap-3 px-4 py-3.5 text-left hover:bg-slate-50">
                        <ReadTick read={done} />
                        <span lang={section.title ? language : undefined} className="min-w-0 flex-1 font-medium break-words text-slate-900">
                          {section.title ?? r.untitledSection}
                        </span>
                        <span className="sr-only">({done ? r.read : r.notRead})</span>
                        <span className="shrink-0 text-xs text-slate-500">{r.minutesShort(section.readingMinutes)}</span>
                      </button>
                    </li>
                  );
                })}
              </ol>
            </div>
          ))}
        </div>
      </section>

      <footer className="space-y-4 border-t border-slate-200 pt-6">
        <div className="flex flex-wrap gap-2">
          {!preview && module.practiceQuestionCount > 0 ? (
            <Link href={studyHref(courseId, activityId, 'practice', '?module=m1')} className={buttonClasses({ variant: 'secondary', size: 'sm' })}>
              {r.goToPractice}
            </Link>
          ) : null}
          {!preview && module.flashcardCount > 0 ? (
            <Link href={studyHref(courseId, activityId, 'flashcards')} className={buttonClasses({ variant: 'secondary', size: 'sm' })}>
              {t.studyPacks.home.reviewCards}
            </Link>
          ) : null}
          <Link href={documentHref} className={buttonClasses({ variant: 'ghost', size: 'sm' })}>
            {r.sourceDocument}
          </Link>
        </div>
        <ModuleNeighbours courseId={courseId} previous={previous} next={next} />
        <p className="text-xs text-slate-500">{t.studyPacks.label}</p>
      </footer>
    </article>
  );
}

/** Links to the modules before and after this one in the course. */
export function ModuleNeighbours({ courseId, previous, next }: { courseId: string; previous: CourseModule | null; next: CourseModule | null }) {
  const { t } = useLocale();
  const r = t.studyPacks.reader;
  const studyHref = useStudyHref();
  if (!previous && !next) return null;
  const link = (module: CourseModule, text: string, className?: string) => (
    <Link href={studyHref(courseId, module.activityId, 'read', '?module=m1')} className={cn('min-w-0 text-sm font-semibold break-words text-brand-700 hover:underline', className)}>
      {text}
    </Link>
  );
  return (
    <nav aria-label={r.modulesHeading} className="flex flex-col gap-3 sm:flex-row sm:justify-between">
      {previous ? link(previous, `← ${r.previousModule(previous.name)}`) : <span />}
      {next ? link(next, `${r.nextModule(next.name)} →`, 'sm:text-right') : null}
    </nav>
  );
}

/** The course's list of modules: where the last module leads. */
export function CourseContentLink({ courseId }: { courseId: string }) {
  const { t } = useLocale();
  return (
    <Link href={useCourseStudyHref()(courseId, 'content')} className={buttonClasses({ variant: 'secondary' })}>
      {t.studyPacks.reader.courseContent}
    </Link>
  );
}
