/**
 * AP-REBUILD-01 C1: a document is one module for the student (its chapters group the sections), junk words are never terms
 * students see, the course's other modules help with wrong answers, and the mock exam draws on the whole course. Pure
 * functions, made-up text only.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { courseMockExam, examBank, packOfQuestion } from '../../src/study-packs/course-exam.js';
import { buildStudyPack } from '../../src/study-packs/generator.js';
import { studentPack } from '../../src/study-packs/student-pack.js';
import type { CourseTerm, StudyPack, StudyPackInput } from '../../src/study-packs/types.js';
import { studentModule, studentOutline } from '../../src/study-packs/views.js';
import { weakTermReason } from '../../src/study-packs/weak-terms.js';
import { slideDeckManual } from '../helpers/study-pack-fixtures.js';

const input = (segments: StudyPackInput['segments'], courseTerms?: CourseTerm[]): StudyPackInput => ({ title: 'Guide', format: 'pdf', seed: 'seed', segments, structure: null, restoredPages: [], ...(courseTerms ? { courseTerms } : {}) });
const deck = () => buildStudyPack(input(slideDeckManual().segments)).pack;

describe('the pack students read', () => {
  it('has one module, named after the course section, with every chapter’s sections, terms and questions', () => {
    const pack = deck();
    assert.ok(pack.modules.length > 1);
    const read = studentPack(pack, 'Service basics');
    const { modules } = studentOutline(read);
    assert.deepEqual(modules.map((module) => [module.id, module.number, module.title]), [['m1', 1, 'Service basics']]);
    const [module] = modules;
    assert.deepEqual(module!.sections.map((section) => section.id), pack.modules.flatMap((chapter) => chapter.sections.map((section) => section.id)), 'ids stay, so progress and notes keep their place');
    assert.deepEqual([...new Set(module!.sections.map((section) => section.chapter))], pack.modules.map((chapter) => chapter.title));
    assert.ok(module!.sections.every((section) => section.title));
    assert.equal(module!.readingMinutes, pack.modules.reduce((sum, chapter) => sum + chapter.readingMinutes, 0));
    const shown = studentModule(read, 'm1')!;
    assert.equal(shown.questions.length, module!.questionCount);
    assert.ok(shown.keyPoints.length <= 6 && new Set(shown.keyPoints.map((point) => point.text)).size === shown.keyPoints.length);
    assert.ok(shown.keyPoints.every((point) => point.text !== shown.keyTakeaway?.text));
    assert.equal(studentModule(read, 'm2'), null);
  });

  it('leaves out excluded chapters and sections with nothing to read; a pack with nothing left has no module', () => {
    const pack = structuredClone(deck()) as StudyPack;
    const [first, second] = pack.modules as [StudyPack['modules'][number], StudyPack['modules'][number]];
    first.excluded = true;
    const label = second.sections[0]!;
    label.cards = [{ id: 'c', words: 2, blocks: [{ id: 'b', kind: 'paragraph', text: 'Chapter 9', source: label.source }] }];
    const kept = studentOutline(studentPack(pack, 'M')).modules[0]!.sections.map((section) => section.id);
    assert.ok(first.sections.every((section) => !kept.includes(section.id)));
    assert.ok(!kept.includes(label.id));
    assert.equal(kept.length, pack.modules.slice(1).flatMap((chapter) => chapter.sections).length - 1);
    for (const chapter of pack.modules) chapter.excluded = true;
    assert.deepEqual(studentPack(pack, 'M').modules, []);
  });

  it('the first section always has a title: its chapter’s, or the module’s own in a document without titles', () => {
    const pack = structuredClone(deck()) as StudyPack;
    pack.modules = pack.modules.slice(0, 1);
    const [chapter] = pack.modules as [StudyPack['modules'][number]];
    const first = (value: StudyPack) => studentOutline(studentPack(value, 'Service basics')).modules[0]!.sections[0]!.title;
    assert.equal(first(pack), chapter.sections[0]!.title);
    // Packs built before 1.7.0 have none there.
    chapter.sections[0]!.title = null;
    assert.equal(first(pack), chapter.title);
    const text = (value: string) => ({ index: 0, kind: 'page' as const, label: 'Page 1', text: value });
    const plain = buildStudyPack({ ...input([text('A tide gauge is an instrument that records the height of the water at a fixed place during the day.')]), title: 'scan-0042' }).pack;
    assert.deepEqual(plain.modules.map((module) => [module.title, module.sections.map((section) => section.title)]), [['scan-0042', ['scan-0042']]]);
    assert.equal(first(plain), 'Service basics');
  });

  it('a document of one chapter names no chapters', () => {
    const pack = structuredClone(deck()) as StudyPack;
    pack.modules = pack.modules.slice(0, 1);
    assert.ok(studentOutline(studentPack(pack, 'M')).modules[0]!.sections.every((section) => section.chapter === null));
  });
});

describe('junk terms', () => {
  it('words that judge, count or link are never shown, whatever the headings or the glossary say', () => {
    const definition = 'Good is the level of service that most keepers expect during a quiet night.';
    for (const term of ['Good', 'Next', 'Important', 'Bueno', 'Siguiente', 'Primero']) {
      assert.equal(weakTermReason({ term, definition: definition.replace('Good', term), edited: false }, { topics: [term], glossary: true }), 'common_word', term);
    }
    assert.equal(weakTermReason({ term: 'Good', definition, edited: true }, { topics: [], glossary: false }), null, 'the course team decides');
  });
});

/** A short document with a single key term: too few for the usual four options. */
const FEW: StudyPackInput['segments'] = [
  {
    index: 0,
    kind: 'page',
    label: 'Page 1',
    text: [
      'Beacon Records',
      'A beacon ledger is the written record of every lamp that keepers light during the night.',
      'Keepers read it again at dawn and pass it to the next shift before they leave the tower.',
      'The ledger stays in the dry room so that its pages last for many winters of service.',
      'Visitors may look at the old volumes when the station is open on summer weekends.',
    ].join('\n'),
  },
];
const COURSE_TERMS: CourseTerm[] = [
  ['Harbour log', 'the daily list of every ship that enters or leaves the harbour during the day'],
  ['Fog signal', 'the loud horn that warns ships about the rocks when nobody can see the light'],
  ['Storm chart', 'the printed map that shows where the wind will grow during the following hours'],
  ['Rescue plan', 'the agreed set of steps that crews follow when a boat asks for help at sea'],
].map(([term, text]) => ({ term: term!, definition: `${term} is ${text}.`, quote: `${term} is ${text}.`, language: 'en' }));

