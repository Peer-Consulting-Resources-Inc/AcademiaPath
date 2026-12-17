/**
 * AP-STUDY-01 step D (content): smart blocks (only when the structure is clearly there), reading cards of at most 120
 * words, extractive key points ranked within their module or section, key terms from definition patterns (EN/ES) and
 * flashcards. Every text is a sentence or phrase of the document; nothing is paraphrased.
 */
import type { Para } from './structure.js';
import { VERSUS } from './clean.js';
import { capitalize, containsPhrase, endsSentence, fold, isStopword, overlapRatio, phraseKey, sentences, significant, wordCount } from './text.js';
import { PACK_LIMITS, type Block, type Flashcard, type KeyTerm, type ReadingCard, type SourceRef, type TextItem } from './types.js';

type BlockDraft = Block extends infer B ? (B extends { id: string } ? Omit<B, 'id'> : never) : never;

/** "Term: description" (term 1–6 words, description at least 3 words). */
const TERM_COLON = /^([^:]{2,60}?):\s+(\S.*)$/;
export function termColon(text: string): { title: string; text: string } | null {
  const match = TERM_COLON.exec(text);
  if (!match) return null;
  const title = match[1]!.trim();
  const body = match[2]!.trim();
  if (wordCount(title) > 6 || /[.!?]$/.test(title) || !/^\p{L}/u.test(title) || wordCount(body) < 3) return null;
  return { title, text: body };
}

const cellsOf = (text: string) => (text.includes('|') ? text.split('|').map((cell) => cell.trim()).filter(Boolean) : []);

function blockWords(block: BlockDraft): number {
  switch (block.kind) {
    case 'paragraph':
    case 'heading':
      return wordCount(block.text);
    case 'bullets':
    case 'steps':
      return block.items.reduce((sum, item) => sum + wordCount(item), 0);
    case 'cards':
    case 'comparison':
      return block.items.reduce((sum, item) => sum + wordCount(item.title) + wordCount(item.text), 0);
    case 'table':
      return [block.header, ...block.rows].flat().reduce((sum, cell) => sum + wordCount(cell), 0);
  }
}

/** Long paragraphs are split at sentence boundaries into parts of at most `PACK_LIMITS.cardWords` words. */
function splitLong(text: string): string[] {
  if (wordCount(text) <= PACK_LIMITS.cardWords) return [text];
  const parts: string[] = [];
  let current = '';
  for (const sentence of sentences(text)) {
    if (current && wordCount(current) + wordCount(sentence) > PACK_LIMITS.cardWords) {
      parts.push(current);
      current = sentence;
    } else current = current ? `${current} ${sentence}` : sentence;
  }
  if (current) parts.push(current);
  return parts;
}

