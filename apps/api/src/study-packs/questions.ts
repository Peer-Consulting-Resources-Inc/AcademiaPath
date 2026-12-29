/**
 * AP-STUDY-01 step E (MCQ quality gates). Three question kinds, all backed by a quoted sentence and its page: which term
 * matches this definition, which definition matches this term, which term completes this sentence (cloze). Exactly four
 * options and one correct; distractors are other key terms (or their definitions) from the same module, else the same
 * pack, else (AP-REBUILD-01 C1) the course's other modules, of similar length and the same form, never the answer's synonym, abbreviation or substring, never named in the
 * stem, and (AP-STUDY-05) always the answer's kind: never a person's name or a label when the answer is a concept. No
 * "all/none of the above", no negative or trick wording. Every option has an explanation: the correct one
 * quotes its source; a wrong one gives that option's own definition. A question that fails a gate is dropped and
 * counted; nothing is padded. Correct positions are balanced across A–D with a seeded order.
 */
import { bareOf, blankOut, termKind } from './content.js';
import { containsPhrase, fold, overlapRatio, phraseKey, shuffle, significant } from './text.js';
import type { KeyTerm, OptionExplanation, QualityGate, Question, QuestionKind } from './types.js';

export const QUALITY_GATES: QualityGate[] = [
  'too_few_distractors',
  'answer_in_prompt',
  'distractor_in_prompt',
  'duplicate_option',
  'negative_wording',
  'length_mismatch',
  'duplicate_question',
];
export const emptyRejections = (): Record<QualityGate, number> => Object.fromEntries(QUALITY_GATES.map((gate) => [gate, 0])) as Record<QualityGate, number>;

export const QUESTION_KINDS: QuestionKind[] = ['term_for_definition', 'definition_for_term', 'cloze'];
export const MAX_QUESTIONS_PER_MODULE = 36;

/** Ids of the terms that come from the course's other modules (they have no page in this document). */
export const COURSE_TERM = 'course-';

const NEGATIVE = /\b(?:all|none) of the above\b|\b(?:todas|ninguna) de las anteriores\b|\b(?:both|neither) of these\b/i;
const NEGATIVE_CAPS = /\b(?:NOT|EXCEPT|NEVER|EXCEPTO|SALVO|NUNCA|NO)\b/;
const ARTICLE_START = /^(?:an?|the|one|any|un|una|unos|unas|el|la|los|las|lo)\s/i;

const initials = (text: string) =>
  phraseKey(text)
    .split(' ')
    .map((word) => word[0])
    .join('');
const abbreviationOf = (term: string) => /\(([^)]+)\)$/.exec(term)?.[1]?.toLowerCase() ?? null;

/** Whether two terms are too close to be told apart fairly: equal, one inside the other, or an abbreviation of it. */
function tooClose(answer: KeyTerm, other: KeyTerm): boolean {
  const a = bareOf(answer.term);
  const b = bareOf(other.term);
  if (phraseKey(a) === phraseKey(b) || containsPhrase(a, b) || containsPhrase(b, a)) return true;
  const abbrA = abbreviationOf(answer.term);
  const abbrB = abbreviationOf(other.term);
  if ((abbrA && (abbrA === abbrB || abbrA === phraseKey(b))) || (abbrB && abbrB === phraseKey(a))) return true;
  const keyA = phraseKey(a).replace(/ /g, '');
  const keyB = phraseKey(b).replace(/ /g, '');
  if ((keyB.length >= 2 && initials(a) === keyB) || (keyA.length >= 2 && initials(b) === keyA)) return true;
  // Synonyms: the same (or nearly the same) definition.
  return phraseKey(answer.definition) === phraseKey(other.definition) || overlapRatio(significant(answer.definition), significant(other.definition)) >= 0.8;
}

type Draft = Omit<Question, 'id' | 'correct' | 'options' | 'explanations'> & { answer: string; distractors: KeyTerm[]; answerTerm: KeyTerm };

/** Picks three distractors or names the gate that failed. */
function distractorsFor(
  kind: QuestionKind,
  term: KeyTerm,
  prompt: string,
  pool: KeyTerm[],
  moduleIds: Set<string>,
  random: () => number,
  vocabulary: Set<string> | null,
): KeyTerm[] | QualityGate {
  const answerText = kind === 'definition_for_term' ? term.definition : term.term;
  const textOf = (other: KeyTerm) => (kind === 'definition_for_term' ? other.definition : other.term);
  const formOf = (value: string) => (kind === 'definition_for_term' ? ARTICLE_START.test(value) : /\)$/.test(value));
  const [low, high] = kind === 'definition_for_term' ? [0.5, 2] : [0.4, 2.5];
  let inPrompt = 0;
  let lengthOff = 0;
  const ranked: Array<{ other: KeyTerm; rank: number[] }> = [];
  // AP-STUDY-05: a distractor is the answer's kind (never a person's name or a label for a concept).
  const answerKind = termKind(term.term, vocabulary);
  for (const other of pool) {
    if (other.id === term.id || other.excluded || tooClose(term, other) || termKind(other.term, vocabulary) !== answerKind) continue;
    const text = textOf(other);
    // A distractor named in the stem (or, for definitions, one that names the asked term) would read as the answer.
    if (kind === 'definition_for_term' ? containsPhrase(text, bareOf(term.term)) : containsPhrase(prompt, bareOf(other.term))) {
      inPrompt += 1;
      continue;
    }
    const ratio = text.length / Math.max(1, answerText.length);
    if (ratio < low || ratio > high) {
      lengthOff += 1;
      continue;
    }
    ranked.push({ other, rank: [moduleIds.has(other.id) ? 0 : other.id.startsWith(COURSE_TERM) ? 2 : 1, formOf(text) === formOf(answerText) ? 0 : 1, Math.abs(Math.log(ratio)), random()] });
  }
  ranked.sort((a, b) => a.rank[0]! - b.rank[0]! || a.rank[1]! - b.rank[1]! || a.rank[2]! - b.rank[2]! || a.rank[3]! - b.rank[3]!);
  const chosen: KeyTerm[] = [];
  for (const { other } of ranked) {
    if (chosen.length === 3) break;
    const text = textOf(other);
    if (chosen.some((picked) => fold(textOf(picked)) === fold(text) || tooClose(picked, other))) continue;
    chosen.push(other);
  }
  if (chosen.length === 3) return chosen;
  if (chosen.length + lengthOff >= 3) return 'length_mismatch';
  if (chosen.length + inPrompt >= 3) return 'distractor_in_prompt';
  return 'too_few_distractors';
}

