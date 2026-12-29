/**
 * AP-REBUILD-01 C1: some PDFs lose a letter where two or three were drawn as one shape (fi, fl, ff, ffi, ffl): "Oficer",
 * "eficient", "trafic", "arti cial". Only words from the short lists below are repaired, and only where the broken form
 * cannot be anything else: a form that is a word of its own (Spanish "oficina" while the text is English, "of", "fight")
 * is never touched. English and Spanish texts each use their own list.
 */
import type { PackLanguage } from './types.js';

/** Beginnings of words: whatever follows them (plural, adverb, verb ending) is kept. */
const STEMS: Record<PackLanguage, string> = {
  en: `
    officer office official efficien inefficien sufficien insufficien coefficien difficult traffic different differen indifferen
    effect ineffect affect afford suffer buffer staff stuff offline offset affiliat diffus graffiti
    artificial classific classify identif specific specify defin redefin signific certific scientific modif verif clarif
    simplif notif justif qualif quantif benefi profi final finish financ first firewall filter figure finding finger
    configur confirm confiden workflow influen reflect conflict flexib inflat overflow floating floor fluen fluct
    unified satisf amplif infinit classification identification specification specifically certification modification verification
    clarification simplification notification justification qualification definition significant significance
  `,
  es: `
    artificial clasific identific especific específic cientific científic signific certific modific verific planific simplific notific
    justific calific unific codific cuantific ratific diversific defin benefici eficien eficac eficaz ineficien suficien insuficien
    coeficien oficina oficial superfici figura final financ firma filtr fichero configur confianz confiab confirm confidencial grafic
    gráfic geográfic perfil infinit refin flujo influen influy reflej reflex conflict flexib inflac fluct
    clasificación identificación especificación certificación modificación verificación planificación simplificación notificación
    justificación calificación codificación definición significado significativ
  `,
};
/** Broken forms left alone because they begin real words (Spanish ones, in an English text). */
const LEFT_ALONE: Record<PackLanguage, string[]> = { en: ['oficial', 'fuen', 'foor'], es: ['fuen'] };
/** Broken forms under five letters that are no words. */
const SHORT = new Set(['fnal', 'frst', 'defn', 'staf', 'fujo']);
const LIGATURE = /ffi|ffl|ff|fi|fl/g;
/** What may be left of each ligature: a letter less, or a gap in the middle of the word. */
const REMAINS: Record<string, string[]> = { ffi: ['fi', 'ff', 'f'], ffl: ['fl', 'ff', 'f'], ff: ['f'], fi: ['f'], fl: ['f'] };

type Repair = { broken: string; whole: string };
/** The repairs of a language, by the first two letters of the broken form, longest first. */
function repairsOf(language: PackLanguage): Map<string, Repair[]> {
  const out = new Map<string, Repair[]>();
  const add = (broken: string, whole: string) => out.set(broken.slice(0, 2), [...(out.get(broken.slice(0, 2)) ?? []), { broken, whole }]);
  for (const whole of new Set(STEMS[language].split(/\s+/).filter(Boolean))) {
    for (const match of whole.matchAll(LIGATURE)) {
      const before = whole.slice(0, match.index);
      const after = whole.slice(match.index + match[0].length);
      for (const left of REMAINS[match[0]]!) {
        const broken = `${before}${left}${after}`;
        if ((broken.length >= 5 || SHORT.has(broken)) && !LEFT_ALONE[language].includes(broken)) add(broken, whole);
      }
      // "arti cial": both halves long enough to be no words of their own.
      if (before.length >= 4 && after.length >= 3) add(`${before} ${after}`, whole);
    }
  }
  for (const list of out.values()) list.sort((a, b) => b.broken.length - a.broken.length);
  return out;
}
const REPAIRS: Record<PackLanguage, Map<string, Repair[]>> = { en: repairsOf('en'), es: repairsOf('es') };

const withCase = (original: string, repaired: string) => {
  if (original.length > 1 && original === original.toLocaleUpperCase() && original !== original.toLocaleLowerCase()) return repaired.toLocaleUpperCase();
  return /^\p{Lu}/u.test(original) ? repaired.charAt(0).toLocaleUpperCase() + repaired.slice(1) : repaired;
};

/** The text with its certain losses repaired; every other word stays exactly as it is. */
export function repairLigatures(text: string, language: PackLanguage): string {
  const attempt = (word: string): string | null => {
    const lower = word.toLocaleLowerCase();
    const found = (REPAIRS[language].get(lower.slice(0, 2)) ?? []).find(({ broken, whole }) => lower.startsWith(broken) && !lower.startsWith(whole));
    return found ? withCase(word.slice(0, found.broken.length), found.whole) + word.slice(found.broken.length) : null;
  };
  // Words and what stands between them, in turn.
  const parts = text.split(/(\P{L}+)/u);
  for (let index = 0; index < parts.length; index += 2) {
    const word = parts[index]!;
    if (word.length < 4) continue;
    const next = parts[index + 2];
    const joined = parts[index + 1] === ' ' && next && /^\p{Ll}/u.test(next) ? attempt(`${word} ${next}`) : null;
    if (joined !== null && !joined.includes(' ')) {
      // The gap was inside one word: both halves become it.
      parts[index] = '';
      parts[index + 1] = '';
      parts[index + 2] = joined;
    } else parts[index] = attempt(word) ?? word;
  }
  return parts.join('');
}
