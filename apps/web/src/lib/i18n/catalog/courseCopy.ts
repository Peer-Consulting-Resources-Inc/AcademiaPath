/** AP-TERM-01: "Copy content from another offering" (course page and the administrators' course page), EN/ES. */
type CountKey =
  | 'sections'
  | 'prerequisites'
  | 'folders'
  | 'lessons'
  | 'links'
  | 'documents'
  | 'quizzes'
  | 'questions'
  | 'assignments'
  | 'rubricTemplates'
  | 'studyPacks'
  | 'certificatePolicy'
  | 'examFacts'
  | 'scormPackages'
  | 'announcements'
  | 'calendarEvents';
type DateKind = 'assignment_due' | 'assignment_late_until' | 'announcement_publish' | 'event_start' | 'event_end';

const en = {
  open: 'Copy content from another offering',
  heading: 'Copy content from another offering',
  intro:
    'Copies the sections, lessons, links, documents (as new copies of the files), quizzes, assignments with their rubrics, rubric templates, study packs, the certificate policy and, between certification courses, the exam facts of another offering into this course. Approved items stay approved; everything else is copied as a draft and later edits go through review as usual.',
  notCopied: 'Never copied: enrollments, submissions, attempts, grades, progress, notes, flashcard progress, messages, forum posts, recordings, issued certificates and the audit history.',
  source: 'Copy from',
  chooseSource: 'Choose an offering',
  sourceOption: (code: string, title: string, term: string, sameSubject: boolean) => `${code} · ${title} — ${term}${sameSubject ? ' (same subject)' : ''}`,
  noSources: 'There is no other course whose content you can edit.',
  loading: 'Loading…',
  includeAnnouncements: (n: number) => `Also copy announcements (${n})`,
  includeEvents: (n: number) => `Also copy calendar events (${n})`,
  append: 'Add after the existing content',
  appendRequired: (n: number) => `This course already has ${n === 1 ? '1 activity' : `${n} activities`}. Tick “Add after the existing content” to copy into it.`,
  publishedWarning: 'This course is published: approved items will be visible to students as soon as they are copied.',
  shift: (days: number, from: string, to: string) =>
    days === 0
      ? 'Both terms start on the same day: dates stay as they are.'
      : `Dates move ${Math.abs(days)} ${Math.abs(days) === 1 ? 'day' : 'days'} ${days > 0 ? 'later' : 'earlier'} (this term starts on ${to}; the source's started on ${from}).`,
  countsHeading: 'What will be copied',
  counts: {
    sections: 'Sections',
    prerequisites: 'Section prerequisites',
    folders: 'Resource folders',
    lessons: 'Lessons',
    links: 'Links',
    documents: 'Documents',
    quizzes: 'Quizzes',
    questions: 'Quiz questions',
    assignments: 'Assignments',
    rubricTemplates: 'Rubric templates',
    studyPacks: 'Study packs',
    certificatePolicy: 'Certificate policy',
    examFacts: 'Exam facts',
    scormPackages: 'SCORM packages',
    announcements: 'Announcements',
    calendarEvents: 'Calendar events',
  } satisfies Record<CountKey, string>,
  sectionsReused: (n: number) => `${n === 1 ? '1 goes' : `${n} go`} into this course's empty ${n === 1 ? 'section' : 'sections'} of the same title.`,
  documentsHeading: 'Documents',
  noDocuments: 'No documents.',
  mainDocument: 'Main study document',
  approved: 'Approved',
  draft: 'Draft',
  packs: { approved: 'Approved study pack', draft: 'Draft study pack', none: 'No study pack' },
  size: (bytes: number) => (bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`),
  datesHeading: 'Dates',
  noDates: 'No dates to move.',
  dateKinds: {
    assignment_due: 'Due',
    assignment_late_until: 'Late submissions until',
    announcement_publish: 'Published',
    event_start: 'Starts',
    event_end: 'Ends',
  } satisfies Record<DateKind, string>,
  approvedVersion: '(approved version)',
  dateChange: (from: string, to: string) => `${from} → ${to}`,
  start: 'Copy content',
  starting: 'Starting…',
  cancel: 'Cancel',
  progressLabel: 'Copying content',
  progress: (done: number, total: number) => `${done} of ${total} steps done`,
  stop: 'Stop',
  resume: 'Resume',
  stopped: (done: number, total: number) => `Stopped after ${done} of ${total} steps. Resume to continue: nothing is copied twice.`,
  failed: 'The copy stopped because of an error. Resume to continue: nothing is copied twice.',
  finished: 'Content copied.',
  skippedHeading: 'Not copied',
  skipReasons: { FILE_MISSING: 'its file is missing from storage', SOURCE_REMOVED: 'removed from the source after the copy started' },
  unfinished: (code: string) => `A copy from ${code} is not finished.`,
  lastCopy: (code: string, date: string) => `Content was copied from ${code} on ${date}.`,
};

type CourseCopyMessages = typeof en;

const es: CourseCopyMessages = {
  open: 'Copiar contenido de otra oferta',
  heading: 'Copiar contenido de otra oferta',
  intro:
    'Copia en este curso las secciones, lecciones, enlaces, documentos (como copias nuevas de los archivos), cuestionarios, tareas con sus rúbricas, plantillas de rúbrica, paquetes de estudio, la política de certificados y, entre cursos de certificación, los datos del examen de otra oferta. Lo aprobado sigue aprobado; lo demás se copia como borrador y los cambios posteriores pasan por revisión como siempre.',
  notCopied: 'Nunca se copian: matrículas, entregas, intentos, calificaciones, progreso, notas, progreso de tarjetas, mensajes, publicaciones del foro, grabaciones, certificados emitidos ni el historial de auditoría.',
  source: 'Copiar de',
  chooseSource: 'Elige una oferta',
  sourceOption: (code, title, term, sameSubject) => `${code} · ${title} — ${term}${sameSubject ? ' (misma asignatura)' : ''}`,
  noSources: 'No hay otro curso cuyo contenido puedas editar.',
  loading: 'Cargando…',
  includeAnnouncements: (n) => `Copiar también los anuncios (${n})`,
  includeEvents: (n) => `Copiar también los eventos del calendario (${n})`,
  append: 'Agregar después del contenido existente',
  appendRequired: (n) => `Este curso ya tiene ${n === 1 ? '1 actividad' : `${n} actividades`}. Marca «Agregar después del contenido existente» para copiar en él.`,
  publishedWarning: 'Este curso está publicado: lo aprobado será visible para los estudiantes en cuanto se copie.',
  shift: (days, from, to) =>
    days === 0
      ? 'Ambos periodos empiezan el mismo día: las fechas no cambian.'
      : `Las fechas se mueven ${Math.abs(days)} ${Math.abs(days) === 1 ? 'día' : 'días'} ${days > 0 ? 'después' : 'antes'} (este periodo empieza el ${to}; el de origen empezó el ${from}).`,
  countsHeading: 'Qué se copiará',
  counts: {
    sections: 'Secciones',
    prerequisites: 'Requisitos entre secciones',
    folders: 'Carpetas de recursos',
    lessons: 'Lecciones',
    links: 'Enlaces',
    documents: 'Documentos',
    quizzes: 'Cuestionarios',
    questions: 'Preguntas de cuestionario',
    assignments: 'Tareas',
    rubricTemplates: 'Plantillas de rúbrica',
    studyPacks: 'Paquetes de estudio',
    certificatePolicy: 'Política de certificados',
    examFacts: 'Datos del examen',
    scormPackages: 'Paquetes SCORM',
    announcements: 'Anuncios',
    calendarEvents: 'Eventos del calendario',
  },
  sectionsReused: (n) => `${n === 1 ? '1 va' : `${n} van`} a ${n === 1 ? 'la sección vacía' : 'las secciones vacías'} de este curso con el mismo título.`,
  documentsHeading: 'Documentos',
  noDocuments: 'No hay documentos.',
  mainDocument: 'Documento de estudio principal',
  approved: 'Aprobado',
  draft: 'Borrador',
  packs: { approved: 'Paquete de estudio aprobado', draft: 'Paquete de estudio en borrador', none: 'Sin paquete de estudio' },
  size: (bytes) => (bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`),
  datesHeading: 'Fechas',
  noDates: 'No hay fechas que mover.',
  dateKinds: {
    assignment_due: 'Vence',
    assignment_late_until: 'Entregas tardías hasta',
    announcement_publish: 'Publicado',
    event_start: 'Empieza',
    event_end: 'Termina',
  },
  approvedVersion: '(versión aprobada)',
  dateChange: (from, to) => `${from} → ${to}`,
  start: 'Copiar contenido',
  starting: 'Iniciando…',
  cancel: 'Cancelar',
  progressLabel: 'Copiando contenido',
  progress: (done, total) => `${done} de ${total} pasos hechos`,
  stop: 'Detener',
  resume: 'Reanudar',
  stopped: (done, total) => `Detenida después de ${done} de ${total} pasos. Reanuda para continuar: nada se copia dos veces.`,
  failed: 'La copia se detuvo por un error. Reanuda para continuar: nada se copia dos veces.',
  finished: 'Contenido copiado.',
  skippedHeading: 'No copiado',
  skipReasons: { FILE_MISSING: 'falta su archivo en el almacenamiento', SOURCE_REMOVED: 'se eliminó del origen después de iniciar la copia' },
  unfinished: (code) => `Una copia desde ${code} no ha terminado.`,
  lastCopy: (code, date) => `Se copió contenido desde ${code} el ${date}.`,
};

export const courseCopy = { en, es };
