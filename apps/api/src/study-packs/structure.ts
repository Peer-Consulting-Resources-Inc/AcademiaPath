/**
 * AP-STUDY-01 step C (structure): modules from the PDF outline (level 1) when it has at least two chapters, otherwise
 * from headings (numbering, font size, emphasis, DOCX styles, slide titles); sections are the next level; a file with no
 * chapters is one module. Wrapped lines are joined into paragraphs (end-of-line hyphenation fixed), bullets and numbered
 * items kept as list items, and every paragraph keeps its source page.
 */
import type { DocumentStructure } from '../db/schema/index.js';
import type { CleanResult, Line } from './clean.js';
import { isTitleFragment, VERSUS } from './clean.js';
import { BULLET, endsSentence, NUMBERED, pageOf, phraseKey, sourceOf, wordCount } from './text.js';
import { PACK_LIMITS, type SourceRef } from './types.js';

/** A `table` has its `rows` (the first one names the columns when `header` is set); `text` is all of its words. */
export type Para = { kind: 'text' | 'bullet' | 'numbered' | 'heading' | 'table'; text: string; number: number | null; source: SourceRef; rows?: string[][]; header?: boolean };
export type RawSection = { title: string | null; source: SourceRef; paras: Para[] };
/** `recap`: the paragraphs of the module's recap pages ("Let's Recap!", "Summary", "Resumen"…), not a section. */
export type RawModule = { title: string; source: SourceRef; sections: RawSection[]; recap: Para[] };
export type Structured = { source: 'outline' | 'headings' | 'single'; modules: RawModule[] };

