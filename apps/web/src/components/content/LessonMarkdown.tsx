'use client';

import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { ScrollRegion } from '@/components/ui/ScrollRegion';

/**
 * AP-CONTENT-01: a Markdown lesson as React elements, never as an HTML string (no dangerouslySetInnerHTML, no
 * rehype-raw). react-markdown turns raw HTML into text, so tags and event handlers written in a lesson are shown, not
 * run. Only the supported elements are kept (others are replaced by their text); links keep only https, http and
 * mailto targets and open in a new tab without access back to AcademiaPath; images are never loaded. Headings start at
 * level 2 because the lesson title is the page's level-1 heading.
 */
const ALLOWED_ELEMENTS = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'strong', 'em', 'a', 'ul', 'ol', 'li', 'blockquote', 'code', 'pre', 'hr', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'br'];

/** The link targets a lesson may use (the server refuses others when the lesson is saved). */
export function allowedLessonUrl(url: string): boolean {
  return /^(?:https?|mailto):/i.test(url.trim());
}
const urlTransform = (url: string) => (allowedLessonUrl(url) ? url : '');

const h2 = 'mt-6 mb-2 text-xl font-semibold text-slate-900 first:mt-0';
const h3 = 'mt-5 mb-2 text-lg font-semibold text-slate-900 first:mt-0';

export function LessonMarkdown({ body }: { body: string }) {
  const { t } = useLocale();
  const v = t.content.view;
  const components: Components = {
    h1: ({ children }) => <h2 className={h2}>{children}</h2>,
    h2: ({ children }) => <h2 className={h2}>{children}</h2>,
    h3: ({ children }) => <h3 className={h3}>{children}</h3>,
    h4: ({ children }) => <h3 className={h3}>{children}</h3>,
    h5: ({ children }) => <h3 className={h3}>{children}</h3>,
    h6: ({ children }) => <h3 className={h3}>{children}</h3>,
    p: ({ children }) => <p className="my-3 break-words">{children}</p>,
    a: ({ href, children }) =>
      href ? (
        <a href={href} target="_blank" rel="noopener noreferrer" className="text-brand-700 underline underline-offset-2 hover:text-brand-600">
          {children}
          <span className="sr-only"> {v.newTab}</span>
        </a>
      ) : (
        <span>{children}</span>
      ),
    ul: ({ children }) => <ul className="my-3 list-disc space-y-1 pl-6">{children}</ul>,
    ol: ({ children }) => <ol className="my-3 list-decimal space-y-1 pl-6">{children}</ol>,
    li: ({ children }) => <li className="break-words">{children}</li>,
    blockquote: ({ children }) => <blockquote className="my-3 border-l-4 border-slate-300 pl-4 text-slate-700">{children}</blockquote>,
    code: ({ children }) => <code className="rounded bg-slate-100 px-1 py-0.5 font-mono text-[0.9em] text-slate-900">{children}</code>,
    pre: ({ children }) => <pre className="my-3 overflow-x-auto rounded-lg bg-slate-100 p-3 font-mono text-sm [&_code]:bg-transparent [&_code]:p-0">{children}</pre>,
    hr: () => <hr className="my-6 border-slate-200" />,
    table: ({ children }) => (
      <ScrollRegion label={v.table}>
        <table className="my-3 w-full border-collapse text-left text-sm">{children}</table>
      </ScrollRegion>
    ),
    th: ({ children }) => <th className="border border-slate-200 bg-slate-50 px-3 py-2 font-semibold">{children}</th>,
    td: ({ children }) => <td className="border border-slate-200 px-3 py-2 align-top">{children}</td>,
  };
  return (
    <div className="break-words text-slate-800" data-lesson-format="markdown">
      <Markdown
        remarkPlugins={[remarkGfm]}
        remarkRehypeOptions={{ footnoteLabel: v.footnotes, footnoteBackLabel: v.footnoteBack }}
        allowedElements={ALLOWED_ELEMENTS}
        unwrapDisallowed
        skipHtml={false}
        urlTransform={urlTransform}
        components={components}
      >
        {body}
      </Markdown>
    </div>
  );
}
