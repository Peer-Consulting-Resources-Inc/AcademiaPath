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
    // AP-REBUILD-01 C1/B: a table of the page; without a row of column names its header is empty.
    if (para.kind === 'table') {
      const rows = para.rows ?? [];
      out.push(para.header ? { kind: 'table', header: rows[0]!, rows: rows.slice(1), source: para.source } : { kind: 'table', header: [], rows, source: para.source });
      index += 1;
      continue;
    }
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

/**
 * AP-STUDY-06: transition lines ("In the next chapter…", "You now know…"), never key points or takeaways (EN/ES).
 * AP-STUDY-07B (1.3.0): recap and takeaway lines that start "Let's …" ("Vamos a …", "Veamos …") are transitions too.
 */
const TRANSITION_LINE =
  /^(?:let'?s|let us|vamos a|veamos|in the (?:next|following) (?:chapter|section|part|module|lesson|unit)|in this (?:chapter|section|part|module|lesson|unit)|you (?:now|have now) (?:know|understand|learned|learnt)|you have (?:learned|learnt|seen|covered)|you've (?:learned|learnt|seen)|now you (?:know|understand)|en (?:el|la) (?:pr[oó]xim[oa]|siguiente) (?:cap[ií]tulo|secci[oó]n|parte|m[oó]dulo|lecci[oó]n|unidad)|en (?:este|esta) (?:cap[ií]tulo|secci[oó]n|parte|m[oó]dulo|lecci[oó]n|unidad)|ahora (?:ya )?(?:sabes|conoces|entiendes)|ya (?:sabes|conoces)|has aprendido)\b/i;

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
    !startsWithPronoun(record.text) &&
    !TRANSITION_LINE.test(record.text)
  );
}

