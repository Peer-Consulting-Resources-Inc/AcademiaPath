/**
 * AP-REBUILD-01 C1, pure functions: weak key terms, the visual blocks of a section, a module's practice questions and the
 * study part of the course home. Subjects and sentences are made up.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { studyHome } from '../../src/course-home/study.js';
import { buildStudyPack } from '../../src/study-packs/generator.js';
import { readerSummary } from '../../src/study-packs/insights.js';
import { selectModuleQuestions } from '../../src/study-packs/practice.js';
import type { Block, Question, StudyPack, StudyPackInput } from '../../src/study-packs/types.js';
import { practiceIndex, studentModule, studentOutline } from '../../src/study-packs/views.js';
import { sectionVisuals } from '../../src/study-packs/visuals.js';
import { isRealDefinition, weakTermReason, weakTerms } from '../../src/study-packs/weak-terms.js';
import { extractDocument } from '../../src/documents/extract.js';
import { slideDeckManual, slideDeckManualEs, syntheticHandbook } from '../helpers/study-pack-fixtures.js';

const source = { segmentIndex: 0, label: 'Page 1', page: 1 };
type Draft = Block extends infer B ? (B extends Block ? Omit<B, 'id' | 'source'> : never) : never;
const blocks = (...drafts: Draft[]) => drafts.map((draft, index) => ({ ...draft, id: `m1s1b${index + 1}`, source }) as Block);
const build = (title: string, segments: StudyPackInput['segments'], structure: StudyPackInput['structure']) => buildStudyPack({ title, format: 'pdf', segments, structure, restoredPages: [], seed: 'presentation-tests' }).pack;
const deck = (segments: ReturnType<typeof slideDeckManual>['segments'], title: string) => build(title, segments, null);
async function handbookPack() {
  const extraction = await extractDocument(new Uint8Array(syntheticHandbook({ pageCount: 30 }).pdf), 'pdf');
  assert.ok('segments' in extraction);
  return build('Handbook', extraction.segments, extraction.structure ?? null);
}
const hidden = (pack: StudyPack) => pack.modules.flatMap((module) => module.keyTerms.filter((term) => weakTerms(module).has(term.id)).map((term) => term.term));
const termCount = (pack: StudyPack) => pack.modules.reduce((sum, module) => sum + module.keyTerms.length, 0);

describe('weak key terms', () => {
  const reason = (term: string, definition: string, extra: { glossary?: boolean; topics?: string[]; edited?: boolean; origin?: 'team' } = {}) =>
    weakTermReason({ term, definition, edited: extra.edited ?? false, ...(extra.origin ? { origin: extra.origin } : {}) }, { topics: extra.topics ?? [], glossary: extra.glossary ?? false });

  it('keeps real definitions in English and Spanish', () => {
    for (const [term, definition] of [
      ['Survey', 'A set of questions that collects the same facts from many people.'],
      ['Outliers', 'Values that lie far away from most of the other values in a dataset.'],
      ['Data analysis', 'Examining facts and figures to answer a clear question.'],
      ['Tide table', 'the printed list of the times and heights of high and low water for each day'],
      ['Rotation period', 'the time the lens takes to complete one full turn around its vertical axis'],
      ['Handover note', 'the message a departing keeper leaves so that the next keeper knows what is pending'],
      ['Focal plane', 'the level inside the lens where the flame must sit to give the brightest beam'],
      ['Machine translation', 'Converts text from one language into another.'],
      ['Deep voice', "Uses software to imitate a person's voice from short recordings."],
      ['CNN', 'Convolutional neural network'],
      ['Machine learning', 'A sub-discipline of artificial intelligence.'],
      ['Big data', 'This huge amount of data that people and machines create every day.'],
      ['Análisis de datos', 'Examinar hechos y cifras para responder una pregunta clara.'],
      ['Valor atípico', 'Un dato que se aleja mucho de la mayoría de los demás valores.'],
      ['Traducción automática', 'Convierte un texto de un idioma a otro.'],
      ['IA', 'Inteligencia artificial'],
    ] as const) {
      assert.equal(reason(term, definition), null, `${term}: ${definition}`);
    }
  });

  it('hides a term whose text is an order, a sentence about somebody else or an observation', () => {
    for (const [term, definition] of [
      ['Digital badge', 'Show employers a verified record of what you learned.'],
      ['Data pooling', 'Analysts sometimes combine several small samples into one larger sample.'],
      ['Statistical imputation', 'Some teams fill missing values with statistical tools.'],
      ['Fine-tuning', 'Developers adapt a general model to one narrow task with a technique.'],
      ['High error rate', 'The model often gives wrong answers on new data.'],
      ['Badge validity', 'The badge never expires and anyone can check it.'],
      ['Agrupación de datos', 'Los analistas combinan varias muestras pequeñas en una sola muestra mayor.'],
      ['Imputación estadística', 'Algunos equipos completan los valores faltantes con herramientas estadísticas.'],
      ['Exploración de datos', 'Los analistas revisan cada columna para conocer su rango, sus vacíos y sus valores raros.'],
    ] as const) {
      assert.equal(reason(term, definition), 'not_a_definition', `${term}: ${definition}`);
      assert.equal(isRealDefinition(term, definition), false);
    }
  });

  it('hides a single everyday word, unless a glossary or a title makes it a topic', () => {
    const definition = 'The people who take part in the same project.';
    assert.equal(reason('Team', definition), 'common_word');
    assert.equal(reason('Teams', definition), 'common_word');
    assert.equal(reason('Equipos', 'Las personas que participan en el mismo proyecto.'), 'common_word');
    assert.equal(reason('Team', definition, { glossary: true }), null);
    assert.equal(reason('Team', definition, { topics: ['Working in a team'] }), null);
    assert.equal(reason('Team charter', definition), null, 'two words are a term');
  });

  it('never hides a term the course team added or edited', () => {
    assert.equal(reason('Team', 'Show employers what you learned.', { origin: 'team' }), null);
    assert.equal(reason('Team', 'Show employers what you learned.', { edited: true }), null);
  });

  it('hides 6 of 48 terms of the English deck, 3 of 16 of the Spanish deck and none of the handbook', async () => {
    const en = deck(slideDeckManual().segments, 'Data skills');
    const es = deck(slideDeckManualEs().segments, 'Datos');
    const handbook = await handbookPack();
    assert.deepEqual([hidden(en), termCount(en)], [['Data pooling', 'Statistical imputation', 'Data exploration', 'Fine-tuning', 'High error rate', 'Bias in data'], 48]);
    assert.deepEqual([hidden(es), termCount(es)], [['Agrupación de datos', 'Imputación estadística', 'Exploración de datos'], 16]);
    assert.deepEqual([hidden(handbook), termCount(handbook)], [[], 32]);

    // Students never get them: not as a term, a flashcard, a question or (while enough questions remain) an option.
    for (const pack of [en, es]) {
      const names = new Set(hidden(pack));
      for (const module of pack.modules) {
        const shown = studentModule(pack, module.id)!;
        const weak = weakTerms(module);
        assert.ok(shown.keyTerms.every((term) => !names.has(term.term)));
        const ids = new Set(module.questions.filter((question) => question.termId && weak.has(question.termId)).map((question) => question.id));
        for (const question of [...shown.questions, ...shown.sections.flatMap((section) => section.quickCheck ?? [])]) assert.ok(!ids.has(question.id));
        for (const section of shown.sections) if (section.quickCheck) assert.equal(section.quickCheck.sectionId, section.id);
      }
      assert.equal(studentOutline(pack).modules.reduce((sum, module) => sum + module.keyTermCount, 0), termCount(pack) - names.size);
    }
  });
});

describe('visual blocks', () => {
  it('turns a numbered list into a stepper, with the heading above it', () => {
    const [visual, ...rest] = sectionVisuals(blocks({ kind: 'heading', text: 'Night shift' }, { kind: 'steps', items: ['Check the fuel.', 'Clean the lens: wipe every prism.', 'Light the burner.'] }), 'Routine');
    assert.equal(rest.length, 0);
    assert.ok(visual?.kind === 'stepper');
    assert.deepEqual([visual.title, visual.blockIds, visual.items], [
      'Night shift',
      ['m1s1b1', 'm1s1b2'],
      [{ title: null, text: 'Check the fuel.' }, { title: 'Clean the lens', text: 'wipe every prism.' }, { title: null, text: 'Light the burner.' }],
    ]);
  });

  it('reads "Step 1: …" lines, "Paso 1:" cards and "Step 1" headings; two steps, or numbers that skip, are no stepper', () => {
    const lines = sectionVisuals(blocks({ kind: 'paragraph', text: 'Step 1: Ask a question.' }, { kind: 'paragraph', text: 'Step 2: Collect the data.' }, { kind: 'paragraph', text: 'Step 3: Share the answer.' }), null);
    assert.ok(lines[0]?.kind === 'stepper' && lines[0].items.length === 3 && lines[0].items[1]!.text === 'Collect the data.');
    const cards = sectionVisuals(blocks({ kind: 'cards', items: [{ title: 'Paso 1', text: 'Preguntar.' }, { title: 'Paso 2', text: 'Reunir datos.' }, { title: 'Paso 3', text: 'Responder.' }, { title: 'Paso n', text: 'Repetir.' }] }), null);
    assert.ok(cards[0]?.kind === 'stepper');
    assert.deepEqual([cards[0].items.length, cards[0].blockIds], [3, []], 'the unnumbered entry stays in the lesson');
    const headings = sectionVisuals(
      blocks({ kind: 'heading', text: 'Step 1: Ask' }, { kind: 'paragraph', text: 'Write one question.' }, { kind: 'heading', text: 'Step 2: Collect' }, { kind: 'paragraph', text: 'Find the data.' }, { kind: 'heading', text: 'Step 3: Share' }, { kind: 'paragraph', text: 'Show the answer.' }),
      null,
    );
    assert.ok(headings[0]?.kind === 'stepper');
    assert.deepEqual(headings[0].items.map((item) => item.title), ['Ask', 'Collect', 'Share']);
    assert.deepEqual(sectionVisuals(blocks({ kind: 'steps', items: ['One.', 'Two.'] }), null), []);
    assert.deepEqual(sectionVisuals(blocks({ kind: 'paragraph', text: 'Step 1: Ask.' }, { kind: 'paragraph', text: 'Step 3: Share.' }, { kind: 'paragraph', text: 'Step 4: Rest.' }), null), []);
  });

  it('makes comparison cards from "A vs B" and from a small table', () => {
    const [versus] = sectionVisuals(blocks({ kind: 'comparison', items: [{ title: 'Range light', text: 'Guides ships in a channel.' }, { title: 'Fog signal', text: 'Warns ships by sound.' }] }), null);
    assert.ok(versus?.kind === 'comparison');
    assert.deepEqual(versus.items.map((item) => [item.title, item.text, item.facts]), [['Range light', 'Guides ships in a channel.', []], ['Fog signal', 'Warns ships by sound.', []]]);
    const [table] = sectionVisuals(blocks({ kind: 'table', header: ['Lamp', 'Range', 'Fuel'], rows: [['Oil', '10 km', 'Kerosene'], ['Electric', '30 km', '']] }), null);
    assert.ok(table?.kind === 'comparison');
    assert.deepEqual(table.items, [
      { title: 'Oil', text: null, facts: [{ label: 'Range', value: '10 km' }, { label: 'Fuel', value: 'Kerosene' }] },
      { title: 'Electric', text: null, facts: [{ label: 'Range', value: '30 km' }] },
    ]);
    const titled = sectionVisuals(blocks({ kind: 'paragraph', text: 'A range light guides ships.' }, { kind: 'paragraph', text: 'A fog signal warns ships by sound.' }), '2.3 Range light vs Fog signal');
    assert.ok(titled[0]?.kind === 'comparison' && titled[0].items[1]!.title === 'Fog signal');
    const wide = { kind: 'table' as const, header: ['a', 'b'], rows: Array.from({ length: 9 }, (_, index) => [`Row ${index}`, 'x']) };
    assert.deepEqual(sectionVisuals(blocks(wide), null), [], 'a long table stays a table in the lesson');
  });

  it('shows an example only where the document marks one', () => {
    const text = 'a keeper checks the lens before every shift and notes any change.';
    const [sentence] = sectionVisuals(blocks({ kind: 'paragraph', text: `Lenses need daily care. For example, ${text} The log is then signed.` }), null);
    assert.ok(sentence?.kind === 'example');
    assert.deepEqual([sentence.title, sentence.paragraphs, sentence.blockIds], [null, [`For example, ${text}`], []]);
    const [study] = sectionVisuals(blocks({ kind: 'heading', text: 'Case study: Cape North' }, { kind: 'paragraph', text: 'The station lost its light for two nights during a long storm.' }, { kind: 'heading', text: 'Next' }, { kind: 'paragraph', text: 'Other text.' }), null);
    assert.ok(study?.kind === 'example');
    assert.deepEqual([study.title, study.blockIds], ['Case study: Cape North', ['m1s1b1', 'm1s1b2']]);
    const [labelled] = sectionVisuals(blocks({ kind: 'paragraph', text: 'Ejemplo: Una estación perdió su luz durante dos noches de tormenta fuerte.' }), null);
    assert.ok(labelled?.kind === 'example' && labelled.title === 'Ejemplo');
    for (const plain of ['Examples help readers remember what they have read in a long text.', 'This sentence mentions a case and nothing else that matters here.', 'For example, lamps.']) {
      assert.deepEqual(sectionVisuals(blocks({ kind: 'paragraph', text: plain }), null), [], plain);
    }
  });

  it('gives at most one block of each kind, in reading order, only with words of the document', async () => {
    const pack = await handbookPack();
    const seen = new Map<string, number>();
    for (const module of pack.modules) {
      for (const section of studentModule(pack, module.id)!.sections) {
        const kinds = section.visuals.map((visual) => visual.kind);
        assert.equal(new Set(kinds).size, kinds.length);
        const own = JSON.stringify(section.cards);
        for (const visual of section.visuals) {
          seen.set(visual.kind, (seen.get(visual.kind) ?? 0) + 1);
          const texts = visual.kind === 'example' ? visual.paragraphs : visual.items.map((item) => item.text ?? item.title!);
          for (const text of texts) assert.ok(own.includes(JSON.stringify(text).slice(1, -1)), text);
          for (const id of visual.blockIds) assert.ok(own.includes(`"${id}"`));
        }
      }
    }
    assert.deepEqual([...seen].sort(), [['comparison', 3], ['example', 4], ['stepper', 4]]);
  });
});

describe("a module's practice", () => {
  const question = (id: string, termId: string) => ({ id, termId, kind: 'definition_for_term', prompt: 'Beacon schedule' }) as Question;
  const bank = Array.from({ length: 14 }, (_, index) => question(`m1-q${index + 1}`, `t${index % 7}`));
  const random = () => 0.4;

  it('asks 10 questions, or all of them when the module has fewer, about different terms first', () => {
    const picked = selectModuleQuestions(bank, new Map(), random);
    assert.equal(new Set(picked).size, 10);
    assert.equal(new Set(picked.map((id) => bank.find((entry) => entry.id === id)!.termId)).size, 7);
    assert.equal(selectModuleQuestions(bank.slice(0, 4), new Map(), random).length, 4);
  });

  it('asks new questions first, then the ones answered wrong, then the others', () => {
    const last = new Map(bank.map((entry, index) => [entry.id, index >= 3] as const).slice(0, 12));
    const picked = selectModuleQuestions(bank, last, random);
    assert.deepEqual(picked.slice(0, 2).sort(), ['m1-q13', 'm1-q14']);
    assert.deepEqual(picked.slice(2, 5).sort(), ['m1-q1', 'm1-q2', 'm1-q3']);
    assert.equal(picked.length, 10);
  });

  it("asks the course team's own questions first", () => {
    const team = { ...question('m1-team', 't3'), origin: 'team' } as Question;
    assert.equal(selectModuleQuestions([...bank, team], new Map(), random)[0], 'm1-team');
    assert.ok(!selectModuleQuestions([...bank, team], new Map([['m1-team', true]]), random).includes('m1-team'), 'not again before the others');
  });
});

describe('the study part of the course home', () => {
  const pack = deck(slideDeckManual().segments, 'Data skills');
  const courses = (['a', 'b'] as const).map((activityId) => ({ activityId, sectionId: activityId, packId: activityId, title: `Pack ${activityId}`, moduleTitle: `Module ${activityId}`, revision: 1, pack }));
  const summary = (activityId: string, read: string[], lastSectionId: string | null, openedAt: Date | null) => ({
    openedAt,
    summary: {
      activityId,
      title: `Pack ${activityId}`,
      language: 'en' as const,
      revision: 1,
      ...readerSummary(practiceIndex(pack), { read: new Set(read), lastSectionId, best: new Map(), cardDue: new Map(), now: new Date('2026-09-01T00:00:00Z') }),
    },
  });
  const sectionsOf = (index: number) => practiceIndex(pack).modules[index]!.sections;

  it('numbers modules through the course and starts with the first one', () => {
    const home = studyHome(courses, [summary('a', [], null, null), summary('b', [], null, null)])!;
    assert.deepEqual([home.moduleCount, home.doneCount, home.readCount], [6, 0, 0]);
    assert.equal(home.current?.number, 1);
    assert.equal(home.current?.started, false);
    assert.equal(home.current?.nextSection?.id, sectionsOf(0)[0]);
    assert.ok(home.current!.remainingMinutes > 0);
    assert.equal(home.practice.moduleCount, 6);
    assert.deepEqual([home.exam?.activityId, home.exam?.modules.length], ['a', 2]);
    assert.equal(studyHome([], []), null);
  });

  it('follows the reader: the module last opened, then the next one with something to read', () => {
    const [first, second] = [sectionsOf(0), sectionsOf(1)];
    const at = (hour: number) => new Date(Date.UTC(2026, 8, 1, hour));
    const reading = studyHome(courses, [summary('a', [first[0]!], first[1]!, at(1)), summary('b', [second[0]!], second[1]!, at(2))])!;
    assert.deepEqual([reading.current?.activityId, reading.current?.number, reading.current?.nextSection?.id, reading.current?.started], ['b', 5, second[1], true]);
    const finished = studyHome(courses, [summary('a', first, first.at(-1)!, at(3)), summary('b', [], null, null)])!;
    assert.deepEqual([finished.doneCount, finished.current?.activityId, finished.current?.number, finished.current?.started], [1, 'a', 2, false]);
    const all = practiceIndex(pack).modules.flatMap((module) => module.sections);
    const done = studyHome(courses, [summary('a', all, all.at(-1)!, at(3)), summary('b', all, all.at(-1)!, at(4))])!;
    assert.deepEqual([done.current, done.doneCount], [null, 6]);
  });
});