/**
 * Questions of one module: per term, the three kinds in rotating order, terms in a seeded order (so a practice test
 * covers many terms before repeating one); capped at 36. Returns accepted questions (ids, options and correct
 * positions assigned) and the rejection count of each gate.
 */
export function buildQuestions(
  moduleId: string,
  terms: KeyTerm[],
  packTerms: KeyTerm[],
  random: () => number,
  vocabulary: Set<string> | null = null,
): { questions: Question[]; rejected: Record<QualityGate, number> } {
  const rejected = emptyRejections();
  const moduleIds = new Set(terms.map((term) => term.id));
  // Pool: this module's terms first, then the rest of the pack (each term once).
  const pool = [...terms, ...packTerms.filter((term) => !moduleIds.has(term.id))];
  const order = shuffle(terms.filter((term) => !term.excluded), random);
  const seen = new Set<string>();
  const accepted: Draft[] = [];
  for (let round = 0; round < QUESTION_KINDS.length; round += 1) {
    order.forEach((term, position) => {
      const kind = QUESTION_KINDS[(position + round) % QUESTION_KINDS.length]!;
      const bare = bareOf(term.term);
      let prompt: string;
      if (kind === 'term_for_definition') prompt = term.definition;
      else if (kind === 'definition_for_term') prompt = term.term;
      else {
        // An acronym's quote holds its long form next to the blank, which would give the answer away.
        if (term.glossary || termKind(term.term, null) === 'acronym') return;
        const cloze = blankOut(term.quote, bare);
        if (cloze.count === 0) return;
        // AP-STUDY-06: the stem keeps the other name ("…, also known as automatic translation, …") that the option shows.
        const alias = /\(([^)]+)\)$/.exec(term.term)?.[1];
        if (cloze.count > 1 || (alias && containsPhrase(cloze.text, alias))) {
          rejected.answer_in_prompt += 1;
          return;
        }
        prompt = cloze.text;
      }
      // The stem never gives the answer away.
      if (kind !== 'cloze' && containsPhrase(term.definition, bare)) {
        rejected.answer_in_prompt += 1;
        return;
      }
      const picked = distractorsFor(kind, term, prompt, pool, moduleIds, random, vocabulary);
      if (typeof picked === 'string') {
        rejected[picked] += 1;
        return;
      }
      const answer = kind === 'definition_for_term' ? term.definition : term.term;
      const options = [answer, ...picked.map((other) => (kind === 'definition_for_term' ? other.definition : other.term))];
      if (new Set(options.map(fold)).size !== 4) {
        rejected.duplicate_option += 1;
        return;
      }
      if ([prompt, ...options].some((text) => NEGATIVE.test(text) || NEGATIVE_CAPS.test(text))) {
        rejected.negative_wording += 1;
        return;
      }
      const key = `${kind}:${phraseKey(prompt)}`;
      if (seen.has(key)) {
        rejected.duplicate_question += 1;
        return;
      }
      seen.add(key);
      accepted.push({ kind, prompt, answer, distractors: picked, answerTerm: term, termId: term.id, sectionId: term.sectionId, source: term.source, excluded: false, edited: false });
    });
  }
  // Correct positions: each block of four questions uses every position once, in a seeded order.
  let positions: number[] = [];
  const questions = accepted.slice(0, MAX_QUESTIONS_PER_MODULE).map((draft, index): Question => {
    if (index % 4 === 0) positions = shuffle([0, 1, 2, 3], random);
    const correct = positions[index % 4] as 0 | 1 | 2 | 3;
    const wrong = shuffle(draft.distractors, random);
    const ordered: Array<{ text: string; term: KeyTerm }> = wrong.map((other) => ({ text: draft.kind === 'definition_for_term' ? other.definition : other.term, term: other }));
    ordered.splice(correct, 0, { text: draft.answer, term: draft.answerTerm });
    const explain = (term: KeyTerm): OptionExplanation => ({ term: term.term, quote: term.quote, source: term.source });
    return {
      id: `${moduleId}-q${index + 1}`,
      kind: draft.kind,
      prompt: draft.prompt,
      options: ordered.map((option) => option.text) as Question['options'],
      correct,
      explanations: ordered.map((option) => explain(option.term)) as Question['explanations'],
      termId: draft.termId,
      sectionId: draft.sectionId,
      source: draft.source,
      excluded: false,
      edited: false,
    };
  });
  return { questions, rejected };
}