/** AP-STUDY-05: a recap bullet fit to be a key point (recap bullets often have no full stop). */
function recapCandidate(text: string): boolean {
  const count = wordCount(text);
  return count >= 4 && count <= 40 && /^[\p{Lu}"\d]/u.test(text) && !isQuestion(text) && !startsWithPronoun(text) && !EXAMPLE_START.test(text) && !TRANSITION_LINE.test(text);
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
const RELATIVE = String.raw`(?:that|which|who|whose|where|used|designed|built|made)`;
const PLURAL_PHRASE = String.raw`(?:(?!(?:in|on|at|by|for|to|from|with|into)\s)[\p{L}'-]+(?<!ed)\s+){0,3}[\p{L}'-]+s`;
const DEFINITION_PATTERNS: RegExp[] = [
  new RegExp(String.raw`^(?:(?:an?|the)\s+)?(.+?)\s+${ABBR}${ADVERB}(?:is|are)\s+((?:an?|the|one|any)\s+.+)$`, 'i'),
  new RegExp(String.raw`^(?:(?:an?|the)\s+)?(.+?)\s+${ABBR}${ADVERB}(?:refers to|can refer to|means|is defined as|can be defined as|is described as|involves|indicates|is about|are about)\s+(.+)$`, 'i'),
  // Plural "Outliers are values that…": no article, a plural noun, then a relative clause or "used/designed…"; or
  // (AP-STUDY-06) "General-purpose AI models are AI systems that…": a noun phrase of up to four words (no participle,
  // no preposition) whose plural noun is followed directly by the relative word.
  new RegExp(
    String.raw`^(?:the\s+)?(.+?s)\s+${ABBR}${ADVERB}are\s+((?:\p{L}+s\s+(?:.+\s)?${RELATIVE}|${PLURAL_PHRASE}\s+${RELATIVE})\s.+)$`,
    'iu',
  ),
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

/**
 * AP-STUDY-06: definitions that are a superlative judgement ("The best-known example of…", "One of education's most
 * critical challenges").
 */
const JUDGEMENT = String.raw`(?:best|worst|greatest|finest|well-known|most\s+(?:important|critical|famous|popular|common|significant|influential|powerful|promising|exciting|successful|useful|valuable|widely)|mejor|peor|m[aá]s\s+(?:importante|cr[ií]tic[oa]|famos[oa]|popular|conocid[oa]|influyente|com[uú]n|valios[oa]|[uú]til))`;
const SUPERLATIVE_JUDGEMENT = new RegExp(
  String.raw`^(?:(?:the|el|la|los|las)\s+${JUDGEMENT}\b|(?:one|uno|una)\s+(?:of|de)\s+(?:(?:the|los|las)\s+|[\p{L}'’]+(?:'s|’s)\s+)?${JUDGEMENT}\b)`,
  'iu',
);
/** AP-STUDY-06: a short definition that still defines: "a sub-discipline of artificial intelligence" (4–5 words). */
const SHORT_STRONG = /^(?:an?|the|un|una|el|la)\s+[\p{L}-]+\s+(?:of|de|del)\s+\S/iu;
/** AP-STUDY-06: a definition is rejected only when its first word, as written, points back ("This shows…"). */
const POINTS_BACK = /^(?:This|That|These|Those|It|Its|They|Them|He|She|Esto|Este|Esta|Estos|Estas|Eso|Ese|Esa|Esos|Esas|Ellos|Ellas)\b/;
/** AP-STUDY-06: leading connectors, stripped from every definition ("However, …", "Sin embargo, …"). */
const LEADING_CONNECTOR = /^(?:however|so|also|thus|therefore|then|in addition|moreover|furthermore|in fact|sin embargo|entonces|adem[aá]s|asimismo|por (?:lo )?tanto|as[ií] que|de hecho|tambi[eé]n),\s+/i;
export const stripConnector = (text: string) => text.trim().replace(LEADING_CONNECTOR, '');
/** AP-STUDY-06: a previous sentence that cannot define what the next names: a transition, or one addressing the reader. */
const TRANSITION_START =
  /^(?:to do (?:this|that|so)|for (?:example|instance)|however|so|then|also|therefore|thus|you|your|let'?s|let us|imagine|para (?:ello|eso|hacer esto)|por ejemplo|sin embargo|as[ií] que|entonces|luego|tambi[eé]n|adem[aá]s|por (?:lo )?tanto|t[uú]|tus?|usted(?:es)?|vamos|imagina)\b/i;
/** Words naming a kind of thing ("This technique…", "This type of attack…"): a demonstrative subject that can point to the previous sentence. */
const CATEGORY = new Set(
  'technique method process approach practice type kind form sort examination analysis step task effect phenomenon problem attack situation idea concept tool field procedure strategy behaviour behavior error habit comparison split check review test way tecnica metodo proceso enfoque practica tipo clase forma examen analisis paso tarea efecto fenomeno problema ataque situacion idea concepto herramienta campo procedimiento estrategia comportamiento error habito comparacion separacion revision prueba'.split(' '),
);
const DEMONSTRATIVE = new Set('this that these those such este esta estos estas ese esa esos esas'.split(' '));
const SMALL_WORDS = new Set('a an the of for and or to in on at by with from as is are de del la las el los y o en con para por un una al'.split(' '));

/** AP-STUDY-06: a title of a work used as a term: 4+ words, every word but small linking words capitalised. */
function workTitle(term: string): boolean {
  const list = term.trim().split(/\s+/);
  return list.length >= 4 && /^\p{Lu}/u.test(list[0]!) && list.every((word) => /^\p{Lu}/u.test(word) || SMALL_WORDS.has(word.toLowerCase()));
}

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
  // AP-STUDY-06: two concepts joined ("Artificial intelligence and robotics") are not one term.
  if (/\s(?:and|y|e|&)\s/i.test(term)) return false;
  return term.replace(/\P{L}/gu, '').length >= 3;
}

/**
 * A definition of 6–40 words (AP-STUDY-06: or a short "a <noun> of …" of 4–5) that defines: not one whose first word
 * points back, not an evaluation or a superlative judgement, not a run of labels and colons. Leading connectors are
 * ignored.
 */
export const validDefinition = (definition: string) => {
  const text = stripConnector(definition);
  const count = wordCount(text);
  if ((count < PACK_LIMITS.definitionWords[0] && !(count >= 4 && SHORT_STRONG.test(text))) || count > PACK_LIMITS.definitionWords[1]) return false;
  if (POINTS_BACK.test(text) || EVALUATIVE.test(text) || SUPERLATIVE_JUDGEMENT.test(text)) return false;
  return (text.match(/:/g)?.length ?? 0) < 2 && (text.match(LABEL_IN_TEXT)?.length ?? 0) < 2;
};

// ---------------------------------------------------------------------------------------------------------------
// AP-STUDY-06: acronyms, checked by initials

const ACRONYM = /^[A-Z][A-Za-z0-9&]{1,9}$/;
/** An acronym: 2–10 characters, at least two capitals ("CNN", "IoT", "RLHF", "IA"). */
export const isAcronym = (text: string) => ACRONYM.test(text) && (text.match(/[A-Z]/g)?.length ?? 0) >= 2;

/**
 * Whether the letters of `acronym` are the initials of the words of `longForm`, in order. Small linking words (of,
 * from, de…) may be skipped or give their initial; a word in capitals gives all its letters ("AI"); the parts of a
 * hyphenated word after the first may be skipped. A plural "s" ("LLMs") is ignored.
 */
export function initialsMatch(acronym: string, longForm: string): boolean {
  const letters = fold(acronym.replace(/(?<=[A-Z])s$/, '').replace(/[^A-Za-z]/g, ''));
  const tokens = longForm
    .trim()
    .split(/\s+/)
    .flatMap((word) => word.split('-').filter(Boolean).map((part, index) => ({ text: part, optional: index > 0 || SMALL_WORDS.has(fold(part)), caps: /^[A-Z]{2,}$/.test(part) })));
  if (letters.length < 2 || tokens.length < 2 || tokens.length > 10 || !tokens.every((token) => /^\p{L}+$/u.test(token.text))) return false;
  if (fold(tokens[0]!.text)[0] !== letters[0]) return false;
  const seen = new Map<string, boolean>();
  const match = (i: number, j: number): boolean => {
    if (j === tokens.length) return i === letters.length;
    const key = `${i}:${j}`;
    if (seen.has(key)) return seen.get(key)!;
    const token = tokens[j]!;
    const own = fold(token.text);
    const result =
      (token.caps && letters.startsWith(own, i) && match(i + own.length, j + 1)) || (own[0] === letters[i] && match(i + 1, j + 1)) || (token.optional && match(i, j + 1));
    seen.set(key, result);
    return result;
  };
  return match(0, 0);
}

const LEADING_ARTICLE = /^(?:the|a|an|el|la|los|las|un|una)\s+/i;
const longFormOf = (text: string) => text.trim().replace(LEADING_ARTICLE, '').replace(/[.,;:]+$/, '');

/**
 * Acronyms a sentence defines: "long form (ABC)", "ABC (long form)", "ABC stands for long form", "ABC, which stands for
 * long form", "ABC son las siglas de…"; only when the letters match the long form's initials.
 */
export function acronymsOf(sentence: string): Array<{ acronym: string; longForm: string }> {
  const out: Array<{ acronym: string; longForm: string }> = [];
  const push = (acronym: string, longForm: string) => {
    const words = wordCount(longForm);
    if (isAcronym(acronym) && words >= 2 && words <= 10 && initialsMatch(acronym, longForm) && !out.some((entry) => entry.acronym === acronym)) out.push({ acronym, longForm });
  };
  // "long form (ABC)": the shortest run of words before the brackets whose initials match.
  for (const match of sentence.matchAll(/\(([A-Z][A-Za-z0-9&]{1,9})\)/g)) {
    const before = sentence.slice(0, match.index).trimEnd().split(/\s+/);
    const words: string[] = [];
    for (let index = before.length - 1; index >= 0 && words.length < 10; index -= 1) {
      const word = before[index]!;
      if (/[,;:.!?]$/.test(word)) break;
      words.unshift(word);
    }
    for (let size = 2; size <= words.length; size += 1) {
      const candidate = words.slice(words.length - size);
      if (SMALL_WORDS.has(fold(candidate[0]!)) || !initialsMatch(match[1]!, candidate.join(' '))) continue;
      push(match[1]!, candidate.join(' '));
      break;
    }
  }
  // "ABC (long form)".
  for (const match of sentence.matchAll(/\b([A-Z][A-Za-z0-9&]{1,9})\s+\(([^()]{3,80})\)/g)) push(match[1]!, longFormOf(match[2]!));
  // "ABC stands for …", "ABC, which stands for …", "ABC son las siglas de …".
  const stands = /\b([A-Z][A-Za-z0-9&]{1,9}),?\s+(?:which\s+)?(?:stands\s+for|son\s+las\s+siglas\s+de|es\s+la\s+sigla\s+de)\s+([^,.;:()]+)/i.exec(sentence);
  if (stands) push(stands[1]!, longFormOf(stands[2]!));
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// AP-STUDY-06: more definition shapes

const SHAPE_ARTICLE = String.raw`(?:(?:an?|the|el|la|los|las|un|una)\s+)?`;
const ALSO_KNOWN = new RegExp(String.raw`^${SHAPE_ARTICLE}(.+?),\s+(?:also known as|also called|tambi[eé]n conocid[oa]s? como|tambi[eé]n llamad[oa]s?)\s+${SHAPE_ARTICLE}(.+?),\s+(.+)$`, 'i');
const MEANING = new RegExp(String.raw`^${SHAPE_ARTICLE}(.+?),\s+meaning\s+(.+?)(?:,\s+.+)?$`, 'i');
const WHICH_IS = [
  new RegExp(String.raw`^${SHAPE_ARTICLE}(.+?),\s+which\s+(?:is|are)\s+((?:an?|the)\s+.+?)(?:,\s+.+)?$`, 'i'),
  new RegExp(String.raw`^${SHAPE_ARTICLE}(.+?),\s+que\s+(?:es|son)\s+((?:un|una|unos|unas|el|la|los|las)\s+.+?)(?:,\s+.+)?$`, 'i'),
];
const KIND_KNOWN_AS =
  /^(?:an?|the|una?|el|la)\s+(?:technology|technique|tool|method|approach|process|system|program|practice|model|device|tecnolog[ií]a|t[eé]cnica|herramienta|m[eé]todo|proceso|sistema|programa|pr[aá]ctica|modelo|dispositivo)\s+(?:known as|called|conocid[oa] como|llamad[oa])\s+(.+)$/i;
const VERBS = new Set(
  'uses lets helps makes allows creates turns takes gives combines converts produces generates learns works finds predicts imitates copies reads writes detects recognises recognizes translates answers sorts groups checks measures compares tracks stores sends collects builds trains can could will may is are was were has have usa utiliza permite imita ayuda crea genera convierte combina produce aprende predice analiza detecta busca compara revisa mide lee escribe traduce responde agrupa guarda envia recoge construye entrena puede es son tiene'.split(' '),
);

/**
 * AP-STUDY-07B (1.3.0): the last noun phrase of a clause, for "X, which is a Y": the words after its last article,
 * determiner or preposition ("Others are operated using an API" gives "API"; "of"/"de" stay inside the phrase).
 */
const PHRASE_BREAK = new Set(
  'a an the this that these those its their our your his her my some any each every is are was were be been being use uses used using operate operates operated operating with by via through for to into onto on in at from as than con por para mediante usando sin en un una unos unas el la los las lo este esta estos estas ese esa esos esas su sus nuestro nuestra es son usa usan utiliza utilizan desde hacia entre'.split(' '),
);
export function lastNounPhrase(clause: string): string {
  const list = clause.trim().split(/\s+/);
  let start = 0;
  list.forEach((word, index) => {
    if (index < list.length - 1 && PHRASE_BREAK.has(fold(word.replace(/[^\p{L}'-]/gu, '')))) start = index + 1;
  });
  return list.slice(start).join(' ');
}

/**
 * AP-STUDY-06 definition shapes: "X, also known as Y, …" (one term with both names), "X, meaning Y", "X, which is a
 * Y" / "X, que es un Y", and "A technology/technique/tool known as X <verb> …" (the rest of that sentence).
 */
export function shapeDefinitionOf(sentence: string): { term: string; alias: string | null; definition: string } | null {
  if (!endsSentence(sentence) || EXAMPLE_START.test(sentence) || REASON_WHY.test(stripConnector(sentence))) return null;
  const text = stripConnector(sentence);
  const accept = (term: string, alias: string | null, definition: string) =>
    validTerm(term.trim()) && (alias === null || validTerm(alias.trim())) && validDefinition(definition) ? { term: term.trim(), alias: alias?.trim() ?? null, definition: definition.trim() } : null;
  const also = ALSO_KNOWN.exec(text);
  if (also) {
    const rest = also[3]!.trim();
    const copula = /^(?:is|are|es|son)\s+((?:an?|the|un|una|el|la|los|las)\s+.+)$/i.exec(rest);
    return accept(also[1]!, also[2]!, copula ? copula[1]! : rest);
  }
  const kind = KIND_KNOWN_AS.exec(text.replace(/[.!…]$/, ''));
  if (kind) {
    const words = kind[1]!.split(/\s+/);
    for (let size = 1; size <= Math.min(4, words.length - 1); size += 1) {
      if (!VERBS.has(fold(words[size]!))) continue;
      return accept(words.slice(0, size).join(' '), null, `${words.slice(size).join(' ')}.`);
    }
    return null;
  }
  const meaning = MEANING.exec(text);
  if (meaning) return accept(meaning[1]!, null, meaning[2]!);
  for (const pattern of WHICH_IS) {
    const which = pattern.exec(text);
    // AP-STUDY-07B: the term is the last noun phrase before ", which is" ("… using an API, which is a tool" gives "API").
    if (which) return accept(lastNounPhrase(which[1]!), null, which[2]!);
  }
  return null;
}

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

/** The kind of a key term: a person's name, a label, an acronym or a concept (distractors are always the answer's kind). */
export function termKind(term: string, vocabulary: Set<string> | null): 'name' | 'label' | 'acronym' | 'concept' {
  const bare = term.replace(/\s*\([^)]*\)$/, '').trim();
  if (LABEL_TERM.test(bare)) return 'label';
  if (isAcronym(bare)) return 'acronym';
  return vocabulary && isPersonName(bare, vocabulary) ? 'name' : 'concept';
}

/** "Name: definition" entries of a list: at least two, and at least half of its items (one may be a plain remark). */
function namedItems(items: readonly string[]): Array<{ title: string; text: string }> {
  const pairs = items.map(termColon).filter((pair) => pair !== null);
  return pairs.length >= 2 && pairs.length * 2 >= items.length ? pairs : [];
}

/** What follows "Name:" as a definition: all of it or, when it goes on for too long, the first sentences that define. */
function leadingDefinition(text: string): string {
  if (wordCount(text) <= PACK_LIMITS.definitionWords[1]) return text;
  let out = '';
  for (const sentence of sentences(text)) {
    out = out ? `${out} ${sentence}` : sentence;
    if (wordCount(out) >= PACK_LIMITS.definitionWords[0]) break;
  }
  return out;
}

type TermDraft = Omit<KeyTerm, 'id' | 'excluded' | 'edited'> & { bare: string };

/** AP-STUDY-07B (1.3.0): "The reason why X is …" explains, it never defines ("La razón por la que …"). */
const REASON_WHY = /^(?:(?:the|one|a)\s+)?(?:main\s+)?reasons?\s+(?:why|that|for which)\b|^(?:la|una)\s+(?:principal\s+)?raz[oó]n\s+(?:por\s+(?:la|el)\s+(?:que|cual)|de\s+que)\b|^el\s+motivo\s+por\s+el\s+(?:que|cual)\b/i;

/** A definition sentence ("X is a…", "X refers to…", "X es un…", "X se define como…") as a term, or null. */
export function definitionOf(sentence: string): { term: string; abbreviation: string | null; definition: string } | null {
  if (!endsSentence(sentence) || EXAMPLE_START.test(sentence) || REASON_WHY.test(stripConnector(sentence))) return null;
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
  // AP-STUDY-06: "… refer to X as Y" (X describes, Y names).
  /^.+?\s+(?:refer|refers|referred)\s+to\s+(.+?)\s+as\s+(.+)$/i,
  /^(.+?),?\s+(?:is|are|was|were)\s+(?:also\s+|often\s+|commonly\s+|sometimes\s+)?(?:known as|called|referred to as|termed)\s+(.+)$/i,
  /^(.+?),?\s+(?:se\s+(?:le\s+)?(?:conoce|conocen)\s+como|se\s+denomina(?:n)?|se\s+llama(?:n)?)\s+(.+)$/i,
  /^(.+?),?\s+(?:known as|called|referred to as)\s+(.+)$/i,
  /^(.+?),?\s+(?:llamad[oa]s?|conocid[oa]s?\s+como|denominad[oa]s?)\s+(.+)$/i,
];
const TERM_END = /\s*[,;:(]\s*|\s+(?:which|that|who|where|because|and|or|que|y|o|porque|para)\s+/i;

/**
 * AP-STUDY-06: whether the previous sentence can define what `subject` names: a demonstrative subject naming a kind of
 * thing ("This technique", "This type of attack") points to it; otherwise it must mention the subject's noun ("The
 * pieces are called stones" needs a previous sentence about pieces).
 */
function aboutSubject(subject: string, previous: string): boolean {
  const list = subject.split(/\s+/).map((word) => fold(word.replace(/[^\p{L}'-]/gu, '')));
  if (DEMONSTRATIVE.has(list[0]!) && list.slice(1).some((word) => CATEGORY.has(word))) return true;
  const head = list.filter((word) => word && !SMALL_WORDS.has(word) && !DEMONSTRATIVE.has(word)).pop();
  if (!head) return false;
  const stem = (word: string) => word.replace(/(?:es|s)$/, '');
  return [...significant(previous)].some((word) => stem(word) === stem(head));
}

/**
 * AP-STUDY-07B (1.3.0): what comes before "called X" / "known as X" may open with a transition ("To do this, …") and
 * first-person phrasing ("we will use …", "usaremos …"): neither defines anything, so both are dropped.
 */
const LEAD_TRANSITION =
  /^(?:to do (?:this|that|so)|to (?:solve|fix|handle|achieve|avoid) (?:this|that|it)|for this(?: (?:purpose|reason|task))?|in this case|in (?:this|that) way|para (?:ello|eso|esto|hacer esto|lograrlo|resolverlo)|en este caso|de esta (?:forma|manera)),\s+/i;
const FIRST_PERSON =
  /^(?:(?:we|i|let'?s|let us)\s+(?:(?:will|can|could|might|should|must|would|are going to|am going to|need to|want to|'ll)\s+)?(?:use|employ|build|train|apply|need|choose|pick|try|create|add|have|get|introduce)|(?:usaremos|usamos|utilizamos|utilizaremos|empleamos|emplearemos|necesitamos|creamos|crearemos|introducimos|vamos\s+a\s+(?:usar|utilizar|emplear|crear)|podemos\s+(?:usar|utilizar|emplear)))\s+/i;
export function stripLeadIn(subject: string): string {
  let text = subject.trim();
  for (let round = 0; round < 2; round += 1) text = text.replace(LEAD_TRANSITION, '').replace(FIRST_PERSON, '').trim();
  return text;
}

export function reverseDefinitionOf(sentence: string, previous: string | null): { term: string; definition: string; quote: string } | null {
  if (!endsSentence(sentence) || isQuestion(sentence) || EXAMPLE_START.test(sentence)) return null;
  for (const pattern of REVERSE_PATTERNS) {
    const match = pattern.exec(stripConnector(sentence).replace(/[.!…]["')\]]?$/, ''));
    if (!match) continue;
    const term = match[2]!.split(TERM_END)[0]!.replace(LEADING_ARTICLE, '').trim();
    // AP-STUDY-06: a title of a work ("a guide called Clear Data For Busy Teams") is not a term.
    if (!validTerm(term) || workTitle(term)) return null;
    const written = stripConnector(match[1]!.trim().replace(/,$/, ''));
    const subject = stripLeadIn(written);
    // AP-STUDY-07B: once the transition and first-person phrasing are gone, what is left must still define the term.
    if (subject !== written) {
      const definition = `${capitalize(subject)}.`;
      return subject && !startsWithPronoun(subject) && validDefinition(definition) ? { term, definition, quote: sentence } : null;
    }
    if (wordCount(subject) >= 4 && !startsWithPronoun(subject)) {
      const definition = `${capitalize(subject)}.`;
      return validDefinition(definition) ? { term, definition, quote: sentence } : null;
    }
    // AP-STUDY-06: the previous sentence (same page: the caller passes null otherwise) only when it is not a transition,
    // does not address the reader and is about the subject.
    if (!previous || TRANSITION_START.test(previous) || EXAMPLE_START.test(previous) || !endsSentence(previous) || isQuestion(previous)) return null;
    if (startsWithPronoun(previous) || !validDefinition(previous) || !aboutSubject(subject, previous)) return null;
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
    // Glossary lines, term cards and lists of "Term: definition".
    const paragraphPair = (at: number) => {
      const block = section.blocks[at];
      return block?.kind === 'paragraph' ? termColon(block.text) : null;
    };
    for (const [index, block] of section.blocks.entries()) {
      const own = paragraphPair(index);
      const pairs =
        block.kind === 'cards'
          ? block.items
          : block.kind === 'bullets'
            ? glossary
              ? block.items.map(termColon).filter((pair) => pair !== null)
              : namedItems(block.items)
            : block.kind === 'table'
              ? // Names in a column of their own, each with its colon.
                namedItems([block.header, ...block.rows].filter((row) => row.length).map((row) => (row.length === 2 && row[0]!.endsWith(':') ? row.join(' ') : '')))
              : own && (glossary || paragraphPair(index - 1) || paragraphPair(index + 1))
                ? [own]
                : [];
      for (const { title, text } of pairs) {
        const pair = { title, text: leadingDefinition(text) };
        if (!validTerm(pair.title) || !validDefinition(pair.text) || imperativeHeading(pair.title, pair.text)) continue;
        add({ term: capitalize(pair.title), bare: pair.title, definition: capitalize(stripConnector(pair.text)), quote: `${pair.title}: ${pair.text}`, source: block.source, sectionId: section.id, example: null, glossary: true });
      }
    }
    // Definition sentences in running text (and, AP-STUDY-05, reverse ones: "… is known as X"), with an example from
    // the next two sentences.
    section.records.forEach((record, index) => {
      const example = section.records.slice(index + 1, index + 3).find((next) => EXAMPLE_START.test(next.text));
      const shared = { source: record.source, sectionId: section.id, example: example ? { text: example.text, source: example.source } : null, glossary: false };
      const found = definitionOf(stripConnector(record.text));
      // AP-STUDY-06: acronyms whose letters match the initials of their long form ("convolutional neural network (CNN)").
      for (const { acronym, longForm } of acronymsOf(record.text)) {
        if (found?.abbreviation === acronym || found?.term === acronym) continue;
        add({ ...shared, example: null, term: acronym, bare: acronym, definition: capitalize(longForm), quote: record.text });
      }
      if (found) {
        add({ ...shared, term: capitalize(found.term) + (found.abbreviation ? ` (${found.abbreviation})` : ''), bare: found.term, definition: capitalize(found.definition), quote: record.text });
        return;
      }
      const shaped = shapeDefinitionOf(record.text);
      if (shaped) {
        add({ ...shared, term: capitalize(shaped.term) + (shaped.alias ? ` (${shaped.alias})` : ''), bare: shaped.term, definition: capitalize(shaped.definition), quote: record.text });
        return;
      }
      // The previous sentence counts only on the same page.
      const before = section.records[index - 1];
      const reverse = reverseDefinitionOf(record.text, before && before.source.page === record.source.page ? before.text : null);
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
    if (term.glossary || isAcronym(bareOf(term.term))) continue;
    const cloze = blankOut(term.quote, bareOf(term.term));
    const alias = /\(([^)]+)\)$/.exec(term.term)?.[1];
    if (cloze.count === 1 && !(alias && containsPhrase(cloze.text, alias))) drafts.push({ ...base, kind: 'cloze', termId: term.id, front: cloze.text, back: term.term, source: term.source });
  }
  for (const term of terms) {
    if (!term.example) continue;
    drafts.push({ ...base, kind: 'example', termId: term.id, front: blankOut(term.example.text, bareOf(term.term)).text, back: term.term, source: term.example.source });
  }
  for (const term of terms) drafts.push({ ...base, kind: 'definition', termId: term.id, front: term.definition, back: term.term, source: term.source });
  return drafts.slice(0, PACK_LIMITS.maxFlashcardsPerModule).map((draft, index) => ({ ...draft, id: `${moduleId}-fc${index + 1}` }));
}

// ---------------------------------------------------------------------------------------------------------------
// AP-STUDY-07B (1.3.0): key terms are about the module

/** What a named thing of an anecdote is: a show, a game, a product, a brand (EN/ES, folded). */
const NAMED_THING = new Set(
  'show shows series programme program game games videogame movie film product products app application brand company book novel band song album platform website channel podcast toy character franchise sitcom programa serie juego juegos videojuego pelicula producto aplicacion marca empresa libro novela banda cancion album plataforma sitio canal personaje'.split(' '),
);

/**
 * A proper noun: every significant word capitalised (never an acronym), and either a word the document never writes in
 * lowercase or a definition that says it is a show, a game, a product or similar. One word needs both.
 */
export function properNounTerm(bare: string, definition: string, vocabulary: Set<string>): boolean {
  if (isAcronym(bare)) return false;
  const words = bare.trim().split(/\s+/).filter((word) => !SMALL_WORDS.has(word.toLowerCase()));
  if (!words.length || !words.every((word) => /^\p{Lu}/u.test(word))) return false;
  const head = definition
    .replace(/^(?:an?|the|un|una|el|la)\s+/i, '')
    .split(/\s+/)
    .slice(0, 3)
    .map((word) => fold(word.replace(/[^\p{L}]/gu, '')));
  const namedThing = head.some((word) => NAMED_THING.has(word));
  const unknown = words.some((word) => !vocabulary.has(fold(word)));
  return words.length >= 2 ? unknown || namedThing : unknown && namedThing;
}

/** How often `phrase` appears in the texts (whole words, any case). */
export const mentionCount = (texts: string[], phrase: string) => texts.reduce((sum, text) => sum + blankOut(text, phrase).count, 0);

/**
 * AP-STUDY-07B (1.3.0): a definition of a proper noun the module mentions only once (a TV show or a game in an
 * anecdote) is not about the module: neither a key term nor a key point.
 */
export function offTopicTerm(term: { bare: string; definition: string; glossary: boolean }, moduleTexts: string[], vocabulary: Set<string>): boolean {
  return !term.glossary && properNounTerm(term.bare, term.definition, vocabulary) && mentionCount(moduleTexts, term.bare) <= 1;
}

