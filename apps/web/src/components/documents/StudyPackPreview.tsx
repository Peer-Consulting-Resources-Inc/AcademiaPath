'use client';

import { useEffect, useState } from 'react';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { Badge } from '@/components/ui/Badge';
import { api } from '@/lib/api/endpoints';
import type { StudyPackBlock, StudyPackStudentModule, StudyPackStudentOutline } from '@/lib/api/types';

type Loaded<T> = { status: 'loading' } | { status: 'error' } | { status: 'ready'; value: T };

/**
 * AP-STUDY-01 preview of the student view of a study pack (Phase 2 replaces it with the full reader). It renders exactly
 * what the student endpoints return: no correct options and no explanations. Document text is plain text, never HTML.
 */
export function StudyPackPreview({ courseId, activityId, version, revision, updatedAt }: { courseId: string; activityId: string; version: 'approved' | 'working'; revision: number; updatedAt: string }) {
  const { t } = useLocale();
  const p = t.studyPacks.preview;
  const [outline, setOutline] = useState<Loaded<StudyPackStudentOutline>>({ status: 'loading' });
  const [moduleId, setModuleId] = useState<string | null>(null);
  const [module, setModule] = useState<Loaded<StudyPackStudentModule['module']>>({ status: 'loading' });

  useEffect(() => {
    let current = true;
    setOutline({ status: 'loading' });
    api.getStudyPackOutline(courseId, activityId, version).then(
      (value) => {
        if (!current) return;
        setOutline({ status: 'ready', value });
        setModuleId((previous) => previous ?? value.modules[0]?.id ?? null);
      },
      () => current && setOutline({ status: 'error' }),
    );
    return () => {
      current = false;
    };
  }, [courseId, activityId, version, revision, updatedAt]);

  useEffect(() => {
    if (!moduleId) return;
    let current = true;
    setModule({ status: 'loading' });
    api.getStudyPackModule(courseId, activityId, moduleId, version).then(
      (value) => current && setModule({ status: 'ready', value: value.module }),
      () => current && setModule({ status: 'error' }),
    );
    return () => {
      current = false;
    };
  }, [courseId, activityId, moduleId, version, revision, updatedAt]);

  if (outline.status !== 'ready') return <p className="text-sm text-slate-600">{outline.status === 'loading' ? p.loading : p.error}</p>;
  return (
    <div className="space-y-3" data-testid="study-pack-preview">
      <p className="text-xs text-slate-500">{p.intro}</p>
      <div role="tablist" aria-label={t.studyPacks.heading} className="flex flex-wrap gap-2">
        {outline.value.modules.map((entry) => (
          <button
            key={entry.id}
            type="button"
            role="tab"
            aria-selected={entry.id === moduleId}
            onClick={() => setModuleId(entry.id)}
            className={`rounded-full border px-3 py-1 text-sm ${entry.id === moduleId ? 'border-brand-600 bg-brand-600 text-white' : 'border-slate-300 text-slate-700'}`}
          >
            {p.module} {entry.number}
          </button>
        ))}
      </div>
      {module.status !== 'ready' ? (
        <p className="text-sm text-slate-600">{module.status === 'loading' ? p.loading : p.error}</p>
      ) : (
        <article role="tabpanel" className="space-y-4 rounded-lg bg-slate-50 p-4">
          <h4 className="text-base font-semibold text-slate-900">
            {module.value.title} {module.value.edited ? <Badge tone="gold">{t.studyPacks.edited}</Badge> : null}
          </h4>
          {module.value.keyTakeaway ? (
            <div className="rounded-md border-l-4 border-brand-600 bg-white p-3">
              <p className="text-xs font-semibold tracking-wide text-brand-700 uppercase">{p.keyTakeaway}</p>
              <p className="mt-1 text-sm text-slate-800">{module.value.keyTakeaway.text}</p>
            </div>
          ) : null}
          {module.value.keyPoints.length ? (
            <div>
              <p className="text-sm font-medium text-slate-800">{p.keyPoints}</p>
              <ul className="mt-1 list-disc space-y-1 pl-5 text-sm text-slate-700">
                {module.value.keyPoints.map((point) => (
                  <li key={point.id}>{point.text}</li>
                ))}
              </ul>
            </div>
          ) : null}
          {module.value.sections.map((section) => (
            <section key={section.id} className="space-y-2">
              {section.title ? <h5 className="text-sm font-semibold text-slate-900">{section.title}</h5> : null}
              {section.cards.map((card) => (
                <div key={card.id} className="space-y-2 rounded-md bg-white p-3 text-sm text-slate-800 shadow-sm">
                  {card.blocks.map((block) => (
                    <BlockView key={block.id} block={block} />
                  ))}
                </div>
              ))}
              {section.quickCheck ? (
                <div className="rounded-md border border-slate-200 bg-white p-3 text-sm">
                  <p className="text-xs font-semibold tracking-wide text-slate-500 uppercase">{p.quickCheck}</p>
                  <p className="mt-1 text-slate-600">{t.studyPacks.questionFrames[section.quickCheck.kind]}</p>
                  <p className="mt-1 font-medium text-slate-900">{section.quickCheck.prompt}</p>
                  <ol className="mt-1 list-[upper-alpha] pl-5 text-slate-700">
                    {section.quickCheck.options.map((option, index) => (
                      <li key={index}>{option}</li>
                    ))}
                  </ol>
                </div>
              ) : null}
            </section>
          ))}
          {module.value.keyTerms.length ? (
            <div>
              <p className="text-sm font-medium text-slate-800">{p.keyTerms}</p>
              <dl className="mt-1 space-y-1 text-sm">
                {module.value.keyTerms.map((term) => (
                  <div key={term.id}>
                    <dt className="inline font-medium text-slate-900">{term.term}: </dt>
                    <dd className="inline text-slate-700">{term.definition}</dd>
                  </div>
                ))}
              </dl>
            </div>
          ) : null}
          <p className="text-xs text-slate-500">{p.counts(module.value.flashcards.length, module.value.practiceTests.length)}</p>
        </article>
      )}
    </div>
  );
}

