/**
 * AP-REBUILD-01 C1: "What is X?", when X is a key term of the course, is answered with the term's own definition and its
 * page. The terms are the ones students see in the approved study content of the course: excluded and weak terms, hidden
 * documents and locked sections never reach an answer. Fixed rules over whole words; no model.
 */
import type { CourseAccess } from '../auth/authorization.js';
import type { Database } from '../db/client.js';
import { readableCoursePacks } from '../study-packs/course-packs.js';
import { studentModule, studentOutline } from '../study-packs/views.js';
import type { SegmentLocation } from './retrieval.js';
import { words } from './text.js';

/** `location` is absent for a term the course team added without a page. */
export type AskedTerm = { activityId: string; term: string; definition: string; location?: SegmentLocation };

/** Questions that ask what something is (EN/ES), as folded words; the first that matches gives what is asked about. */
const ASKS = [
  /^(?:what (?:is|s) )?(?:the )?(?:meaning|definition) of (.+)$/,
  /^what do(?:es)? (.+?) (?:mean|stand for)$/,
  /^(?:what (?:is|are|s)|define) (?:meant by )?(.+)$/,
  /^(?:cual es )?(?:el |la )?(?:significado|definicion) del? (.+)$/,
  /^que (?:es|son|significan?|quieren? decir) (.+)$/,
  /^(?:define|defina|definir) (.+)$/,
];
const ARTICLE = /^(?:the|a|an|el|la|los|las|un|una|unos|unas) (?=.)/;

/** Plural and singular as one key ("supernovas" asks for "Supernova", "iones" for "Ion"). */
const singular = (word: string) => (word.length > 3 ? word.replace(/ies$/, 'y').replace(/s$/, '').replace(/e$/, '') : word);
const keyOf = (text: string) => words(text).join(' ').replace(ARTICLE, '').split(' ').map(singular).join(' ');

/** What the question asks the meaning of ("What is a tidal lock?" → "tidal lock"), or the whole text ("Tidal lock"). */
export function askedAbout(question: string): string {
  const text = words(question).join(' ');
  const asked = ASKS.map((pattern) => pattern.exec(text)?.[1]).find(Boolean) ?? text;
  return keyOf(asked);
}

/** "Service Level Agreement (SLA)" is asked for by its name, its acronym or both. */
const namesOf = (term: string) => [term, term.replace(/\([^)]*\)/g, ' '), ...[...term.matchAll(/\(([^)]*)\)/g)].map((match) => match[1]!)].map(keyOf).filter(Boolean);

export const matchesTerm = (asked: string, term: string) => asked !== '' && namesOf(term).includes(asked);

const locationOf = (source: { segmentIndex: number; label: string }): SegmentLocation => ({
  segmentIndex: source.segmentIndex,
  kind: source.label.startsWith('Slide') ? 'slide' : source.label.startsWith('Paragraph') ? 'paragraph' : 'page',
  label: source.label,
});

/** The key term a question asks about: of the document being studied first, then in course order; null when it is none. */
export async function findAskedTerm(
  reader: Pick<Database, 'select' | 'selectDistinct'>,
  access: CourseAccess,
  question: string,
  options: { locked: ReadonlySet<string>; activityId: string | null },
): Promise<AskedTerm | null> {
  const asked = askedAbout(question);
  if (!asked) return null;
  const packs = await readableCoursePacks(reader, access, { studentView: true, locked: options.locked });
  const found = packs.flatMap(({ activityId, pack }) =>
    studentOutline(pack)
      .modules.flatMap((module) => studentModule(pack, module.id)?.keyTerms ?? [])
      .filter(({ term }) => matchesTerm(asked, term))
      .map(({ term, definition, source }) => ({ activityId, term, definition, ...(source ? { location: locationOf(source) } : {}) })),
  );
  return found.find((term) => term.activityId === options.activityId) ?? found[0] ?? null;
}
