/**
 * AP-STUDY-01 MCQ quality gates (E), determinism (F), size caps and full packs from the synthetic 200-page handbook,
 * without a database. Synthetic content only.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { extractDocument } from '../../src/documents/extract.js';
import { buildStudyPack, practiceSizes, rulesV1Generator, StudyPackBuildError } from '../../src/study-packs/generator.js';
import { buildQuestions, MAX_QUESTIONS_PER_MODULE } from '../../src/study-packs/questions.js';
import { fold, phraseKey, seeded } from '../../src/study-packs/text.js';
import { PACK_LIMITS, type KeyTerm, type StudyPack, type StudyPackInput } from '../../src/study-packs/types.js';
import { syntheticHandbook } from '../helpers/study-pack-fixtures.js';

const SOURCE = { segmentIndex: 0, label: 'Page 1', page: 1 };
let next = 0;
function term(name: string, definition: string, extra: Partial<KeyTerm> = {}): KeyTerm {
  next += 1;
  return {
    id: `m1-term${next}`,
    term: name,
    definition,
    quote: `A ${name.toLowerCase()} is ${definition.charAt(0).toLowerCase()}${definition.slice(1)}`,
    source: { ...SOURCE, segmentIndex: next, label: `Page ${next}`, page: next },
    sectionId: 'm1s1',
    example: null,
    glossary: false,
    excluded: false,
    edited: false,
    ...extra,
  };
}

const LIGHTHOUSE = (): KeyTerm[] => [
  term('Beacon schedule', 'The published plan that states when each light is lit and how long it stays on.'),
  term('Lamp room', 'The enclosed space at the top of the tower where the light and its lens are kept.'),
  term('Keeper log', 'The daily written record of weather, visibility, fuel use and every maintenance task.'),
  term('Range light', 'A pair of lights that guide a vessel along a safe channel when they are seen in line.'),
  term('Tide table', 'The printed list of the times and heights of high and low water for each day.'),
  term('Watch rota', 'The timetable that shows which keeper is on duty during each part of the night.'),
  term('Fresnel lens', 'A lens made of concentric glass rings that bends light into a narrow horizontal beam.'),
  term('Clockwork drive', 'The weighted mechanism that turns the lens at a constant speed during the night.'),
];

describe('step E: MCQ quality gates', () => {
  it('builds questions with exactly four options, one correct, and an explanation for every option', () => {
    const terms = LIGHTHOUSE();
    const { questions, rejected } = buildQuestions('m1', terms, terms, seeded('s', 'm1'));
    assert.equal(questions.length, 24);
    assert.deepEqual(Object.values(rejected), [0, 0, 0, 0, 0, 0, 0]);
    for (const question of questions) {
      assert.equal(question.options.length, 4);
      assert.equal(new Set(question.options.map(fold)).size, 4);
      assert.ok([0, 1, 2, 3].includes(question.correct));
      const answer = terms.find((entry) => entry.id === question.termId)!;
      // The correct option's explanation quotes the source sentence and its page.
      assert.deepEqual(question.explanations[question.correct], { term: answer.term, quote: answer.quote, source: answer.source });
      question.options.forEach((option, index) => {
        if (index === question.correct) return;
        // A wrong option's explanation is that option's own definition, with its own page.
        const own = terms.find((entry) => entry.term === option || entry.definition === option)!;
        assert.deepEqual(question.explanations[index], { term: own.term, quote: own.quote, source: own.source });
      });
      // The stem never contains the answer.
      const answerText = question.options[question.correct]!;
      if (question.kind !== 'definition_for_term') assert.ok(!` ${phraseKey(question.prompt)} `.includes(` ${phraseKey(answerText)} `), question.prompt);
      if (question.kind === 'cloze') assert.match(question.prompt, /_____/);
    }
    assert.deepEqual([...new Set(questions.map((question) => question.kind))].sort(), ['cloze', 'definition_for_term', 'term_for_definition']);
  });

  it('balances correct positions across A–D with a seeded order', () => {
    const terms = LIGHTHOUSE();
    const { questions } = buildQuestions('m1', terms, terms, seeded('balance', 'm1'));
    const counts = [0, 0, 0, 0];
    for (const question of questions) counts[question.correct] = (counts[question.correct] ?? 0) + 1;
    assert.deepEqual(counts, [6, 6, 6, 6]);
    const same = LIGHTHOUSE();
    const again = buildQuestions('m1', same, same, seeded('balance', 'm1')).questions;
    assert.deepEqual(again.map((question) => [question.prompt, question.correct, question.options]), questions.map((question) => [question.prompt, question.correct, question.options]));
  });

  it('never uses a substring, an abbreviation or a synonym of the answer as a distractor', () => {
    const terms = [
      ...LIGHTHOUSE(),
      term('Signal', 'A light or sound that passes a message from the station to passing ships.'),
      term('Fog signal', 'A sound device that warns vessels when visibility is too low to see the light.'),
      term('Automatic identification system (AIS)', 'A tracking system that ships use to exchange their position and course.'),
      term('AIS', 'An onboard transponder network that vessels use to broadcast where they are.'),
      term('Burner', 'The part that mixes fuel and air and holds the flame at the focal point.'),
      term('Flame holder', 'The part that mixes fuel and air and holds the flame at the focal point.'),
    ];
    const { questions } = buildQuestions('m1', terms, terms, seeded('close', 'm1'));
    const pairs = [
      ['Signal', 'Fog signal'],
      ['Automatic identification system (AIS)', 'AIS'],
      ['Burner', 'Flame holder'],
    ];
    for (const question of questions) {
      const named = new Set(question.explanations.map((explanation) => explanation.term));
      for (const [a, b] of pairs) assert.ok(!(named.has(a!) && named.has(b!)), `${a} and ${b} in one question`);
    }
  });

  it('rejects a question whose stem gives the answer away, and counts it', () => {
    const terms = [...LIGHTHOUSE(), term('Fuel ledger', 'The fuel ledger page that lists each delivery of fuel and the amount burned.')];
    const { questions, rejected } = buildQuestions('m1', terms, terms, seeded('s', 'm1'));
    // Both directions and the cloze (the term appears twice in its sentence) are rejected.
    assert.ok(!questions.some((question) => question.termId === terms[8]!.id));
    assert.equal(rejected.answer_in_prompt, 3);
  });

  it('rejects negative or trick wording', () => {
    const terms = [...LIGHTHOUSE(), term('Dark period', 'The interval in which the light is NOT shown between two flashes of the lamp.')];
    const { questions, rejected } = buildQuestions('m1', terms, terms, seeded('s', 'm1'));
    assert.ok(!questions.some((question) => question.termId === terms[8]!.id));
    assert.ok(rejected.negative_wording >= 2);
  });

  it('rejects distractors of very different length and never pads a short module', () => {
    const long = [
      term('Gallery', 'The narrow walkway with a railing around the outside of the lamp room.'),
      term('Very long multi word station procedure name', 'The written list of tasks done before dusk on every working day.'),
      term('Another long multi word station routine title', 'The written list of tasks done after dawn on every working day here.'),
      term('Third long multi word maintenance cycle label', 'The cycle in which every moving part is oiled and checked weekly.'),
    ];
    const { questions, rejected } = buildQuestions('m1', long, long, seeded('s', 'm1'));
    assert.ok(!questions.some((question) => question.termId === long[0]!.id && question.kind !== 'definition_for_term'));
    assert.ok(rejected.length_mismatch >= 1);
    const two = [term('Lamp room', 'The enclosed space at the top of the tower.'), term('Gallery', 'The narrow walkway around the lamp room outside.')];
    const few = buildQuestions('m1', two, two, seeded('s', 'm1'));
    assert.equal(few.questions.length, 0);
    assert.ok(few.rejected.too_few_distractors >= 4);
  });

  it('takes distractors from the same module first, then from the rest of the pack', () => {
    const module = LIGHTHOUSE().slice(0, 2);
    const others = LIGHTHOUSE().slice(2).map((entry) => ({ ...entry, id: `m2-${entry.id}` }));
    const { questions } = buildQuestions('m1', module, [...module, ...others], seeded('s', 'm1'));
    assert.ok(questions.length > 0);
    for (const question of questions) {
      const ids = question.explanations.map((explanation) => [...module, ...others].find((entry) => entry.term === explanation.term)!.id);
      const own = module.find((entry) => entry.id === question.termId)!;
      const sibling = module.find((entry) => entry.id !== own.id)!;
      assert.ok(ids.includes(sibling.id), 'the other module term comes first');
    }
  });

  it('caps a module at 36 questions', () => {
    const nouns = 'rope ladder bucket hatch valve gauge bell chimney cistern generator battery antenna compass barometer telescope logbook lantern shutter railing stairway boiler pump winch crane anchor buoy flagpole siren mirror prism'.split(' ');
    const verbs = ['inspect', 'repair'];
    const places = ['landing', 'gallery', 'cellar'];
    const times = ['morning', 'evening', 'weekend', 'season', 'storm'];
    const many = nouns.map((noun, index) => term(`${noun.charAt(0).toUpperCase()}${noun.slice(1)} unit`, `The ${noun} that keepers ${verbs[index % 2]} near the ${places[index % 3]} every ${times[index % 5]}.`));
    assert.equal(buildQuestions('m1', many, many, seeded('s', 'm1')).questions.length, MAX_QUESTIONS_PER_MODULE);
  });
});

describe('practice tests', () => {
  it('uses 10 + 10 questions, else two halves of at least 5, else one test, else none', () => {
    assert.deepEqual([24, 20, 19, 10, 9, 5, 4, 0].map(practiceSizes), [[10, 10], [10, 10], [10, 9], [5, 5], [9], [5], [], []]);
  });
});

let handbook: { pack: StudyPack; json: string; bytes: number; sha256: string; input: StudyPackInput; extractMs: number; buildMs: number } | undefined;
async function synthetic200() {
  if (handbook) return handbook;
  const { pdf } = syntheticHandbook({ pageCount: 200 });
  const started = performance.now();
  const extraction = await extractDocument(new Uint8Array(pdf), 'pdf');
  assert.ok(extraction.ok);
  const extractMs = performance.now() - started;
  const input: StudyPackInput = { title: 'Synthetic handbook', segments: extraction.segments, format: 'pdf', structure: extraction.structure ?? null, restoredPages: [], seed: 'f'.repeat(64) };
  const buildStarted = performance.now();
  const built = buildStudyPack(input);
  handbook = { ...built, input, extractMs, buildMs: performance.now() - buildStarted };
  return handbook;
}

describe('rules-v1 packs (synthetic 200-page handbook)', () => {
  it('builds within the time target and records generator, version and schema', async () => {
    const { pack, extractMs, buildMs, bytes } = await synthetic200();
    assert.ok(buildMs < 10_000, `build took ${buildMs} ms`);
    assert.ok(extractMs + buildMs < 20_000);
    assert.equal(pack.generator, 'rules-v1');
    assert.equal(pack.generatorVersion, rulesV1Generator.version);
    assert.equal(pack.schemaVersion, 1);
    assert.ok(bytes < PACK_LIMITS.maxBytes);
  });

  it('finds the four modules and their sections from the outline, and removes the noise', async () => {
    const { pack, json } = await synthetic200();
    assert.equal(pack.structureSource, 'outline');
    assert.equal(pack.language, 'en');
    assert.deepEqual(pack.modules.map((module) => module.title), [
      'Module 1: Foundations of lighthouse operations',
      'Module 2: Maintaining the optical system',
      'Module 3: Safety and emergency response',
      'Module 4: Records, audits and improvement',
    ]);
    assert.deepEqual(pack.modules[3]!.sections.map((section) => section.title), ['4.1 Key concepts', '4.2 Daily routine', '4.3 Glossary']);
    const pageReasons = pack.removed.filter((entry) => entry.scope === 'page').map((entry) => `${entry.source.page}:${entry.reason}`);
    assert.deepEqual(pageReasons, ['1:front_matter', '2:front_matter', '3:front_matter', '4:toc', '5:toc', '198:back_matter', '199:back_matter', '200:back_matter']);
    assert.deepEqual(
      pack.removed.filter((entry) => entry.scope === 'line').map((entry) => [entry.reason, entry.sample, entry.count]),
      [
        ['header_footer', 'Synthetic Handbook of Lighthouse Operations', 192],
        ['header_footer', 'Training edition for testing only', 192],
        ['page_number', '6', 192],
      ],
    );
    assert.equal(pack.stats.pagesRemoved, 8);
    assert.equal(pack.stats.pagesKept, 192);
    // No removed text reaches the pack's reading content.
    const reading = JSON.stringify(pack.modules);
    for (const noise of ['ISBN', 'Congratulations', 'example.org', 'Training edition for testing only', 'Your study guide', '....', 'Synthetic Handbook of Lighthouse Operations']) {
      assert.ok(!reading.includes(noise), noise);
    }
    assert.ok(json.includes('"removed"'));
    // Hyphenation fixed.
    assert.ok(reading.includes('The procedure is reviewed') && !reading.includes('proce-'));
  });

  it('extracts the key terms, flashcards, quick checks and two practice tests per module', async () => {
    const { pack } = await synthetic200();
    assert.deepEqual(pack.modules.map((module) => module.keyTerms.length), [8, 8, 8, 8]);
    assert.deepEqual(pack.modules[0]!.keyTerms.map((entry) => entry.term).slice(0, 3), ['Beacon schedule', 'Lamp room', 'Keeper log']);
    assert.ok(pack.modules[3]!.keyTerms.every((entry) => entry.glossary), 'the glossary wins over running text');
    for (const module of pack.modules) {
      assert.ok(module.flashcards.length <= PACK_LIMITS.maxFlashcardsPerModule);
      assert.ok(module.keyTakeaway);
      assert.ok(module.keyPoints.length >= 5 && module.keyPoints.length <= 8, `${module.id} ${module.keyPoints.length}`);
      const [first, second] = module.practiceTests;
      assert.ok(first && second);
      assert.equal(new Set([...first.questionIds, ...second.questionIds]).size, first.questionIds.length + second.questionIds.length, 'no question in both tests');
      assert.ok(first.questionIds.length >= PACK_LIMITS.minPracticeQuestions && first.questionIds.length <= PACK_LIMITS.practiceQuestions);
      for (const section of module.sections) {
        if (!section.quickCheckId) continue;
        assert.equal(module.questions.find((question) => question.id === section.quickCheckId)?.sectionId, section.id, 'a quick check comes from its own section');
      }
      assert.deepEqual(module.bankIds, module.questions.map((question) => question.id));
    }
    assert.deepEqual(pack.modules.map((module) => module.practiceTests.map((test) => test.questionIds.length)), [[10, 10], [10, 10], [10, 10], [8, 8]]);
    assert.deepEqual(pack.modules[3]!.flags, ['few_questions']);
    assert.deepEqual(pack.mockExam, { questionCount: 40, timeLimitMinutes: 60, passPercent: 65, bankSize: pack.stats.questions });
    // Smart blocks where the structure is there.
    const kinds = new Set(pack.modules.flatMap((module) => module.sections.flatMap((section) => section.cards.flatMap((card) => card.blocks.map((block) => block.kind)))));
    assert.ok(kinds.has('steps') && kinds.has('comparison') && kinds.has('paragraph'));
    for (const module of pack.modules) for (const section of module.sections) for (const card of section.cards) assert.ok(card.words <= PACK_LIMITS.cardWords || card.blocks.length === 1);
  });

  it('only copies text from the document, and every item keeps its source page', async () => {
    const { pack, input } = await synthetic200();
    // The extracted text with line breaks joined (and end-of-line hyphens removed): every shown text is a part of it.
    const documentText = fold(input.segments.map((segment) => segment.text).join('\n').replace(/-\n(?=\p{Ll})/gu, '').replace(/\s+/g, ' '));
    const fromDocument = (text: string) =>
      text
        .split('_____')
        .map((part) => fold(part).replace(/\s+/g, ' ').trim())
        .filter(Boolean)
        .every((part) => documentText.includes(part));
    const kept = new Set(Array.from({ length: 192 }, (_, index) => index + 6));
    for (const module of pack.modules) {
      for (const item of [module.keyTakeaway!, ...module.keyPoints, ...module.sections.flatMap((section) => section.keyPoints)]) {
        assert.ok(fromDocument(item.text), item.text);
        assert.ok(kept.has(item.source.page!));
      }
      for (const entry of module.keyTerms) {
        assert.ok(fromDocument(entry.quote), entry.quote);
        assert.ok(fold(entry.quote).includes(fold(entry.definition).replace(/\.$/, '')), entry.definition);
        assert.ok(kept.has(entry.source!.page!));
      }
      for (const card of module.flashcards) assert.ok(fromDocument(card.front) && fromDocument(card.back), card.front);
      for (const question of module.questions) {
        assert.ok(fromDocument(question.prompt), question.prompt);
        for (const option of question.options) assert.ok(fromDocument(option), option);
        for (const explanation of question.explanations) assert.ok(fromDocument(explanation.quote) && kept.has(explanation.source!.page!));
      }
    }
  });

  it('is deterministic: the same file and generator version give byte-identical JSON', async () => {
    const { input, sha256, json } = await synthetic200();
    const again = buildStudyPack(structuredClone(input));
    assert.equal(again.sha256, sha256);
    assert.equal(again.json, json);
    const otherSeed = buildStudyPack({ ...input, seed: '0'.repeat(64) });
    assert.notEqual(otherSeed.sha256, sha256, 'the seed orders questions');
    assert.equal(otherSeed.pack.stats.questions, JSON.parse(json).stats.questions);
  });

  it('keeps a restored page and counts what was removed', async () => {
    const { input } = await synthetic200();
    const restored = buildStudyPack({ ...input, restoredPages: [3] });
    assert.ok(!restored.pack.removed.some((entry) => entry.scope === 'page' && entry.source.page === 3));
    assert.equal(restored.pack.stats.pagesRemoved, 7);
    assert.ok(JSON.stringify(restored.pack.modules).includes('This edition was written for new keepers'));
  });

  it('reports quality stats for the pack', async () => {
    const { pack } = await synthetic200();
    const { stats } = pack;
    assert.equal(stats.segments, 200);
    assert.equal(stats.modules, 4);
    assert.equal(stats.sections, 12);
    assert.equal(stats.terms, 32);
    assert.equal(stats.questions, pack.modules.reduce((sum, module) => sum + module.questions.length, 0));
    assert.equal(stats.flashcards, pack.modules.reduce((sum, module) => sum + module.flashcards.length, 0));
    assert.equal(stats.practiceTests, 8);
    assert.deepEqual(Object.keys(stats.rejected).sort(), ['answer_in_prompt', 'distractor_in_prompt', 'duplicate_option', 'duplicate_question', 'length_mismatch', 'negative_wording', 'too_few_distractors']);
  });
});

describe('build failures', () => {
  const base: StudyPackInput = { title: 'Notes', segments: [], format: 'pdf', structure: null, restoredPages: [], seed: 'x' };

  it('fails with no_text for a document without text, and no_content when only noise is left', () => {
    assert.throws(() => buildStudyPack(base), (error: unknown) => error instanceof StudyPackBuildError && error.code === 'no_text');
    const noise = { ...base, segments: [{ index: 0, kind: 'page' as const, label: 'Page 1', text: 'Visit https://example.org\nCopyright 2026 Example Press' }] };
    assert.throws(() => buildStudyPack(noise), (error: unknown) => error instanceof StudyPackBuildError && error.code === 'no_content');
  });

  it('fails with too_large when a pack is over the 2 MB cap', async () => {
    const { input } = await synthetic200();
    const huge = {
      id: 'huge',
      version: '0',
      build: (value: StudyPackInput) => {
        const pack = rulesV1Generator.build(value);
        return { ...pack, removed: Array.from({ length: 30_000 }, () => pack.removed[0]!) };
      },
    };
    assert.throws(() => buildStudyPack(input, huge), (error: unknown) => error instanceof StudyPackBuildError && error.code === 'too_large');
  });
});
