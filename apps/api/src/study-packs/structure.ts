/**
 * AP-STUDY-01 step C (structure): modules from the PDF outline (level 1) when it has at least two chapters, otherwise
 * from headings (numbering, font size, emphasis, DOCX styles, slide titles); sections are the next level; a file with no
 * chapters is one module. Wrapped lines are joined into paragraphs (end-of-line hyphenation fixed), bullets and numbered
 * items kept as list items, and every paragraph keeps its source page.
 */
import type { DocumentStructure } from '../db/schema/index.js';
import type { CleanResult, Line } from './clean.js';
import { VERSUS } from './clean.js';
import { BULLET, endsSentence, NUMBERED, pageOf, phraseKey, sourceOf, wordCount } from './text.js';
import { PACK_LIMITS, type SourceRef } from './types.js';

export type Para = { kind: 'text' | 'bullet' | 'numbered' | 'heading'; text: string; number: number | null; source: SourceRef };
export type RawSection = { title: string | null; source: SourceRef; paras: Para[] };
/** `recap`: the paragraphs of the module's recap pages ("Let's Recap!", "Summary", "Resumen"…), not a section. */
export type RawModule = { title: string; source: SourceRef; sections: RawSection[]; recap: Para[] };
export type Structured = { source: 'outline' | 'headings' | 'single'; modules: RawModule[] };

