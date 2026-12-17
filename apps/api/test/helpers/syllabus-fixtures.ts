/**
 * AP-SETUP-01 synthetic syllabi (invented course, own wording; no third-party syllabus text). Each has the syllabus's
 * own parts (title, introduction, audience, prerequisites, certification, exam), run-together topics, a module heading
 * joined into a body line, a list of sessions inside a module, and a running footer with page numbers.
 */
import type { DocumentSegment } from '../../src/db/schema/index.js';
import { makeStructuredPdf } from './study-pack-fixtures.js';

type Syllabus = { pages: string[][]; footer: string };

const EN: Syllabus = {
  footer: 'Practical Data Skills · Course syllabus',
  pages: [
    [
      'Course Syllabus: Practical Data Skills',
      'Introduction',
      'This course teaches the everyday data skills that analysts use at work.',
      'Target audience',
      'Analysts, coordinators and managers who work with spreadsheets.',
      'Prerequisites',
      'Basic spreadsheet use and comfort with simple arithmetic.',
    ],
    [
      'Module 1: Foundations of Data Analysis',
      '• What data analysis is and why it matters',
      '• Types of data and their uses Collecting data from surveys and sensors',
      '• Asking clear questions before looking at the data',
    ],
    [
      'The first module ends with a short quiz on the basic terms. Module 2: Preparing Data Cleaning records and removing duplicates',
      '• Handling missing values',
      '• Checking data quality. Documenting every change in a log.',
    ],
    [
      'Module 3: Analysing and Presenting Results',
      'Session 1: Descriptive statistics',
      'Session 2: Charts that tell a story Session 3: Building a simple dashboard',
      'Session 4: Presenting results to managers',
      'Final evaluation',
    ],
    [
      'Certification',
      'Learners who pass the final evaluation receive a digital certificate.',
      'Exam',
      'The exam has 40 multiple-choice questions and lasts 60 minutes.',
    ],
  ],
};

const ES: Syllabus = {
  footer: 'Habilidades Prácticas con Datos · Sílabo',
  pages: [
    [
      'Sílabo: Habilidades Prácticas con Datos',
      'Introducción',
      'Este curso enseña las habilidades con datos que se usan a diario en el trabajo.',
      'Público objetivo',
      'Analistas, coordinadores y jefes que trabajan con hojas de cálculo.',
      'Requisitos previos',
      'Manejo básico de hojas de cálculo y de operaciones simples.',
    ],
    [
      'Unidad 1: Fundamentos del Análisis de Datos',
      '• Qué es el análisis de datos y para qué sirve',
      '• Tipos de datos y sus usos Recolección de datos con encuestas y sensores',
      '• Preguntas claras antes de mirar los datos',
    ],
    [
      'La primera unidad termina con una breve evaluación de los conceptos básicos. Unidad 2: Preparación de Datos Limpieza de registros y eliminación de duplicados',
      '• Tratamiento de valores faltantes',
      '• Revisión de la calidad de los datos. Registro de cada cambio en una bitácora.',
    ],
    [
      'Unidad 3: Análisis y Presentación de Resultados',
      'Sesión 1: Estadística descriptiva',
      'Sesión 2: Gráficos que cuentan una historia Sesión 3: Construcción de un tablero simple',
      'Sesión 4: Presentación de resultados a la gerencia',
      'Evaluación final',
    ],
    [
      'Certificación',
      'Quienes aprueben la evaluación final reciben un certificado digital.',
      'Examen',
      'El examen tiene 40 preguntas de opción múltiple y dura 60 minutos.',
    ],
  ],
};

/** The pages with the running footer and a page number at the bottom of each. */
const withNoise = ({ pages, footer }: Syllabus) => pages.map((lines, index) => [...lines, footer, String(index + 1)]);

/** Text-only segments, as extraction returns them for a PDF. */
export function syllabusSegments(locale: 'en' | 'es'): DocumentSegment[] {
  return withNoise(locale === 'en' ? EN : ES).map((lines, index) => ({ index, kind: 'page', label: `Page ${index + 1}`, text: lines.join('\n') }));
}

/** The syllabus as a PDF (Helvetica, Latin-1 text: its bullets are written as "- "), for upload tests. */
export function syllabusPdf(locale: 'en' | 'es'): Buffer {
  return makeStructuredPdf(
    withNoise(locale === 'en' ? EN : ES).map((lines) => lines.map((line, index) => {
      const text = line.replace(/^• /, '- ');
      return index === 0 ? { text, size: 13, bold: true } : text;
    })),
  );
}

/** What the rules should find in each syllabus. */
export const SYLLABUS_EXPECTED = {
  en: {
    modules: [
      {
        number: 1,
        title: 'Foundations of Data Analysis',
        topics: [
          'What data analysis is and why it matters',
          'Types of data and their uses',
          'Collecting data from surveys and sensors',
          'Asking clear questions before looking at the data',
          'The first module ends with a short quiz on the basic terms.',
        ],
      },
      { number: 2, title: 'Preparing Data', topics: ['Cleaning records and removing duplicates', 'Handling missing values', 'Checking data quality.', 'Documenting every change in a log.'] },
      {
        number: 3,
        title: 'Analysing and Presenting Results',
        topics: ['Session 1: Descriptive statistics', 'Session 2: Charts that tell a story', 'Session 3: Building a simple dashboard', 'Session 4: Presenting results to managers', 'Final evaluation'],
      },
    ],
    unused: ['Course Syllabus: Practical Data Skills', 'Introduction', 'Target audience', 'Prerequisites', 'Certification', 'Exam'],
  },
  es: {
    modules: [
      {
        number: 1,
        title: 'Fundamentos del Análisis de Datos',
        topics: [
          'Qué es el análisis de datos y para qué sirve',
          'Tipos de datos y sus usos',
          'Recolección de datos con encuestas y sensores',
          'Preguntas claras antes de mirar los datos',
          'La primera unidad termina con una breve evaluación de los conceptos básicos.',
        ],
      },
      {
        number: 2,
        title: 'Preparación de Datos',
        topics: ['Limpieza de registros y eliminación de duplicados', 'Tratamiento de valores faltantes', 'Revisión de la calidad de los datos.', 'Registro de cada cambio en una bitácora.'],
      },
      {
        number: 3,
        title: 'Análisis y Presentación de Resultados',
        topics: ['Sesión 1: Estadística descriptiva', 'Sesión 2: Gráficos que cuentan una historia', 'Sesión 3: Construcción de un tablero simple', 'Sesión 4: Presentación de resultados a la gerencia', 'Evaluación final'],
      },
    ],
    unused: ['Sílabo: Habilidades Prácticas con Datos', 'Introducción', 'Público objetivo', 'Requisitos previos', 'Certificación', 'Examen'],
  },
};
