// JSON schemas mirroring the course home operations in packages/contract/openapi.yaml (AP-PROG-02).
import { activitySchema, CONTENT_TYPES } from './activity-schemas.js';
import { eventSchema, recordingSchema } from './communication-schemas.js';
import { programTypeSchema } from './course-schemas.js';
import { activityProgressSchema, courseProgressSchema } from './progress-schemas.js';
import { resourceFolderSchema } from './resource-schemas.js';
import { studyPackCourseSummarySchema } from './study-pack-schemas.js';

const uuid = { type: 'string', format: 'uuid' } as const;
const text = { type: 'string' } as const;
const nullableText = { type: ['string', 'null'] } as const;
const dateTime = { type: 'string', format: 'date-time' } as const;
const language = { type: 'string', enum: ['en', 'es'] } as const;
const strict = <R extends string, P extends Record<R, unknown>>(required: readonly R[], properties: P) => ({ type: 'object', required, additionalProperties: false, properties }) as const;
const nullable = <T extends object>(schema: T) => ({ anyOf: [schema, { type: 'null' }] }) as const;
const list = <T extends object>(items: T) => ({ type: 'array', items }) as const;

const factValues = {
  questionCount: { type: 'integer', minimum: 1, maximum: 500 },
  timeLimitMinutes: { type: 'integer', minimum: 1, maximum: 600 },
  passPercent: { type: 'integer', minimum: 1, maximum: 100 },
  answersPerQuestion: { type: 'integer', minimum: 2, maximum: 10 },
} as const;
const factKeys = ['questionCount', 'timeLimitMinutes', 'passPercent', 'answersPerQuestion'] as const;

export const examFactsInputSchema = strict(factKeys, factValues);
const examFacts = nullable(
  strict([...factKeys, 'source', 'mockExam'], {
    ...factValues,
    source: { type: 'string', enum: ['mock_exam', 'course_setting'] },
    mockExam: nullable(strict(['activityId', 'title', 'modules'], { activityId: uuid, title: text, modules: { type: 'array', items: text } })),
  }),
);
export const examFactsSchema = strict(['examFacts'], { examFacts });

const classRecordings = strict(['eventId', 'number', 'title', 'allDay', 'startsAt', 'endsAt', 'startDate', 'endDate', 'timeZone', 'recordings'], {
  eventId: uuid,
  number: { type: 'integer' },
  title: text,
  allDay: { type: 'boolean' },
  startsAt: dateTime,
  endsAt: dateTime,
  startDate: nullableText,
  endDate: nullableText,
  timeZone: text,
  recordings: list(recordingSchema),
});

const homeSection = strict(['id', 'title', 'summary', 'position', 'locked', 'status', 'activities', 'folders', 'completion', 'classes', 'studyPack'], {
  id: uuid,
  title: text,
  summary: nullableText,
  position: { type: 'integer' },
  locked: { type: 'boolean' },
  status: { type: ['string', 'null'], enum: ['not_started', 'in_progress', 'done', null] },
  activities: list(activitySchema),
  folders: list(resourceFolderSchema),
  completion: list(activityProgressSchema),
  classes: list(classRecordings),
  studyPack: nullable(studyPackCourseSummarySchema.properties.items.items),
});

export const courseHomeSchema = strict(
  ['courseId', 'programType', 'preview', 'timeZone', 'progress', 'nextClass', 'nextDue', 'sections', 'closingActivityIds', 'study', 'examFacts', 'tackle', 'confusedPairs'],
  {
    courseId: uuid,
    programType: programTypeSchema,
    preview: { type: 'boolean' },
    timeZone: text,
    progress: nullable(courseProgressSchema),
    nextClass: nullable(eventSchema),
    nextDue: nullable(strict(['activityId', 'title', 'dueAt'], { activityId: uuid, title: text, dueAt: dateTime })),
    sections: list(homeSection),
    closingActivityIds: list(uuid),
    study: nullable(
      strict(['moduleCount', 'doneCount', 'sectionCount', 'readCount', 'current', 'practice', 'exam'], {
        moduleCount: { type: 'integer' },
        doneCount: { type: 'integer' },
        sectionCount: { type: 'integer' },
        readCount: { type: 'integer' },
        current: nullable(
          strict(['activityId', 'language', 'moduleId', 'number', 'title', 'readCount', 'sectionCount', 'remainingMinutes', 'nextSection', 'started'], {
            activityId: uuid,
            language,
            moduleId: text,
            number: { type: 'integer' },
            title: text,
            readCount: { type: 'integer' },
            sectionCount: { type: 'integer' },
            remainingMinutes: { type: 'integer' },
            nextSection: nullable(strict(['id', 'title'], { id: text, title: nullableText })),
            started: { type: 'boolean' },
          }),
        ),
        practice: strict(['moduleCount', 'questionCount'], { moduleCount: { type: 'integer' }, questionCount: { type: 'integer' } }),
        exam: nullable(
          strict(['activityId', 'title', 'questionCount', 'timeLimitMinutes', 'passPercent', 'modules'], {
            activityId: uuid,
            title: text,
            questionCount: { type: 'integer' },
            timeLimitMinutes: { type: 'integer' },
            passPercent: { type: 'integer' },
            modules: { type: 'array', items: { type: 'string' } },
          }),
        ),
      }),
    ),
    examFacts,
    tackle: list(strict(['activityId', 'sectionId', 'language', 'title', 'items'], { activityId: uuid, sectionId: text, language, title: text, items: list(text) })),
    confusedPairs: list(
      strict(['id', 'activityId', 'sectionId', 'language', 'items'], {
        id: text,
        activityId: uuid,
        sectionId: text,
        language,
        items: list(strict(['title', 'text'], { title: text, text })),
      }),
    ),
  },
);

export const cheatSheetSchema = strict(['items'], {
  items: list(
    strict(['activityId', 'courseSectionId', 'courseSectionTitle', 'title', 'language', 'cards'], {
      activityId: uuid,
      courseSectionId: uuid,
      courseSectionTitle: text,
      title: text,
      language,
      cards: list(
        strict(['sectionId', 'moduleTitle', 'title', 'keyPoints', 'terms'], {
          sectionId: text,
          moduleTitle: text,
          title: nullableText,
          keyPoints: list(strict(['id', 'text'], { id: text, text })),
          terms: list(strict(['id', 'term', 'definition'], { id: text, term: text, definition: text })),
        }),
      ),
    }),
  ),
});

const neighbour = nullable(strict(['activityId', 'title', 'type', 'sectionId', 'sectionTitle'], { activityId: uuid, title: text, type: { type: 'string', enum: CONTENT_TYPES }, sectionId: uuid, sectionTitle: text }));
export const activityPositionSchema = strict(['position', 'total', 'sectionTitle', 'previous', 'next'], {
  position: { type: 'integer', minimum: 1 },
  total: { type: 'integer', minimum: 1 },
  sectionTitle: text,
  previous: neighbour,
  next: neighbour,
});
export const activityPositionQuerySchema = { type: 'object', additionalProperties: false, properties: { view: { type: 'string', enum: ['student'] } } } as const;