function BlockView({ block }: { block: StudyPackBlock }) {
  switch (block.kind) {
    case 'heading':
      return <p className="font-semibold text-slate-900">{block.text}</p>;
    case 'paragraph':
      return <p className="break-words">{block.text}</p>;
    case 'bullets':
      return (
        <ul className="list-disc space-y-0.5 pl-5">
          {block.items.map((item, index) => (
            <li key={index}>{item}</li>
          ))}
        </ul>
      );
    case 'steps':
      return (
        <ol className="list-decimal space-y-0.5 pl-5">
          {block.items.map((item, index) => (
            <li key={index}>{item}</li>
          ))}
        </ol>
      );
    case 'cards':
    case 'comparison':
      return (
        <div className={block.kind === 'comparison' ? 'grid gap-2 sm:grid-cols-2' : 'space-y-1'}>
          {block.items.map((item, index) => (
            <details key={index} open={block.kind === 'comparison'} className="rounded border border-slate-200 p-2">
              <summary className="cursor-pointer font-medium text-slate-900">{item.title}</summary>
              <p className="mt-1 text-slate-700">{item.text}</p>
            </details>
          ))}
        </div>
      );
    case 'table':
      return (
        <div className="overflow-x-auto">
          <table className="min-w-full text-left text-xs">
            <thead>
              <tr>
                {block.header.map((cell, index) => (
                  <th key={index} className="border-b border-slate-200 px-2 py-1 font-semibold">
                    {cell}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, rowIndex) => (
                <tr key={rowIndex}>
                  {row.map((cell, index) => (
                    <td key={index} className="border-b border-slate-100 px-2 py-1">
                      {cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
  }
}
