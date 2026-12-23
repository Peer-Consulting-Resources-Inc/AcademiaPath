/** AP-UX-01: the guided "New course" page (program, subject, offering), with the links that open it. */
const en = {
  action: 'New course',
  title: 'New course',
  intro: 'Three steps on one page. The course opens when you create it.',
  managerIntro: 'Prepare a subject of a program you manage. An administrator opens its course in a term.',
  notAllowedTitle: 'You cannot create courses',
  notAllowedDescription: 'Administrators create courses, and program managers prepare the subjects of their programs.',
  step: (n: number, name: string) => `${n}. ${name}`,
  // Steps 1 and 2
  program: 'Program',
  subject: 'Subject',
  programSource: 'Which program?',
  subjectSource: 'Which subject?',
  programOptions: { existing: 'Use an existing one', new: 'Create a new one' },
  subjectOptions: { existing: 'Use an existing one', new: 'Create a new one' },
  chooseProgram: 'Choose a program',
  chooseSubject: 'Choose a subject',
  subjectOfNewProgram: 'A new program has no subjects yet, so create its first one.',
  noSubjects: 'This program has no subjects yet, so create its first one.',
  // Step 3
  offering: 'Offering',
  offeringHint: 'The course for one term. Change any suggestion by typing over it.',
  noTerms: 'There are no terms yet. Create one in the academic structure first.',
  openStructure: 'Open the academic structure',
  draftHint: 'Only the course team sees it.',
  publishedHint: 'Its students can open it.',
  createOpen: 'Create and open the course',
  creating: 'Creating…',
  opening: (title: string) => `“${title}” created. Opening it…`,
  /** A later step failed after these were created. */
  kept: (names: string[]) => `Already created and selected above: ${names.join(', ')}. Fix the problem and try again; nothing is created twice.`,
  // Program managers
  managerOffering: 'Only administrators open a course in a term. Tell an administrator which subject to offer.',
  subjectReady: (title: string) => `“${title}” is ready. An administrator can now open its course in a term.`,
  openSubjects: 'Open Academic management',
};

type NewCourseMessages = typeof en;

const es: NewCourseMessages = {
  action: 'Nuevo curso',
  title: 'Nuevo curso',
  intro: 'Tres pasos en una sola página. El curso se abre al crearlo.',
  managerIntro: 'Prepara una asignatura de un programa que gestionas. Un administrador abre su curso en un periodo.',
  notAllowedTitle: 'No puedes crear cursos',
  notAllowedDescription: 'Los administradores crean cursos y los gestores del programa preparan las asignaturas de sus programas.',
  step: (n, name) => `${n}. ${name}`,
  program: 'Programa',
  subject: 'Asignatura',
  programSource: '¿Qué programa?',
  subjectSource: '¿Qué asignatura?',
  programOptions: { existing: 'Usar uno existente', new: 'Crear uno nuevo' },
  subjectOptions: { existing: 'Usar una existente', new: 'Crear una nueva' },
  chooseProgram: 'Elige un programa',
  chooseSubject: 'Elige una asignatura',
  subjectOfNewProgram: 'Un programa nuevo aún no tiene asignaturas, así que crea la primera.',
  noSubjects: 'Este programa aún no tiene asignaturas, así que crea la primera.',
  offering: 'Curso ofertado',
  offeringHint: 'El curso de un periodo. Para cambiar una sugerencia, escribe encima.',
  noTerms: 'Aún no hay periodos. Primero crea uno en la estructura académica.',
  openStructure: 'Abrir la estructura académica',
  draftHint: 'Solo lo ve el equipo del curso.',
  publishedHint: 'Sus estudiantes pueden abrirlo.',
  createOpen: 'Crear y abrir el curso',
  creating: 'Creando…',
  opening: (title) => `«${title}» creado. Abriéndolo…`,
  kept: (names) => `Ya creado y elegido arriba: ${names.join(', ')}. Corrige el problema e inténtalo de nuevo; nada se crea dos veces.`,
  managerOffering: 'Solo los administradores abren un curso en un periodo. Indica a un administrador qué asignatura ofertar.',
  subjectReady: (title) => `«${title}» está lista. Un administrador ya puede abrir su curso en un periodo.`,
  openSubjects: 'Abrir Gestión académica',
};

export const newCourse = { en, es };