/** Paragraphs of a section into blocks: tables, comparisons, steps, term cards, bullet lists, headings, paragraphs. */
export function buildBlocks(paras: Para[]): BlockDraft[] {
  const out: BlockDraft[] = [];
  for (let index = 0; index < paras.length; ) {
    const para = paras[index]!;
    // Pipe-separated rows with the same number of cells.
    const cells = para.kind === 'text' ? cellsOf(para.text) : [];
    if (cells.length >= 2) {
      const rows = [cells];
      let next = index + 1;
      while (next < paras.length && paras[next]!.kind === 'text' && cellsOf(paras[next]!.text).length === cells.length) rows.push(cellsOf(paras[next++]!.text));
      if (rows.length >= 2) {
        out.push({ kind: 'table', header: rows[0]!, rows: rows.slice(1), source: para.source });
        index = next;
        continue;
      }
    }
    // "A vs B" followed by a paragraph about A and one about B.
    const versus = para.kind === 'text' && !endsSentence(para.text) ? VERSUS.exec(para.text) : null;
    const first = paras[index + 1];
    const second = paras[index + 2];
    if (versus && first?.kind === 'text' && second?.kind === 'text' && containsPhrase(first.text, versus[1]!) && containsPhrase(second.text, versus[2]!)) {
      out.push({ kind: 'comparison', items: [{ title: versus[1]!.trim(), text: first.text }, { title: versus[2]!.trim(), text: second.text }], source: para.source });
      index += 3;
      continue;
    }
    // Numbered steps 1, 2, 3…
    if (para.kind === 'numbered' && para.number === 1) {
      const items = [para.text];
      let next = index + 1;
      while (next < paras.length && paras[next]!.kind === 'numbered' && paras[next]!.number === items.length + 1) items.push(paras[next++]!.text);
      if (items.length >= 2) {
        out.push({ kind: 'steps', items, source: para.source });
        index = next;
        continue;
      }
    }
    // Bullet lists, as term cards when every item is "Term: description" (2–6 items).
    if (para.kind === 'bullet') {
      const items = [para.text];
      let next = index + 1;
      while (next < paras.length && paras[next]!.kind === 'bullet') items.push(paras[next++]!.text);
      const pairs = items.map(termColon);
      if (items.length >= 2 && items.length <= 6 && pairs.every(Boolean)) out.push({ kind: 'cards', items: pairs as Array<{ title: string; text: string }>, source: para.source });
      else out.push({ kind: 'bullets', items, source: para.source });
      index = next;
      continue;
    }
    // Consecutive "Term: description" paragraphs (2–6) as term cards.
    if (para.kind === 'text' && termColon(para.text)) {
      let next = index + 1;
      while (next < paras.length && paras[next]!.kind === 'text' && termColon(paras[next]!.text)) next += 1;
      const count = next - index;
      if (count >= 2 && count <= 6) out.push({ kind: 'cards', items: paras.slice(index, next).map((entry) => termColon(entry.text)!), source: para.source });
      // A longer run (a glossary page) stays as plain paragraphs.
      else for (const entry of paras.slice(index, next)) out.push({ kind: 'paragraph', text: entry.text, source: entry.source });
      index = next;
      continue;
    }
    if (para.kind === 'heading') out.push({ kind: 'heading', text: para.text, source: para.source });
    else {
      const text = para.kind === 'numbered' ? `${para.number}. ${para.text}` : para.text;
      for (const part of splitLong(text)) out.push({ kind: 'paragraph', text: part, source: para.source });
    }
    index += 1;
  }
  return out;
}

/** Blocks with ids, grouped into reading cards of at most 120 words (a longer single block is its own card). */
export function readingCards(drafts: BlockDraft[], sectionId: string): { cards: ReadingCard[]; blocks: Block[]; words: number } {
  const cards: ReadingCard[] = [];
  const blocks: Block[] = [];
  let current: ReadingCard | null = null;
  let total = 0;
  drafts.forEach((draft, index) => {
    const block = { ...draft, id: `${sectionId}b${index + 1}` } as Block;
    blocks.push(block);
    const words = blockWords(draft);
    total += words;
    // A heading starts a new card; a card never exceeds the word limit unless one block alone does.
    if (!current || (current.blocks.length && (current.words + words > PACK_LIMITS.cardWords || draft.kind === 'heading'))) {
      current = { id: `${sectionId}c${cards.length + 1}`, words: 0, blocks: [] };
      cards.push(current);
    }
    current.blocks.push(block);
    current.words += words;
  });
  return { cards, blocks, words: total };
}

// ---------------------------------------------------------------------------------------------------------------
// Sentences, key points

export type SentenceRecord = { text: string; source: SourceRef; sectionId: string; order: number; first: boolean; terms: Set<string> };

const EXAMPLE_START = /^(?:e\.g\.|for example|for instance|por ejemplo|p\. ?ej\.|ej\.)[,:]?\s+/i;

/** Readable sentences of a section's blocks, in order (paragraphs, list items, card and comparison texts). */
export function sentenceRecords(blocks: Block[], sectionId: string, start: number): SentenceRecord[] {
  const out: SentenceRecord[] = [];
  const push = (text: string, source: SourceRef) => {
    for (const sentence of sentences(text)) {
      out.push({ text: sentence, source, sectionId, order: start + out.length, first: out.length === 0, terms: significant(sentence) });
    }
  };
  for (const block of blocks) {
    if (block.kind === 'paragraph') push(block.text, block.source);
    else if (block.kind === 'bullets') for (const item of block.items) push(item, block.source);
    else if (block.kind === 'cards' || block.kind === 'comparison') for (const item of block.items) push(item.text, block.source);
  }
  return out;
}

/** AP-STUDY-05: pronouns and demonstratives that point back to an earlier sentence (EN/ES). */
const POINTING_BACK = new Set('they these this it its that those he she them ellos ellas estos estas esto este esta eso ese esa esos esas'.split(' '));

