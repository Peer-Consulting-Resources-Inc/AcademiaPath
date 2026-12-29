'use client';

import { createContext, useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { segmentLabel } from '@/components/documents/documentDisplay';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { Badge } from '@/components/ui/Badge';
import { cn } from '@/lib/cn';
import type { StudyPackAnswerResult, StudyPackBlock, StudyPackStudentQuestion } from '@/lib/api/types';
import type { Messages } from '@/lib/i18n/messages';

/** The extraction's English source label ("Page 3", "Slide 2", "Paragraph 5") in the interface language. */
export function sourceLabel(t: Messages, label: string): string {
  return segmentLabel(t, label.startsWith('Slide') ? 'slide' : label.startsWith('Paragraph') ? 'paragraph' : 'page', label);
}

export function useSourceLabel() {
  const { t } = useLocale();
  return (label: string) => sourceLabel(t, label);
}

/**
 * One block of a reading card. Document text is plain text (React escapes it), never HTML. `renderText` lets the reader
 * add key-term popovers to paragraphs and list items; `textKey` identifies the text it is given. The reader's lesson
 * shows the document's headings as real headings (`headings`).
 */
export function BlockView({ block, renderText, headings = false }: { block: StudyPackBlock; renderText?: (text: string, textKey: string) => ReactNode; headings?: boolean }) {
  const text = (value: string, key: string) => (renderText ? renderText(value, key) : value);
  switch (block.kind) {
    case 'heading':
      return headings ? <h3 className="pt-3 text-lg leading-snug font-semibold break-words text-brand-600 first:pt-0 sm:text-xl">{block.text}</h3> : <p className="font-semibold text-slate-900">{block.text}</p>;
    case 'paragraph':
      return <p className="break-words">{text(block.text, block.id)}</p>;
    case 'bullets':
      return (
        <ul className="list-disc space-y-1 pl-5">
          {block.items.map((item, index) => (
            <li key={index}>{text(item, `${block.id}:${index}`)}</li>
          ))}
        </ul>
      );
    case 'steps':
      return (
        <ol className="space-y-2">
          {block.items.map((item, index) => (
            <li key={index} className="flex gap-3">
              <span aria-hidden="true" className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-brand-600 text-xs font-semibold text-white">
                {index + 1}
              </span>
              <span className="min-w-0 break-words">{text(item, `${block.id}:${index}`)}</span>
            </li>
          ))}
        </ol>
      );
    case 'cards':
    case 'comparison':
      return (
        <div className={block.kind === 'comparison' ? 'grid gap-3 sm:grid-cols-2' : 'space-y-2'}>
          {block.items.map((item, index) => (
            <details key={index} open={block.kind === 'comparison'} className="rounded-xl border border-slate-200 bg-white p-3">
              <summary className="cursor-pointer font-semibold text-slate-900">{item.title}</summary>
              <p className="mt-1 break-words text-slate-700">{text(item.text, `${block.id}:${index}`)}</p>
            </details>
          ))}
        </div>
      );
    case 'table':
      return (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white" tabIndex={0} data-testid="lesson-table">
          <table className="min-w-full text-left text-base leading-snug">
            {/* A table without a row of column names (or shown one printed row per line) has no header. */}
            {block.header.length ? (
              <thead className="bg-brand-50 text-brand-900">
                <tr>
                  {block.header.map((cell, index) => (
                    <th key={index} scope="col" className="px-3 py-2 align-bottom font-semibold">
                      {cell}
                    </th>
                  ))}
                </tr>
              </thead>
            ) : null}
            <tbody>
              {block.rows.map((row, rowIndex) => (
                <tr key={rowIndex} className="border-t border-slate-200 first:border-t-0">
                  {row.map((cell, index) => (
                    <td key={index} className="px-3 py-2 align-top">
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

/** AP-STUDY-07B: `sourceLabel` is null for a team term without a page; `team` marks a term the course team added. */
export type ReaderTerm = { id: string; term: string; definition: string; example: { text: string } | null; sourceLabel: string | null; team?: boolean };
export type TermPiece = string | { term: ReaderTerm; text: string };

const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** The term as written in running text: without a trailing "(ABC)". */
const bareOf = (term: string) => term.replace(/\s*\([^)]*\)$/, '').trim();

/**
 * Splits texts into plain pieces and key-term pieces: the first occurrence of each key term in the given texts (in
 * order) becomes a term piece. Pure, so it can run during render.
 */
export function linkTerms(texts: Array<[string, string]>, terms: ReaderTerm[]): Map<string, TermPiece[]> {
  const out = new Map<string, TermPiece[]>();
  const byKey = new Map(terms.map((term) => [bareOf(term.term).toLocaleLowerCase(), term]));
  const keys = [...byKey.keys()].filter((key) => key.length >= 3).sort((a, b) => b.length - a.length);
  const pattern = keys.length ? new RegExp(`(?<![\\p{L}\\p{N}])(${keys.map((key) => escape(key).replace(/\s+/g, '\\s+')).join('|')})(?![\\p{L}\\p{N}])`, 'giu') : null;
  const seen = new Set<string>();
  for (const [key, text] of texts) {
    if (!pattern) {
      out.set(key, [text]);
      continue;
    }
    const pieces: TermPiece[] = [];
    let last = 0;
    for (const match of text.matchAll(pattern)) {
      const term = byKey.get(match[0].replace(/\s+/g, ' ').toLocaleLowerCase());
      if (!term || seen.has(term.id)) continue;
      seen.add(term.id);
      if (match.index > last) pieces.push(text.slice(last, match.index));
      pieces.push({ term, text: match[0] });
      last = match.index + match[0].length;
    }
    if (last < text.length) pieces.push(text.slice(last));
    out.set(key, pieces);
  }
  return out;
}

/**
 * AP-STUDY-04: lets a key term's popover ask the study assistant about the term (null where the assistant is not
 * offered: staff previews, or readers who may not use it).
 */
export const AskAssistantContext = createContext<((question: string) => void) | null>(null);

/** A key term in running text: a button that shows its definition (Escape or a click elsewhere closes it). */
export function TermButton({ term, text }: { term: ReaderTerm; text: string }) {
  const { t } = useLocale();
  const r = t.studyPacks.reader;
  const askAssistant = useContext(AskAssistantContext);
  const [open, setOpen] = useState(false);
  const id = useId();
  const wrapper = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      button.current?.focus();
    };
    const onPointer = (event: PointerEvent) => {
      if (!wrapper.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointer);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointer);
    };
  }, [open]);
  return (
    <span ref={wrapper} className="relative">
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((value) => !value)}
        className="rounded-sm font-semibold text-brand-700 underline decoration-brand-300 decoration-dotted decoration-2 underline-offset-4 hover:text-brand-800"
      >
        {text}
        <span className="sr-only"> ({r.termHint})</span>
      </button>
      {open ? (
        <span
          id={id}
          role="region"
          aria-label={r.definitionOf(term.term)}
          className="fixed inset-x-4 bottom-4 z-40 block rounded-2xl bg-white p-4 text-left text-sm leading-relaxed shadow-2xl ring-1 ring-slate-200 sm:absolute sm:inset-x-auto sm:bottom-auto sm:left-0 sm:top-full sm:mt-2 sm:w-80"
        >
          <span className="block font-semibold text-slate-900">{term.term}</span>
          <span className="mt-1 block text-slate-700">{term.definition}</span>
          {term.example ? (
            <span className="mt-2 block text-slate-600">
              <span className="font-medium">{r.example}: </span>
              {term.example.text}
            </span>
          ) : null}
          <span className="mt-2 flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs text-slate-500">
              {[term.sourceLabel ? t.studyPacks.source(term.sourceLabel) : null, term.team ? t.studyPacks.team.badge : null].filter(Boolean).join(' · ')}
            </span>
            <span className="flex gap-1">
              {askAssistant ? (
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    askAssistant(r.askAbout(term.term));
                  }}
                  className="rounded px-2 py-1 text-xs font-medium text-brand-700 hover:bg-brand-50"
                  data-testid="ask-assistant"
                >
                  {r.askAssistant}
                </button>
              ) : null}
              <button type="button" onClick={() => setOpen(false)} className="rounded px-2 py-1 text-xs font-medium text-brand-700 hover:bg-brand-50">
                {r.close}
              </button>
            </span>
          </span>
        </span>
      ) : null}
    </span>
  );
}

export const renderPieces = (pieces: TermPiece[] | undefined, fallback: string) =>
  (pieces ?? [fallback]).map((piece, index) => (typeof piece === 'string' ? piece : <TermButton key={index} term={piece.term} text={piece.text} />));

/**
 * A reading card that fades in and rises 8 px (about 200 ms) when it scrolls into view. Cards already on screen, and
 * everything when the reader prefers reduced motion (or the browser cannot observe scrolling), are shown at once. A shown
 * card carries no transform, so a term popover inside it can be fixed to the screen on phones.
 */
export function RevealCard({ children, className }: { children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [revealed, setRevealed] = useState(true);
  useEffect(() => {
    const element = ref.current;
    if (!element || typeof IntersectionObserver === 'undefined' || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    if (element.getBoundingClientRect().top < window.innerHeight) return;
    setRevealed(false);
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        setRevealed(true);
        observer.disconnect();
      },
      { threshold: 0.05 },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return (
    <div
      ref={ref}
      data-revealed={revealed ? 'true' : 'false'}
      className={cn('transition-[opacity,transform] duration-200 ease-out motion-reduce:transition-none', revealed ? 'opacity-100' : 'translate-y-2 opacity-0', className)}
    >
      {children}
    </div>
  );
}

export const OPTION_LETTERS = ['A', 'B', 'C', 'D'];

/**
 * An answered question: every option with its letter (or ✓ / ✗), the right one and the chosen one marked, and why. The
 * verdict and the explanations are the server's. For "which definition matches this term" the document's sentence would
 * only repeat the option, so each option says whose definition it is instead; an explanation that adds nothing is left out.
 */
export function AnsweredOptions({
  question,
  result,
  choice,
  language,
}: {
  question: Pick<StudyPackStudentQuestion, 'kind' | 'options'>;
  result: StudyPackAnswerResult;
  choice: number | null;
  language: 'en' | 'es';
}) {
  const { t } = useLocale();
  const r = t.studyPacks.reader;
  return (
    <ol className="space-y-2.5">
      {question.options.map((option, index) => {
        const explanation = result.explanations[index];
        const right = index === result.correctIndex;
        const wrong = index === choice && !right;
        const quote = explanation?.quote.trim() ?? '';
        const belongsTo = question.kind === 'definition_for_term' ? (explanation?.term ?? null) : null;
        return (
          <li key={index} className={cn('rounded-xl border p-3.5 sm:p-4', right ? 'border-emerald-500 bg-emerald-50/60' : wrong ? 'border-red-500 bg-red-50/60' : 'border-slate-200 bg-white')} data-option={right ? 'correct' : wrong ? 'wrong' : 'other'}>
            <div className="flex items-start gap-3">
              <span
                aria-hidden="true"
                className={cn('flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-sm font-semibold', right ? 'bg-emerald-600 text-white' : wrong ? 'bg-red-700 text-white' : 'border border-slate-300 text-slate-600')}
              >
                {right ? '✓' : wrong ? '✗' : OPTION_LETTERS[index]}
              </span>
              <div className="min-w-0 flex-1 space-y-1.5">
                <p className="flex flex-wrap items-center gap-x-2 gap-y-1 pt-0.5 text-slate-900">
                  <span lang={language} className={cn('min-w-0 break-words', (right || wrong) && 'font-semibold')}>
                    {option}
                  </span>
                  {right ? <Badge tone="success">{r.correctAnswer}</Badge> : null}
                  {index === choice ? <Badge tone={right ? 'success' : 'danger'}>{right ? r.yourAnswer : r.yourWrongAnswer}</Badge> : null}
                </p>
                {belongsTo ? (
                  <p className="text-sm text-slate-700">{r.definitionBelongsTo(belongsTo)}</p>
                ) : quote && quote !== option.trim() ? (
                  <p lang={language} className="text-sm break-words text-slate-700">
                    {quote}
                  </p>
                ) : null}
                {/* A team question, or a term of another module, has no page here. */}
                {explanation?.source ? <p className="text-xs text-slate-500">{t.studyPacks.source(sourceLabel(t, explanation.source.label))}</p> : null}
              </div>
            </div>
          </li>
        );
      })}
    </ol>
  );
}