/** AP-STUDY-05: recap headings; their pages feed the module's key points instead of being a section. */
const RECAP_TITLE = /^(?:let'?s recap|recap|summary|in summary|resumen|en resumen)[\s!.:]*$/i;

const NOT_A_CHAPTER =
  /^(?:cover|title page|copyright|preface|foreword|acknowledg|about (?:the|this)|who is|dedication|contents|table of contents|references|bibliography|index|glossary of abbreviations|portada|cr[eé]ditos|prefacio|pr[oó]logo|agradecimientos|dedicatoria|acerca de|[ií]ndice|contenidos?|referencias|bibliograf[ií]a)\b/i;

/**
 * AP-REBUILD-01 C1: bookmarks that only number a slide or a page ("Número de diapositiva 77", "Slide 12", "Page 5"), as
 * PowerPoint writes one per slide. They name nothing.
 */
const GENERIC_BOOKMARK =
  /^(?:(?:n[uú]mero de |n\.?[º°] de )?(?:diapositiva|l[aá]mina|hoja)|(?:slide|page|sheet)(?: number| no\.?)?|p[aá]gina|p[aá]g\.?|p\.)?\s*[#:.-]?\s*\d{1,4}(?:\s*(?:of|de|\/)\s*\d{1,4})?\s*[:.-]?$|^(?:untitled(?: slide)?|sin t[ií]tulo|(?:blank|empty) slide|diapositiva (?:vac[ií]a|en blanco)|slide|diapositiva|page|p[aá]gina)$/i;
/** "Slide 12: Supervised learning": the slide's own title follows its number. */
const NUMBERED_BOOKMARK = /^(?:slide|diapositiva|page|p[aá]gina)\s+\d{1,4}\s*[:.–—-]\s*(?=\S*\p{L})/iu;
export const isGenericBookmark = (title: string) => GENERIC_BOOKMARK.test(title.trim());
/** With generic bookmarks in a file, at least this many real chapters must remain for its outline to be used. */
const MIN_REAL_CHAPTERS = 3;

/**
 * The file's bookmarks that name something: generic ones left out, "Slide 12:" taken off the others, and a title repeated
 * by the next bookmarks (one per slide) kept once. Empty when only a few real ones remain among generic ones: the
 * headings of the text then give the structure.
 */
export function realOutline(structure: DocumentStructure | null): DocumentStructure['outline'] {
  const all = structure?.outline ?? [];
  const real: DocumentStructure['outline'] = [];
  for (const entry of all) {
    const title = entry.title.trim().replace(NUMBERED_BOOKMARK, '');
    if (isGenericBookmark(title)) continue;
    const previous = real[real.length - 1];
    if (previous?.level === entry.level && phraseKey(previous.title) === phraseKey(title)) continue;
    real.push(title === entry.title ? entry : { ...entry, title });
  }
  const generic = all.some((entry) => isGenericBookmark(entry.title));
  return generic && real.filter((entry) => entry.level === 1).length < MIN_REAL_CHAPTERS ? [] : real;
}

/** Outline level-1 entries that look like chapters (not the cover, contents, preface or back matter). */
export function outlineChapters(structure: DocumentStructure | null): DocumentStructure['outline'] {
  const top = realOutline(structure).filter((entry) => entry.level === 1 && !NOT_A_CHAPTER.test(entry.title.trim()));
  return top.length >= 2 ? top : [];
}

/** `lines`: how many text lines the title takes (0 when the text does not show it). */
type Start = { level: 1 | 2; title: string; lines: number; source: SourceRef };

/** How many lines from `index` on make up `key` together: 1 when the line has it all, 0 when the title breaks off. */
function linesOfTitle(lines: Line[], index: number, key: string): number {
  let text = phraseKey(lines[index]!.text);
  let count = 1;
  while (text !== key && key.startsWith(text)) {
    const next = lines[index + count];
    if (!next || next.segment !== lines[index]!.segment || !key.startsWith(`${text} ${phraseKey(next.text)}`)) return 0;
    text = `${text} ${phraseKey(next.text)}`;
    count += 1;
  }
  return count;
}

/** The line on `page` that carries `title` (same words, one starting with the other, or a title wrapped over lines). */
function findTitleLine(lines: Line[], byPage: Map<number, number[]>, page: number, title: string, after: number): number | null {
  const key = phraseKey(title);
  for (const index of byPage.get(page) ?? []) {
    if (index < after || lines[index]!.table) continue;
    const own = phraseKey(lines[index]!.text);
    if (!own) continue;
    if (own === key || (own.length >= 3 && key.startsWith(own) && (lines[index]!.heading || linesOfTitle(lines, index, key) > 1)) || (key.length >= 3 && own.startsWith(key) && wordCount(lines[index]!.text) <= 14)) return index;
  }
  return null;
}

function outlineStarts(clean: CleanResult, structure: DocumentStructure | null): Map<number, Start> | null {
  const chapterKeys = new Set(outlineChapters(structure).map((entry) => `${entry.page}:${entry.title}`));
  if (!chapterKeys.size) return null;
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
  const outline = realOutline(structure);
  const starts = new Map<number, Start>();
  let cursor = 0;
  let found = 0;
  for (let position = 0; position < outline.length; position += 1) {
    const entry = outline[position]!;
    if (entry.level > 2) continue;
    const chapter = entry.level === 1 && chapterKeys.has(`${entry.page}:${entry.title}`);
    if (entry.level === 1 && !chapter) continue;
    // Level-2 entries only under a chapter.
    if (entry.level === 2 && !found) continue;
    const matched = findTitleLine(lines, byPage, entry.page, entry.title, cursor);
    const index = matched ?? firstOnOrAfter(entry.page);
    if (index === null || index < cursor) continue;
    if (entry.level === 1) found += 1;
    const existing = starts.get(index);
    if (existing && existing.level <= entry.level) continue;
    // AP-REBUILD-01 C1: a title wrapped in the text is the bookmark's whole title, and its other lines go with it.
    const key = phraseKey(entry.title);
    const taken = matched !== null ? Math.max(1, linesOfTitle(lines, index, key)) : 0;
    const whole = matched !== null && phraseKey(lines[index]!.text).length >= key.length;
    starts.set(index, { level: entry.level as 1 | 2, title: whole ? lines[index]!.text : entry.title, lines: taken, source: sourceOf(lines[index]!.segment) });
    cursor = index + taken;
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
  /** Lines still to skip: the rest of a title that wraps in the text. */
  let skip = 0;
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
    if (skip > 0 && !outline?.has(index)) {
      skip -= 1;
      return;
    }
    skip = 0;
    let level: 0 | 1 | 2 | 3 = line.heading;
    let headingTitle = line.text;
    let consumes = true;
    if (outline) {
      const start = outline.get(index);
      if (start) {
        level = start.level;
        headingTitle = start.title;
        consumes = start.lines > 0;
        skip = Math.max(0, start.lines - 1);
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
    if (line.block) {
      // AP-REBUILD-01B: the PDF reader's blocks are whole paragraphs, list items and tables already.
      target.paras.push({ ...line.block, text: line.text, source: sourceOf(line.segment) });
      lastLine = '';
      return;
    }
    const previous = target.paras[target.paras.length - 1];
    if (line.table) {
      const { rows, header, reliable } = line.table;
      const next: Para = { kind: 'table', text: line.text, number: null, source: sourceOf(line.segment), rows, header };
      // A table that goes on over the page, with its column names printed again or not at all.
      const goesOn = reliable && previous?.kind === 'table' && previous.rows![0]!.length > 1 && previous.rows![0]!.length === rows[0]!.length && next.source.segmentIndex > previous.source.segmentIndex;
      const again = goesOn && header && phraseKey(rows[0]!.join(' ')) === phraseKey(previous!.rows![0]!.join(' '));
      if (goesOn && (again || !header)) Object.assign(previous!, { text: `${previous!.text}\n${line.text}`, rows: [...previous!.rows!, ...rows.slice(again ? 1 : 0)] });
      else target.paras.push(next);
      lastLine = '';
      return;
    }
    const bullet = BULLET.exec(line.text);
    const numbered = NUMBERED.exec(line.text);
    if (previous && previous.kind !== 'heading' && previous.kind !== 'table' && lastLine && continues(lastLine, line.text)) {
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
  const titles = modules.flatMap((entry) => [entry.title, ...entry.sections.flatMap((part) => part.title ?? [])]).map(phraseKey);
  const nonEmpty = modules
    .map((entry) => ({ ...entry, sections: entry.sections.filter((part) => part.paras.some((para) => para.kind !== 'heading') && !isLabelOnly(part, titles)) }))
    .filter((entry) => entry.sections.length);
  const joined = (group: RawModule[], name = group[0]!.title): RawModule => ({
    title: name,
    source: group[0]!.source,
    sections: group.flatMap((entry, position) =>
      entry.sections.map((part, index) => ((position > 0 || name !== entry.title) && index === 0 && part.title === null ? { ...part, title: entry.title } : part)),
    ),
    recap: group.flatMap((entry) => entry.recap),
  });
  const readable = mergeTiny(nonEmpty, title, joined);
  const merged = mergeGroups(readable, PACK_LIMITS.maxModules, (group) => joined(group));
  /** The text before a module's first section title has the module's own title. */
  const named = (sections: RawSection[], name: string) => sections.map((part, index) => (index === 0 && !part.title ? { ...part, title: name } : part));
  return {
    source: nonEmpty.length > 1 && readable.length === 1 ? 'single' : source,
    modules: merged.map((entry) => ({
      ...entry,
      sections: named(mergeGroups(entry.sections, PACK_LIMITS.maxSectionsPerModule, (group) => ({
        title: group[0]!.title ?? group.find((part) => part.title)?.title ?? null,
        source: group[0]!.source,
        paras: group.flatMap((part, position) => [
          ...(position > 0 && part.title ? [{ kind: 'heading' as const, text: part.title, number: null, source: part.source }] : []),
          ...part.paras,
        ]),
      })), entry.title),
    })),
  };
}

const CHAPTER_START = /^(?:(?:module|m[oó]dulo|chapter|cap[ií]tulo|unit|unidad|lesson|lecci[oó]n|part|parte|tema)\s+)?(?:\d{1,3}|[ivxlc]{1,5})\b/i;
/**
 * AP-REBUILD-01 C1: a section whose whole text is a chapter's number or a piece of a heading ("9. Discover the
 * Fundamentals of") says nothing: a chapter label printed on a page of its own, or a heading cut by the page layout.
 */
export function isLabelOnly(section: Pick<RawSection, 'paras'>, titles: readonly string[] = []): boolean {
  const texts = section.paras.filter((para) => para.kind !== 'heading');
  if (!texts.length || texts.length > 2 || texts.some((para) => para.kind === 'table')) return false;
  const text = texts.map((para) => (para.number !== null ? `${para.number}. ${para.text}` : para.text)).join(' ').trim();
  if (wordCount(text) > 14 || endsSentence(text)) return false;
  const key = phraseKey(text);
  return !/\p{L}{2}/u.test(text) || isTitleFragment(text) || (CHAPTER_START.test(text) && texts.length === 1) || titles.some((title) => title.startsWith(key));
}

/**
 * AP-REBUILD-01 C1: one document that yields many tiny modules (one per slide) becomes few real ones: neighbours are
 * joined until a module has enough to read, and a short document is one module with the document's own name. A document
 * whose modules are mostly long enough keeps them all.
 */
const TINY = { from: 6, words: 150, target: 1500 } as const;
function mergeTiny(modules: RawModule[], title: string, joined: (group: RawModule[], name?: string) => RawModule): RawModule[] {
  const size = (entry: RawModule) => entry.sections.reduce((sum, part) => sum + part.paras.reduce((words, para) => words + wordCount(para.text), 0), 0);
  const sizes = modules.map(size);
  if (modules.length < TINY.from || sizes.filter((words) => words < TINY.words).length * 2 <= modules.length) return modules;
  const groups: RawModule[][] = [];
  let words: number = TINY.target;
  modules.forEach((entry, index) => {
    if (words >= TINY.target) {
      groups.push([]);
      words = 0;
    }
    groups[groups.length - 1]!.push(entry);
    words += sizes[index]!;
  });
  // A short rest belongs to the module before it.
  if (groups.length > 1 && words < TINY.target / 2) groups[groups.length - 2]!.push(...groups.pop()!);
  return groups.length === 1 ? [joined(groups[0]!, title || modules[0]!.title)] : groups.map((group) => joined(group));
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