/** AP-STUDY-05: recap headings; their pages feed the module's key points instead of being a section. */
const RECAP_TITLE = /^(?:let'?s recap|recap|summary|in summary|resumen|en resumen)[\s!.:]*$/i;

const NOT_A_CHAPTER =
  /^(?:cover|title page|copyright|preface|foreword|acknowledg|about (?:the|this)|who is|dedication|contents|table of contents|references|bibliography|index|glossary of abbreviations|portada|cr[eé]ditos|prefacio|pr[oó]logo|agradecimientos|dedicatoria|acerca de|[ií]ndice|contenidos?|referencias|bibliograf[ií]a)\b/i;

/** Outline level-1 entries that look like chapters (not the cover, contents, preface or back matter). */
export function outlineChapters(structure: DocumentStructure | null): DocumentStructure['outline'] {
  const top = (structure?.outline ?? []).filter((entry) => entry.level === 1 && !NOT_A_CHAPTER.test(entry.title.trim()));
  return top.length >= 2 ? top : [];
}

type Start = { level: 1 | 2; title: string; consumes: boolean; source: SourceRef };

/** The line on `page` that carries `title` (same words, or one starting with the other). */
function findTitleLine(lines: Line[], byPage: Map<number, number[]>, page: number, title: string, after: number): number | null {
  const key = phraseKey(title);
  for (const index of byPage.get(page) ?? []) {
    if (index < after) continue;
    const own = phraseKey(lines[index]!.text);
    if (!own) continue;
    if (own === key || (own.length >= 3 && key.startsWith(own) && lines[index]!.heading) || (key.length >= 3 && own.startsWith(key) && wordCount(lines[index]!.text) <= 14)) return index;
  }
  return null;
}

function outlineStarts(clean: CleanResult, structure: DocumentStructure | null): Map<number, Start> | null {
  const chapters = outlineChapters(structure);
  if (!chapters.length) return null;
  const lines = clean.lines;
  const byPage = new Map<number, number[]>();
  lines.forEach((line, index) => {
    const page = pageOf(line.segment);
    if (page === null) return;
    const list = byPage.get(page) ?? [];
    list.push(index);
    byPage.set(page, list);
  });
  const firstOnOrAfter = (page: number) => {
    for (let index = 0; index < lines.length; index += 1) if ((pageOf(lines[index]!.segment) ?? 0) >= page) return index;
    return null;
  };
  const outline = structure!.outline;
  const starts = new Map<number, Start>();
  let cursor = 0;
  let found = 0;
  for (let position = 0; position < outline.length; position += 1) {
    const entry = outline[position]!;
    if (entry.level > 2) continue;
    const chapter = entry.level === 1 && chapters.includes(entry);
    if (entry.level === 1 && !chapter) continue;
    // Level-2 entries only under a chapter.
    if (entry.level === 2 && !found) continue;
    const matched = findTitleLine(lines, byPage, entry.page, entry.title, cursor);
    const index = matched ?? firstOnOrAfter(entry.page);
    if (index === null || index < cursor) continue;
    if (entry.level === 1) found += 1;
    const existing = starts.get(index);
    if (existing && existing.level <= entry.level) continue;
    starts.set(index, { level: entry.level as 1 | 2, title: matched !== null ? lines[index]!.text : entry.title, consumes: matched !== null, source: sourceOf(lines[index]!.segment) });
    cursor = matched !== null ? index + 1 : index;
  }
  return found >= 2 ? starts : null;
}

/** Whether `next` continues the paragraph that ends with line `previous`. */
function continues(previous: string, next: string): boolean {
  if (BULLET.test(next) || NUMBERED.test(next)) return false;
  // AP-STUDY-06: a word broken at a line-end hyphen continues on the next line.
  if (/\p{L}-$/u.test(previous)) return true;
  if (/:$/.test(previous) || VERSUS.test(previous)) return false;
  if (/^\p{Ll}/u.test(next)) return true;
  return !endsSentence(previous) && wordCount(previous) >= 8;
}

/** Joins wrapped lines: "proce-" + "dure" → "procedure"; (AP-STUDY-06) "General-" + "Purpose" → "General-Purpose". */
const join = (text: string, next: string) =>
  /\p{L}-$/u.test(text) && /^\p{Ll}/u.test(next) ? `${text.slice(0, -1)}${next}` : /\p{L}-$/u.test(text) && /^\p{Lu}/u.test(next) ? `${text}${next}` : `${text} ${next}`;

export function structureDocument(clean: CleanResult, structure: DocumentStructure | null, title: string): Structured {
  const lines = clean.lines;
  const outline = outlineStarts(clean, structure);
  const modulesHaveOutlineSections = new Set<number>();
  if (outline) {
    let current = -1;
    for (const [index, start] of [...outline].sort((a, b) => a[0] - b[0])) {
      if (start.level === 1) current = index;
      else if (current >= 0) modulesHaveOutlineSections.add(current);
    }
  }
  const hasChapters = !!outline || lines.some((line) => line.heading === 1);
  const source: Structured['source'] = outline ? 'outline' : hasChapters ? 'headings' : 'single';

  const modules: RawModule[] = [];
  let module: RawModule | null = null;
  let section: RawSection | null = null;
  /** While inside a recap page: its paragraphs go to the module's recap list. */
  let recap: { paras: Para[] } | null = null;
  let lastLine = '';
  let currentModuleStart = -1;
  const ensureModule = (line: Line) => {
    if (!module) {
      module = { title: title || 'Document', source: sourceOf(line.segment), sections: [], recap: [] };
      modules.push(module);
    }
    return module;
  };
  const ensureSection = (line: Line): { paras: Para[] } => {
    const owner = ensureModule(line);
    if (recap) return recap;
    if (!section) {
      section = { title: null, source: sourceOf(line.segment), paras: [] };
      owner.sections.push(section);
    }
    return section;
  };

  lines.forEach((line, index) => {
    let level: 0 | 1 | 2 | 3 = line.heading;
    let headingTitle = line.text;
    let consumes = true;
    if (outline) {
      const start = outline.get(index);
      if (start) {
        level = start.level;
        headingTitle = start.title;
        consumes = start.consumes;
        if (level === 1) currentModuleStart = index;
      } else if (line.heading) {
        // Inside an outline module: headings are sections unless the outline lists the sections itself.
        level = modulesHaveOutlineSections.has(currentModuleStart) ? 3 : line.heading === 3 ? 3 : 2;
      }
    } else if (source === 'single' && level === 1) level = 2;

    if (level === 1) {
      module = { title: headingTitle, source: sourceOf(line.segment), sections: [], recap: [] };
      modules.push(module);
      section = null;
      recap = null;
    } else if (level === 2 && RECAP_TITLE.test(headingTitle.trim())) {
      // AP-STUDY-05: a recap page is not a section; its bullets feed the module's key points.
      recap = { paras: ensureModule(line).recap };
      section = null;
    } else if (level === 2 && section?.title && !recap && phraseKey(section.title) === phraseKey(headingTitle)) {
      // AP-STUDY-05: the same title on consecutive pages ("Why are they important?") is one section.
    } else if (level === 2) {
      recap = null;
      section = { title: headingTitle, source: sourceOf(line.segment), paras: [] };
      ensureModule(line).sections.push(section);
    } else if (level === 3 && recap) {
      lastLine = '';
      return;
    } else if (level === 3) {
      ensureSection(line).paras.push({ kind: 'heading', text: line.text, number: null, source: sourceOf(line.segment) });
      lastLine = '';
      return;
    }
    if (level && consumes) {
      lastLine = '';
      return;
    }
    const target = ensureSection(line);
    const previous = target.paras[target.paras.length - 1];
    const bullet = BULLET.exec(line.text);
    const numbered = NUMBERED.exec(line.text);
    if (previous && previous.kind !== 'heading' && lastLine && continues(lastLine, line.text)) {
      previous.text = join(previous.text, line.text);
    } else if (bullet) {
      target.paras.push({ kind: 'bullet', text: line.text.slice(bullet[0].length), number: null, source: sourceOf(line.segment) });
    } else if (numbered) {
      target.paras.push({ kind: 'numbered', text: line.text.slice(numbered[0].length), number: Number(numbered[1]), source: sourceOf(line.segment) });
    } else {
      target.paras.push({ kind: 'text', text: line.text, number: null, source: sourceOf(line.segment) });
    }
    lastLine = line.text;
  });

  // Drop empty sections and modules, then apply the caps by merging neighbours (never dropping text).
  const nonEmpty = modules
    .map((entry) => ({ ...entry, sections: entry.sections.filter((part) => part.paras.some((para) => para.kind !== 'heading')) }))
    .filter((entry) => entry.sections.length);
  const merged = mergeGroups(nonEmpty, PACK_LIMITS.maxModules, (group) => ({
    title: group[0]!.title,
    source: group[0]!.source,
    sections: group.flatMap((entry, position) =>
      entry.sections.map((part, index) => (position > 0 && index === 0 && part.title === null ? { ...part, title: entry.title } : part)),
    ),
    recap: group.flatMap((entry) => entry.recap),
  }));
  return {
    source,
    modules: merged.map((entry) => ({
      ...entry,
      sections: mergeGroups(entry.sections, PACK_LIMITS.maxSectionsPerModule, (group) => ({
        title: group[0]!.title ?? group.find((part) => part.title)?.title ?? null,
        source: group[0]!.source,
        paras: group.flatMap((part, position) => [
          ...(position > 0 && part.title ? [{ kind: 'heading' as const, text: part.title, number: null, source: part.source }] : []),
          ...part.paras,
        ]),
      })),
    })),
  };
}

/** At most `max` items: when there are more, neighbours are merged into exactly `max` evenly sized groups. */
function mergeGroups<T>(items: T[], max: number, merge: (group: T[]) => T): T[] {
  if (items.length <= max) return items;
  const out: T[] = [];
  for (let group = 0; group < max; group += 1) {
    const slice = items.slice(Math.floor((group * items.length) / max), Math.floor(((group + 1) * items.length) / max));
    out.push(slice.length === 1 ? slice[0]! : merge(slice));
  }
  return out;
}
