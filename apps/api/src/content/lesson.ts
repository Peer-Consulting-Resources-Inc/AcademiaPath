/**
 * AP-CONTENT-01 lesson text. A lesson (`page` activity) is plain text (`format` absent or 'plain': stored and shown
 * exactly as before) or a limited Markdown (`format: 'markdown'`): headings, paragraphs, bold, italic, links, lists,
 * block quotes, code, horizontal rules and GFM tables. Raw HTML is never interpreted (the browser shows it as text) and
 * images are not supported.
 *
 * Markdown is parsed with the same parser the web app renders with (unified + remark-parse + remark-gfm, which
 * react-markdown uses), so what is checked here is what students see:
 * - every link and link definition must use https, http or mailto (javascript:, data:, vbscript:, file:, relative
 *   links and anything else are refused with field errors when saved or imported);
 * - a plain-text copy (`plainText`, Markdown removed) is stored with the lesson for the guided tutor, its search, and
 *   the quality rules, so quotes never contain Markdown syntax.
 */
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { ApiProblem, type FieldError } from '../http/errors.js';

export const LESSON_FORMATS = ['plain', 'markdown'] as const;
export type LessonFormat = (typeof LESSON_FORMATS)[number];
/** Stored `config` of a lesson: plain lessons hold only `body`, exactly as before formats existed. */
export type PageConfig = { body: string; format?: 'markdown'; plainText?: string };

/** The parts of a Markdown syntax tree (mdast) that are read here. */
type MdNode = { type: string; value?: string; url?: string; alt?: string | null; children?: MdNode[]; position?: { start: { line: number } } };

const processor = unified().use(remarkParse).use(remarkGfm);
const parse = (markdown: string) => processor.parse(markdown) as unknown as MdNode;

/** Link schemes a lesson may use. Everything else, schemeless (relative) links included, is refused. */
const ALLOWED_SCHEME = /^(?:https?|mailto)$/i;
export function allowedLessonUrl(url: string): boolean {
  const match = /^([a-z][a-z0-9+.-]*):/i.exec(url.trim());
  return match !== null && ALLOWED_SCHEME.test(match[1]!);
}

export type LinkProblem = { code: 'link_scheme' | 'image_not_supported'; line: number | null };

/** Links and images a Markdown lesson may not contain (link definitions and autolinks included). */
export function markdownLinkProblems(markdown: string): LinkProblem[] {
  const problems: LinkProblem[] = [];
  const visit = (node: MdNode) => {
    const line = node.position?.start.line ?? null;
    if (node.type === 'image' || node.type === 'imageReference') problems.push({ code: 'image_not_supported', line });
    else if ((node.type === 'link' || node.type === 'definition') && !allowedLessonUrl(node.url ?? '')) problems.push({ code: 'link_scheme', line });
    node.children?.forEach(visit);
  };
  visit(parse(markdown));
  return problems;
}

/** The link targets of a Markdown lesson (for the quality rules' link checks). */
export function markdownLinkTargets(markdown: string): string[] {
  const targets: string[] = [];
  const visit = (node: MdNode) => {
    if ((node.type === 'link' || node.type === 'definition') && node.url) targets.push(node.url);
    node.children?.forEach(visit);
  };
  visit(parse(markdown));
  return targets;
}

/** Inline text of a node: words only (link text without its target, code without backticks, raw HTML as written). */
function inline(node: MdNode): string {
  switch (node.type) {
    case 'text':
    case 'inlineCode':
    case 'html':
      return node.value ?? '';
    case 'break':
      return '\n';
    case 'image':
      return node.alt ?? '';
    case 'footnoteReference':
    case 'definition':
      return '';
    default:
      return (node.children ?? []).map(inline).join('');
  }
}

/** Text blocks of a node, in reading order (paragraph-like units; list items and table rows one per line). */
function blocks(node: MdNode): string[] {
  switch (node.type) {
    case 'root':
    case 'blockquote':
    case 'footnoteDefinition':
      return (node.children ?? []).flatMap(blocks);
    case 'list':
      return [(node.children ?? []).map((item) => (item.children ?? []).flatMap(blocks).join('\n')).join('\n')];
    case 'table':
      return [(node.children ?? []).map((row) => (row.children ?? []).map((cell) => inline(cell).trim()).join(' · ')).join('\n')];
    case 'code':
    case 'html':
      return [node.value ?? ''];
    case 'thematicBreak':
    case 'definition':
      return [];
    default:
      return [inline(node)];
  }
}

/** The plain text of a Markdown lesson: its words, blocks separated by a blank line, without any Markdown syntax. */
export function markdownPlainText(markdown: string): string {
  return blocks(parse(markdown))
    .map((block) => block.trim())
    .filter(Boolean)
    .join('\n\n');
}

/**
 * The stored content of a lesson. Plain lessons keep exactly the old shape (`{ body }`). Markdown lessons are checked
 * (422 INVALID_LESSON_MARKDOWN, one field error per refused link or image) and stored with their plain text.
 */
export function pageContent(body: string, format: LessonFormat): PageConfig {
  if (format === 'plain') return { body };
  const problems = markdownLinkProblems(body);
  if (problems.length) {
    const lines = [...new Set(problems.flatMap((p) => (p.line === null ? [] : [p.line])))].map((line) => `line ${line}`).join(', ');
    throw new ApiProblem(
      422,
      'INVALID_LESSON_MARKDOWN',
      `Links can use only https://, http:// or mailto:, and images are not supported${lines ? ` (${lines})` : ''}.`,
      problems.map((problem): FieldError => ({ field: '/body/body', code: problem.code })),
    );
  }
  return { body, format: 'markdown', plainText: markdownPlainText(body) };
}

/** A stored lesson read defensively: its body, format (absent: plain) and plain text (derived if the copy is missing). */
export function lessonText(config: unknown): { body: string; format: LessonFormat; plainText: string } {
  const value = (config ?? {}) as Partial<PageConfig>;
  const body = typeof value.body === 'string' ? value.body : '';
  if (value.format !== 'markdown') return { body, format: 'plain', plainText: body };
  return { body, format: 'markdown', plainText: typeof value.plainText === 'string' ? value.plainText : markdownPlainText(body) };
}
