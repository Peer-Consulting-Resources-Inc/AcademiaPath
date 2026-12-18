/**
 * AP-STUDY-07B rules-v1 1.3.0 on synthetic sentences and documents: a definition before "called/known as X" without its
 * leading transition and first-person phrasing (or no term at all when nothing defining is left), the last noun phrase
 * in "X, which is a Y", "The reason why …" never a definition, "Let's …" lines as transitions, and proper nouns the
 * module mentions only once (a show or a game in an anecdote) out of key terms and key points. Also the syllabus
 * follow-ups: "vs." never splits a topic, and info-box lines ("Duration: 24 hours") are dropped. Synthetic text only.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { DocumentSegment } from '../../src/db/schema/index.js';
import {
  definitionOf,
  extractTerms,
  isKeyPointCandidate,
  lastNounPhrase,
  lowercaseVocabulary,
  offTopicTerm,
  properNounTerm,
  reverseDefinitionOf,
  sentenceRecords,
  shapeDefinitionOf,
  stripLeadIn,
} from '../../src/study-packs/content.js';
import { buildStudyPack, rulesV1Generator } from '../../src/study-packs/generator.js';
import { detectSyllabus, splitTopics } from '../../src/syllabus/detect.js';

const record = (text: string) => ({ text, source: { segmentIndex: 0, label: 'Page 1', page: 1 }, sectionId: 'm1s1', order: 0, first: false, terms: new Set(text.toLowerCase().match(/[a-záéíóúñ]{4,}/g) ?? []) });
const section = (texts: string[]) => {
  const blocks = texts.map((text, index) => ({ id: `b${index}`, kind: 'paragraph' as const, text, source: { segmentIndex: 0, label: 'Page 1', page: 1 } }));
  return { id: 'm1s1', title: 'Basics', blocks, records: sentenceRecords(blocks, 'm1s1', 0) };
};
const pages = (texts: string[][]): DocumentSegment[] => texts.map((lines, index) => ({ index, kind: 'page', label: `Page ${index + 1}`, text: lines.join('\n') }));

describe('AP-STUDY-07B rules-v1 1.3.0', () => {
  it('records version 1.3.0', () => {
    assert.equal(rulesV1Generator.version, '1.3.0');
  });

  it('1. a definition before "called/known as X" drops a leading transition and first-person phrasing; no term when nothing defining is left', () => {
    assert.equal(reverseDefinitionOf('To do this, we will use a special neural network called a convolutional neural network.', null), null);
    assert.deepEqual(reverseDefinitionOf('To do this, we use a grid of small filters that scans every patch of an image called a convolutional layer.', null), {
      term: 'convolutional layer',
      definition: 'A grid of small filters that scans every patch of an image.',
      quote: 'To do this, we use a grid of small filters that scans every patch of an image called a convolutional layer.',
    });
    assert.deepEqual(reverseDefinitionOf('Para ello, usaremos una técnica que agrupa datos parecidos sin usar etiquetas llamada agrupamiento.', null)?.definition, 'Una técnica que agrupa datos parecidos sin usar etiquetas.');
    assert.equal(stripLeadIn('To do this, we will use a special neural network'), 'a special neural network');
    assert.equal(stripLeadIn('a tool that counts visitors'), 'a tool that counts visitors', 'nothing to drop');
    // Through extraction: the term is gone, nothing starts "To do this, we will use…".
    const terms = extractTerms([section(['To do this, we will use a special neural network called a convolutional neural network.'])]);
    assert.deepEqual(terms.map((term) => term.term), []);
  });

  it('2. in "X, which is a/an Y" the term is X’s last noun phrase', () => {
    assert.deepEqual(shapeDefinitionOf('Others are operated using an API, which is a tool that lets two programs exchange data.'), {
      term: 'API',
      alias: null,
      definition: 'a tool that lets two programs exchange data.',
    });
    assert.equal(shapeDefinitionOf('Otros funcionan mediante una API, que es una herramienta que permite a dos programas intercambiar datos.')?.term, 'API');
    assert.equal(lastNounPhrase('The model reads a grid of pixels'), 'grid of pixels', '"of" stays inside the phrase');
    assert.equal(lastNounPhrase('Machine learning'), 'Machine learning');
    assert.equal(shapeDefinitionOf('Machine learning, which is a field of computer science, studies programs that improve with data.')?.term, 'Machine learning', 'unchanged when X is one noun phrase');
  });

  it('3. "The reason why X is/are …" is never a definition', () => {
    assert.equal(definitionOf('The reason why neural networks are popular is that they learn patterns from large amounts of data.'), null);
    assert.equal(definitionOf('La razón por la que las redes son populares es que aprenden patrones de muchos datos.'), null);
    assert.equal(shapeDefinitionOf('The reason why, which is a common question, matters to every learner in the course.'), null);
    assert.deepEqual(extractTerms([section(['The reason why neural networks are popular is that they learn patterns from large amounts of data.'])]), []);
  });

  it('4. recap and takeaway lines that start "Let’s …" are transitions', () => {
    for (const text of ["Let's review the three stages of the data pipeline before the exercise.", 'Let us compare both approaches with the same small dataset.', 'Vamos a repasar las tres etapas del flujo de datos antes del ejercicio.', 'Veamos cómo se comparan ambos enfoques con los mismos datos.']) {
      assert.equal(isKeyPointCandidate(record(text)), false, text);
    }
    assert.equal(isKeyPointCandidate(record('The data pipeline moves raw records through cleaning, checking and storage.')), true);
  });

  it('5. a proper noun the module mentions once (a show, a game) is neither a key term nor a key point; a concept or a repeated name stays', () => {
    const vocabulary = lowercaseVocabulary(['students watched a series about a game', 'platform for data']);
    assert.equal(properNounTerm('Tidewater Tales', 'A television series that many students watched last year.', vocabulary), true);
    assert.equal(properNounTerm('Blockcraft', 'A video game where players build whole worlds from blocks.', vocabulary), true);
    assert.equal(properNounTerm('Overfitting', 'A problem where a model learns the noise of the training data.', vocabulary), false, 'a concept');
    assert.equal(properNounTerm('API', 'An interface that lets two programs exchange data.', vocabulary), false, 'acronyms are concepts');
    const texts = ['Datapond is a platform where people share datasets and compete on models.', 'Students download the sample data from Datapond.'];
    assert.equal(offTopicTerm({ bare: 'Datapond', definition: 'A platform where people share datasets and compete on models.', glossary: false }, texts, vocabulary), false, 'mentioned twice');

    // In a built pack: the anecdote's show and game are gone from key terms and key points; the concepts stay.
    const segments = pages([
      ['1 Learning from data'],
      [
        'Learning from data',
        'Overfitting is a problem where a model learns the noise of the training data instead of the real pattern.',
        'Tidewater Tales is a television series that many students in the class watched last year.',
        'Blockcraft is a video game where players build whole worlds out of simple blocks.',
        'Validation data is a separate set of examples that checks how well a model generalises.',
        'A model that scores well on validation data usually performs well on new examples.',
        'Datapond is a platform where people share datasets and compete on prediction models.',
        'Students download the sample data for every exercise from Datapond before the class.',
        'Regularisation is a technique that penalises complex models to reduce overfitting on small datasets.',
        'Cross-validation is a method that repeats the split of the data several times to estimate error.',
      ],
    ]);
    const { pack } = buildStudyPack({ title: 'Data', segments, format: 'pdf', structure: null, restoredPages: [], seed: 'ap-study-07b' });
    const terms = pack.modules.flatMap((module) => module.keyTerms.map((term) => term.term));
    assert.ok(!terms.includes('Tidewater Tales') && !terms.includes('Blockcraft'), terms.join(', '));
    assert.ok(terms.includes('Overfitting') && terms.includes('Datapond'), terms.join(', '));
    const points = pack.modules.flatMap((module) => [module.keyTakeaway, ...module.keyPoints, ...module.sections.flatMap((part) => part.keyPoints)]).filter(Boolean).map((point) => point!.text);
    assert.ok(points.length > 0);
    assert.ok(!points.some((text) => /Tidewater Tales|Blockcraft/.test(text)), points.join(' | '));
  });
});

describe('AP-STUDY-07B syllabus follow-ups', () => {
  it('never splits a topic at "vs."', () => {
    assert.deepEqual(splitTopics('Supervised vs. unsupervised learning'), ['Supervised vs. unsupervised learning']);
    assert.deepEqual(splitTopics('Comparing simple models vs. Deep networks in production'), ['Comparing simple models vs. Deep networks in production']);
    assert.deepEqual(splitTopics('Batch versus Streaming pipelines for daily reports'), ['Batch versus Streaming pipelines for daily reports']);
    // The other splits still apply.
    assert.deepEqual(splitTopics('Cleaning records and removing duplicates Handling missing values in tables'), ['Cleaning records and removing duplicates', 'Handling missing values in tables']);
  });

  it('drops info-box lines ("Duration: 24 hours", "Precio: S/ 450") from topics and from the unused parts', () => {
    for (const [lines, info] of [
      [
        ['Course Syllabus: Practical Data Skills', 'Type of course: Online, self-paced', 'Certification code: PDS-100', 'Duration: 24 hours', 'Price: USD 300', 'Language: English', 'Level: Beginner', 'Module 1: Foundations', '- Reading tables and charts', 'Duration: 6 hours', 'Module 2: Preparing Data', '- Cleaning records'],
        /Type of course|Certification code|Duration|Price|Language|Level/,
      ],
      [
        ['Sílabo: Habilidades con Datos', 'Tipo de curso: Virtual', 'Código de certificación: HD-100', 'Duración: 24 horas', 'Precio: S/ 450', 'Idioma: Español', 'Nivel: Básico', 'Módulo 1: Fundamentos', '- Lectura de tablas', 'Módulo 2: Preparación de Datos', '- Limpieza de registros'],
        /Tipo de curso|Código|Duración|Precio|Idioma|Nivel/,
      ],
    ] as const) {
      const result = detectSyllabus(pages([[...lines]]), null);
      assert.deepEqual(result.modules.map((module) => module.number), [1, 2]);
      const everything = JSON.stringify({ modules: result.modules.map((module) => [module.title, module.topics]), unused: result.unused.map((part) => [part.title, part.lines]) });
      assert.doesNotMatch(everything, info, everything);
    }
  });
});