/** Whether a text starts with a pronoun or demonstrative that points back ("They…", "These…", "Esto…"); "IT" is not one. */
export function startsWithPronoun(text: string): boolean {
  const first = text.trim().split(/\s+/)[0]?.replace(/[^\p{L}]/gu, '') ?? '';
  return !/^\p{Lu}{2,}$/u.test(first) && POINTING_BACK.has(fold(first));
}

const isQuestion = (text: string) => /\?["')\]]?$/.test(text.trim()) || /^¿/.test(text.trim());

/** A sentence fit to stand alone as a key point: complete, 6–40 words, not an example, a fragment, a question or a back-reference. */
function keyPointCandidate(record: SentenceRecord): boolean {
  const count = wordCount(record.text);
  return (
    count >= 6 &&
    count <= 40 &&
    endsSentence(record.text) &&
    /^[\p{Lu}¿¡"\d]/u.test(record.text) &&
    !EXAMPLE_START.test(record.text) &&
    record.terms.size >= 2 &&
    !isQuestion(record.text) &&
    !startsWithPronoun(record.text)
  );
}

/** AP-STUDY-05: a recap bullet fit to be a key point (recap bullets often have no full stop). */
function recapCandidate(text: string): boolean {
  const count = wordCount(text);
  return count >= 4 && count <= 40 && /^[\p{Lu}"\d]/u.test(text) && !isQuestion(text) && !startsWithPronoun(text) && !EXAMPLE_START.test(text);
}

/** Sentence records of a module's recap paragraphs (bullets and text), in order. */
export function recapRecords(paras: Para[], start: number): SentenceRecord[] {
  const out: SentenceRecord[] = [];
  for (const para of paras) {
    if (para.kind === 'heading') continue;
    for (const sentence of sentences(para.text)) {
      if (!recapCandidate(sentence)) continue;
      out.push({ text: sentence, source: para.source, sectionId: '', order: start + out.length, first: false, terms: significant(sentence) });
    }
  }
  return out;
}

/** Whether a record may be a key point (exported for the module's priority picks). */
export const isKeyPointCandidate = (record: SentenceRecord) => keyPointCandidate(record);

/**
 * Ranks sentences by how central their words are within `scope` (term frequency, lightly normalised by length). A
 * sentence repeated in the scope is boilerplate, so its score is divided by its number of occurrences.
 */
export function scorer(scope: SentenceRecord[], boosted: Set<string>): (record: SentenceRecord) => number {
  const frequency = new Map<string, number>();
  const repeats = new Map<string, number>();
  for (const record of scope) {
    for (const term of record.terms) frequency.set(term, (frequency.get(term) ?? 0) + 1);
    repeats.set(fold(record.text), (repeats.get(fold(record.text)) ?? 0) + 1);
  }
  return (record) => {
    let total = 0;
    for (const term of record.terms) total += frequency.get(term) ?? 0;
    let score = total / Math.sqrt(record.terms.size + 1) / (repeats.get(fold(record.text)) ?? 1) ** 2;
    if (boosted.has(record.text)) score *= 1.25;
    if (record.first) score *= 1.1;
    return score;
  };
}

/** Up to `count` distinct sentences, best first, returned in document order. */
export function pickSentences(records: SentenceRecord[], count: number, score: (record: SentenceRecord) => number, exclude: Set<string> = new Set()): SentenceRecord[] {
  const ranked = records.filter((record) => keyPointCandidate(record) && !exclude.has(fold(record.text))).sort((a, b) => score(b) - score(a) || a.order - b.order);
  const picked: SentenceRecord[] = [];
  for (const record of ranked) {
    if (picked.length >= count) break;
    if (picked.some((other) => fold(other.text) === fold(record.text) || overlapRatio(other.terms, record.terms) >= 0.5)) continue;
    picked.push(record);
  }
  return picked.sort((a, b) => a.order - b.order);
}

export const toItem = (record: SentenceRecord, id: string): TextItem => ({ id, text: record.text, source: record.source, excluded: false, edited: false });

export const candidatesOf = (records: SentenceRecord[]) => records.filter(keyPointCandidate).length;

// ---------------------------------------------------------------------------------------------------------------
// Key terms

const ABBR = String.raw`(?:\(([A-Z][A-Za-z0-9&]{1,9})\)\s+)?`;
/** AP-STUDY-05: an adverb between the term and its verb is not part of the term ("The cloud simply means…"). */
const ADVERB = String.raw`(?:(?:simply|just|basically|actually|really|essentially|simplemente|b[aá]sicamente|realmente)\s+)?`;
const PLURAL_DEFINITION = 2;
const DEFINITION_PATTERNS: RegExp[] = [
  new RegExp(String.raw`^(?:(?:an?|the)\s+)?(.+?)\s+${ABBR}${ADVERB}(?:is|are)\s+((?:an?|the|one|any)\s+.+)$`, 'i'),
  new RegExp(String.raw`^(?:(?:an?|the)\s+)?(.+?)\s+${ABBR}${ADVERB}(?:refers to|can refer to|means|is defined as|can be defined as|is described as|involves|indicates|is about|are about)\s+(.+)$`, 'i'),
  // Plural "Outliers are values that…": no article, a plural noun, then a relative clause or "used/designed…".
  new RegExp(String.raw`^(?:the\s+)?(.+?s)\s+${ABBR}${ADVERB}are\s+(\p{L}+s\s+(?:.+\s)?(?:that|which|who|whose|where|used|designed|built|made)\s.+)$`, 'iu'),
  new RegExp(String.raw`^(?:(?:el|la|los|las|un|una)\s+)?(.+?)\s+${ABBR}${ADVERB}(?:es|son)\s+((?:un|una|unos|unas|el|la|los|las|lo)\s+.+)$`, 'i'),
  new RegExp(String.raw`^(?:(?:el|la|los|las|un|una)\s+)?(.+?)\s+${ABBR}${ADVERB}(?:se define como|se refiere al?|puede referirse al?|consiste en|significa|implica)\s+(.+)$`, 'i'),
];
/** First words of a plural "are …" definition that are not plural nouns. */
const NOT_PLURAL_NOUN = new Set('always also perhaps various numerous previous obvious serious famous dangerous less unless thus plus across its this his yes us'.split(' '));
const NOT_A_TERM_START = new Set(
  'this that these those it its they them there here he she we you i which what who whom one each every all some many most such both either neither another other any no none several few following above below esto este esta estos estas ese esa eso esos esas ello ellos ellas el ella que cual quien todo todos toda todas cada otro otra otros otras alguno alguna algunos algunas ninguno ninguna varios varias primero segundo siguiente'.split(' ').map(fold),
);
const GLOSSARY_TITLE = /\b(?:glossary|glosario|key terms|t[eé]rminos clave|definitions|definiciones|vocabulary|vocabulario|terminology|terminolog[ií]a)\b/i;

/** AP-STUDY-05: labels ("Step 4", "Step n-3", "Figure 2"), never key terms. */
const LABEL_TERM =
  /^(?:step|paso|stage|etapa|phase|fase|part|parte|slide|diapositiva|figure|figura|fig\.?|table|tabla|item|module|m[oó]dulo|unit|unidad|chapter|cap[ií]tulo|lesson|lecci[oó]n|section|secci[oó]n|level|nivel|week|semana|day|d[ií]a|option|opci[oó]n)\s+(?:\d+|[ivx]+|[a-z])(?:\s*[-+]\s*\d+)?$/i;
const LABEL_IN_TEXT = /\b(?:step|paso|stage|etapa|phase|fase)\s+(?:\d+|[a-z])(?:\s*[-+]\s*\d+)?\b/gi;
/** AP-STUDY-05: one-word terms too generic to study. */
const GENERIC_TERMS = new Set(
  'result results example examples goal goals answer answers idea ideas option options thing things note notes tip tips summary overview introduction conclusion question questions objective objectives purpose ejemplo ejemplos resultado resultados objetivo objetivos meta metas respuesta respuestas idea ideas opcion opciones cosa cosas nota notas resumen introduccion conclusion pregunta preguntas proposito'.split(' '),
);
/** AP-STUDY-05: verbs that start imperative bullet headings ("Define the goal: …"), EN/ES. */
const IMPERATIVES = new Set(
  'define provide design evaluate collect clean explore deploy identify check make use create build choose select apply review test train prepare gather analyse analyze compare write read plan set start keep remember consider ensure avoid follow ask find take try learn share monitor measure document list describe explain run open click go add remove fix plot definir proporciona disena evalua recolecta recopila limpia explora despliega identifica revisa haz usa utiliza crea construye elige selecciona aplica prueba entrena prepara reune analiza compara escribe lee planifica asegura evita sigue pregunta busca toma comparte mide describe explica abre agrega elimina'.split(' '),
);
const IMPERATIVE_OBJECT = new Set('the a an your our their all each every data it them this these el la los las un una tu tus sus su cada todos todas los datos'.split(' '));
/**
 * AP-STUDY-05: definitions that only evaluate ("An important consideration…", "A major research topic…", "One of the
 * oldest…"). "One of the outer bands that…" classifies, so "one of" only counts with a superlative or evaluative word.
 */
const EVALUATIVE_WORD =
  String.raw`(?:important|major|significant|key|crucial|critical|essential|vital|notable|remarkable|interesting|popular|growing|importante|gran|principal|clave|esencial|fundamental|significativ[oa]|destacad[oa])`;
const EVALUATIVE = new RegExp(
  String.raw`^(?:(?:an?|the|un|una|el|la)\s+)?(?:(?:very|most|really|muy|m[aá]s)\s+)?${EVALUATIVE_WORD}\b|^(?:one|uno|una)\s+(?:of|de)\s+(?:the|los|las)\s+(?:most|best|worst|first|main|top|leading|m[aá]s|mejores|principales|primer[oa]s|${EVALUATIVE_WORD}|\p{L}{2,}est)\b`,
  'iu',
);

export const isGlossaryTitle = (title: string | null) => !!title && GLOSSARY_TITLE.test(title);

/** A term of 1–6 words that names something (not a pronoun, a clause, a number, a label or a generic word). */
export function validTerm(term: string): boolean {
  const list = term.split(/\s+/).filter(Boolean);
  if (list.length < 1 || list.length > PACK_LIMITS.termWords[1] || term.length > 60) return false;
  if (/[,;:!?"“”()[\]{}]/.test(term) || !/^\p{L}/u.test(term)) return false;
  const first = fold(list[0]!);
  const last = fold(list[list.length - 1]!);
  if (NOT_A_TERM_START.has(first) || isStopword(first) || isStopword(last)) return false;
  if (LABEL_TERM.test(term) || (list.length === 1 && GENERIC_TERMS.has(first))) return false;
  return term.replace(/\P{L}/gu, '').length >= 3;
}

/** A definition of 6–40 words that defines (not a back-reference, an evaluation, or a run of labels and colons). */
export const validDefinition = (definition: string) => {
  const count = wordCount(definition);
  if (count < PACK_LIMITS.definitionWords[0] || count > PACK_LIMITS.definitionWords[1]) return false;
  if (startsWithPronoun(definition) || EVALUATIVE.test(definition.trim())) return false;
  return (definition.match(/:/g)?.length ?? 0) < 2 && (definition.match(LABEL_IN_TEXT)?.length ?? 0) < 2;
};

/** AP-STUDY-05: words the document writes in lowercase somewhere (common nouns, verbs…), folded. */
export function lowercaseVocabulary(texts: Iterable<string>): Set<string> {
  const out = new Set<string>();
  for (const text of texts) for (const token of text.match(/[\p{L}'’-]+/gu) ?? []) if (/^\p{Ll}/u.test(token)) out.add(fold(token));
  return out;
}

/** AP-STUDY-05: a person's name: 2–3 capitalised words, none of which the document ever writes in lowercase. */
export function isPersonName(term: string, vocabulary: Set<string>): boolean {
  const list = term.trim().split(/\s+/);
  if (list.length < 2 || list.length > 3) return false;
  return list.every((word) => /^\p{Lu}(?:[\p{Ll}'’-]+|\.)$/u.test(word) && !vocabulary.has(fold(word)) && !isStopword(fold(word)));
}

/** AP-STUDY-05: a "Verb the object: …" bullet heading (Define the goal: …, Collect the data: …). */
function imperativeHeading(title: string, text: string): boolean {
  const list = title.trim().split(/\s+/).map(fold);
  if (!IMPERATIVES.has(list[0]!)) return false;
  const bodyFirst = fold(text.trim().split(/\s+/)[0] ?? '');
  return list.length === 1 || IMPERATIVE_OBJECT.has(list[1]!) || IMPERATIVES.has(bodyFirst);
}

/** The kind of a key term: a person's name, a label, or a concept (distractors are always the answer's kind). */
export function termKind(term: string, vocabulary: Set<string> | null): 'name' | 'label' | 'concept' {
  const bare = term.replace(/\s*\([^)]*\)$/, '').trim();
  if (LABEL_TERM.test(bare)) return 'label';
  return vocabulary && isPersonName(bare, vocabulary) ? 'name' : 'concept';
}

type TermDraft = Omit<KeyTerm, 'id' | 'excluded' | 'edited'> & { bare: string };

/** A definition sentence ("X is a…", "X refers to…", "X es un…", "X se define como…") as a term, or null. */
export function definitionOf(sentence: string): { term: string; abbreviation: string | null; definition: string } | null {
  if (!endsSentence(sentence) || EXAMPLE_START.test(sentence)) return null;
  for (const [index, pattern] of DEFINITION_PATTERNS.entries()) {
    const match = pattern.exec(sentence);
    if (!match) continue;
    const term = match[1]!.trim();
    // "X means that…" / "X indicates that…": the definition is what follows "that".
    const definition = match[3]!.trim().replace(/^(?:that|que)\s+/i, '');
    if (index === PLURAL_DEFINITION && NOT_PLURAL_NOUN.has(fold(definition.split(/\s+/)[0]!))) continue;
    if (validTerm(term) && validDefinition(definition)) return { term, abbreviation: match[2] ?? null, definition };
  }
  return null;
}

/**
 * AP-STUDY-05 reverse definitions: "… is known as X", "… is called X", "… a technique known as X", "… se conoce como X",
 * "… se denomina X", "… llamado X". The definition is the text before the marker, or, when that starts with a
 * pronoun or demonstrative ("This type of attack is known as…"), the previous sentence (then quoted with it).
 */
const REVERSE_PATTERNS = [
  /^(.+?),?\s+(?:is|are|was|were)\s+(?:also\s+|often\s+|commonly\s+|sometimes\s+)?(?:known as|called|referred to as|termed)\s+(.+)$/i,
  /^(.+?),?\s+(?:se\s+(?:le\s+)?(?:conoce|conocen)\s+como|se\s+denomina(?:n)?|se\s+llama(?:n)?)\s+(.+)$/i,
  /^(.+?),?\s+(?:known as|called|referred to as)\s+(.+)$/i,
  /^(.+?),?\s+(?:llamad[oa]s?|conocid[oa]s?\s+como|denominad[oa]s?)\s+(.+)$/i,
];
const TERM_END = /\s*[,;:(]\s*|\s+(?:which|that|who|where|because|and|or|que|y|o|porque|para)\s+/i;

export function reverseDefinitionOf(sentence: string, previous: string | null): { term: string; definition: string; quote: string } | null {
  if (!endsSentence(sentence) || isQuestion(sentence) || EXAMPLE_START.test(sentence)) return null;
  for (const pattern of REVERSE_PATTERNS) {
    const match = pattern.exec(sentence.replace(/[.!…]["')\]]?$/, ''));
    if (!match) continue;
    const term = match[2]!.split(TERM_END)[0]!.replace(/^(?:an?|the|un|una|el|la|los|las)\s+/i, '').trim();
    if (!validTerm(term)) return null;
    const subject = match[1]!.trim().replace(/,$/, '');
    if (wordCount(subject) >= 4 && !startsWithPronoun(subject)) {
      const definition = `${capitalize(subject)}.`;
      return validDefinition(definition) ? { term, definition, quote: sentence } : null;
    }
    if (!previous || !endsSentence(previous) || isQuestion(previous) || startsWithPronoun(previous) || !validDefinition(previous)) return null;
    return { term, definition: previous, quote: `${previous} ${sentence}` };
  }
  return null;
}

/**
 * Key terms of one module from its sections' blocks; duplicates removed (a glossary entry wins; then a definition
 * sentence that does not start with a pronoun; then the earliest). `vocabulary` (words the document writes in
 * lowercase) tells person names apart from concepts; by default it is taken from these sections.
 */
export function extractTerms(sections: Array<{ id: string; title: string | null; blocks: Block[]; records: SentenceRecord[] }>, vocabulary?: Set<string>): TermDraft[] {
  const lowercase = vocabulary ?? lowercaseVocabulary(sections.flatMap((section) => section.records.map((record) => record.text)));
  const found: TermDraft[] = [];
  const byKey = new Map<string, number>();
  const add = (draft: TermDraft) => {
    if (isPersonName(draft.bare, lowercase)) return;
    const key = phraseKey(draft.bare);
    const existing = byKey.get(key);
    const current = existing === undefined ? null : found[existing]!;
    if (existing === undefined) {
      byKey.set(key, found.length);
      found.push(draft);
    } else if (draft.glossary && !current!.glossary) {
      found[existing] = { ...draft, example: draft.example ?? current!.example };
    } else if (!draft.glossary && !current!.glossary && startsWithPronoun(current!.quote) && !startsWithPronoun(draft.quote)) {
      found[existing] = draft;
    }
  };
  for (const section of sections) {
    const glossary = isGlossaryTitle(section.title);
    // Glossary lines and term cards: "Term: definition".
    for (const block of section.blocks) {
      const pairs =
        block.kind === 'cards'
          ? block.items
          : glossary && block.kind === 'paragraph'
            ? [termColon(block.text)].filter((pair): pair is { title: string; text: string } => !!pair)
            : glossary && block.kind === 'bullets'
              ? block.items.map(termColon).filter((pair): pair is { title: string; text: string } => !!pair)
              : [];
      for (const pair of pairs) {
        if (!validTerm(pair.title) || !validDefinition(pair.text) || imperativeHeading(pair.title, pair.text)) continue;
        add({ term: capitalize(pair.title), bare: pair.title, definition: capitalize(pair.text), quote: `${pair.title}: ${pair.text}`, source: block.source, sectionId: section.id, example: null, glossary: true });
      }
    }
    // Definition sentences in running text (and, AP-STUDY-05, reverse ones: "… is known as X"), with an example from
    // the next two sentences.
    section.records.forEach((record, index) => {
      const example = section.records.slice(index + 1, index + 3).find((next) => EXAMPLE_START.test(next.text));
      const shared = { source: record.source, sectionId: section.id, example: example ? { text: example.text, source: example.source } : null, glossary: false };
      const found = definitionOf(record.text);
      if (found) {
        add({ ...shared, term: capitalize(found.term) + (found.abbreviation ? ` (${found.abbreviation})` : ''), bare: found.term, definition: capitalize(found.definition), quote: record.text });
        return;
      }
      const reverse = reverseDefinitionOf(record.text, section.records[index - 1]?.text ?? null);
      if (reverse) add({ ...shared, term: capitalize(reverse.term), bare: reverse.term, definition: reverse.definition, quote: reverse.quote });
    });
  }
  return found.slice(0, 40);
}

/** Replaces whole-word occurrences of `phrase` (case-insensitive) with a blank; returns the text and the count. */
export function blankOut(text: string, phrase: string): { text: string; count: number } {
  const escaped = phrase
    .trim()
    .split(/\s+/)
    .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('\\s+');
  if (!escaped) return { text, count: 0 };
  let count = 0;
  const out = text.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'giu'), () => {
    count += 1;
    return '_____';
  });
  return { text: out, count };
}

/** The term without a trailing "(ABC)" abbreviation, as it appears in running text. */
export const bareOf = (term: string) => term.replace(/\s*\([^)]*\)$/, '').trim();

/** Flashcards (at most 30 per module): term→definition, cloze, example, definition→term, in that priority. */
export function buildFlashcards(terms: KeyTerm[], moduleId: string): Flashcard[] {
  const drafts: Array<Omit<Flashcard, 'id'>> = [];
  const base = { excluded: false, edited: false };
  for (const term of terms) drafts.push({ ...base, kind: 'term', termId: term.id, front: term.term, back: term.definition, source: term.source });
  for (const term of terms) {
    if (term.glossary) continue;
    const cloze = blankOut(term.quote, bareOf(term.term));
    if (cloze.count === 1) drafts.push({ ...base, kind: 'cloze', termId: term.id, front: cloze.text, back: term.term, source: term.source });
  }
  for (const term of terms) {
    if (!term.example) continue;
    drafts.push({ ...base, kind: 'example', termId: term.id, front: blankOut(term.example.text, bareOf(term.term)).text, back: term.term, source: term.example.source });
  }
  for (const term of terms) drafts.push({ ...base, kind: 'definition', termId: term.id, front: term.definition, back: term.term, source: term.source });
  return drafts.slice(0, PACK_LIMITS.maxFlashcardsPerModule).map((draft, index) => ({ ...draft, id: `${moduleId}-fc${index + 1}` }));
}