describe('the terms of the course’s other modules', () => {
  it('give wrong answers to a module with few terms of its own, and never become its terms', () => {
    const alone = buildStudyPack(input(FEW)).pack;
    assert.deepEqual(alone.modules.flatMap((module) => module.keyTerms.map((term) => term.term.toLowerCase())), ['beacon ledger']);
    assert.equal(alone.modules.flatMap((module) => module.questions).length, 0, 'one term alone cannot be asked');
    const { pack } = buildStudyPack(input(FEW, COURSE_TERMS));
    const questions = pack.modules.flatMap((module) => module.questions);
    assert.ok(questions.length > 0);
    assert.deepEqual(pack.modules.flatMap((module) => module.keyTerms), alone.modules.flatMap((module) => module.keyTerms));
    for (const question of questions) {
      assert.equal(new Set(question.options).size, 4);
      assert.ok(question.explanations[question.correct]!.source, 'the right answer has its page');
      assert.ok(question.explanations.every((entry, index) => index === question.correct || entry.source === null), 'a term of another module has no page here');
    }
    assert.equal(buildStudyPack(input(FEW, COURSE_TERMS.map((term) => ({ ...term, language: 'es' as const })))).pack.modules[0]!.questions.length, 0, 'only terms in the document’s language');
    // The same input still gives the same bytes.
    assert.equal(buildStudyPack(input(FEW, COURSE_TERMS)).sha256, buildStudyPack(input(FEW, structuredClone(COURSE_TERMS))).sha256);
  });
});

describe('the course’s mock exam', () => {
  const pack = studentPack(deck(), 'One');
  const packs = (['a', 'b'] as const).map((id) => ({ packId: id, activityId: `doc-${id}`, pack }));

  it('draws on every module; questions of another document carry its pack', () => {
    const bank = examBank(packs, 'a');
    assert.equal(bank.length, 2 * studentOutline(pack).modules[0]!.questionCount);
    assert.equal(new Set(bank.map((entry) => entry.question.id)).size, bank.length);
    assert.deepEqual([...new Set(bank.map((entry) => packOfQuestion(entry.question.id)))], [null, 'b']);
    assert.deepEqual([courseMockExam(packs).modules, courseMockExam([])], [['One', 'One'], { questionCount: 0, timeLimitMinutes: 60, passPercent: 65, modules: [] }]);
  });

  it('uses the usual settings until the course team changes those of a document', () => {
    const { questionCount, timeLimitMinutes, passPercent } = courseMockExam(packs);
    assert.deepEqual([questionCount <= 40, timeLimitMinutes, passPercent], [true, 60, 65]);
    const changed = { ...pack, mockExam: { ...pack.mockExam, questionCount: 7, timeLimitMinutes: 20, passPercent: 80 } };
    assert.deepEqual(courseMockExam([{ pack }, { pack: changed }]), { questionCount: 7, timeLimitMinutes: 20, passPercent: 80, modules: ['One', 'One'] });
  });
});
