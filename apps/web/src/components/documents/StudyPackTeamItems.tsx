'use client';

import { useId, useState, type FormEvent } from 'react';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { QuestionTextImport } from '@/components/quizzes/QuestionTextImport';
import { useCsrfAction } from '@/components/session/useCsrfAction';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { SelectField, TextField } from '@/components/ui/Field';
import { api } from '@/lib/api/endpoints';
import type { StudyPack, StudyPackStaffView } from '@/lib/api/types';

const LETTERS = ['A', 'B', 'C', 'D'];
const EXAM = 'exam';

/**
 * AP-STUDY-07B the course team's own key terms and questions in a draft study pack: "Add key term", "Add question" (to a
 * module or the mock-exam bank), "Import questions" (Aiken or CSV, the quiz import's preview → apply), and the items a
 * rebuild left without a module, to move. Everything is decided by the API (drafts only, content editors only); added
 * items are marked "added by the course team" and go through the usual review.
 */
export function StudyPackTeamItems({
  courseId,
  activityId,
  revision,
  pack,
  onView,
  reload,
}: {
  courseId: string;
  activityId: string;
  revision: number;
  pack: StudyPack;
  onView: (view: StudyPackStaffView) => void;
  reload: () => Promise<void>;
}) {
  const { t } = useLocale();
  const m = t.studyPacks.team;
  const modules = pack.modules.map((module) => ({ value: module.id, label: m.moduleOption(module.number, module.title) }));
  const targets = [...modules, { value: EXAM, label: m.examBank }];
  const [importTarget, setImportTarget] = useState(modules[0]?.value ?? EXAM);
  const unplaced = pack.unplaced ?? [];
  return (
    <section aria-labelledby="study-pack-team-heading" className="space-y-3 rounded-lg border border-slate-200 p-3" data-testid="study-pack-team">
      <h3 id="study-pack-team-heading" className="text-base font-semibold text-slate-900">
        {m.heading}
      </h3>
      <p className="text-xs text-slate-500">{m.intro}</p>
      <details className="rounded-md border border-slate-100 p-2" data-testid="team-add-term">
        <summary className="cursor-pointer text-sm font-medium text-slate-800">{m.addTerm}</summary>
        <AddTermForm courseId={courseId} activityId={activityId} revision={revision} modules={modules} onView={onView} />
      </details>
      <details className="rounded-md border border-slate-100 p-2" data-testid="team-add-question">
        <summary className="cursor-pointer text-sm font-medium text-slate-800">{m.addQuestion}</summary>
        <AddQuestionForm courseId={courseId} activityId={activityId} revision={revision} targets={targets} onView={onView} />
      </details>
      <details className="rounded-md border border-slate-100 p-2" data-testid="team-import">
        <summary className="cursor-pointer text-sm font-medium text-slate-800">{m.importQuestions}</summary>
        <div className="mt-2 space-y-2">
          <SelectField id="team-import-target" label={m.target} value={importTarget} onChange={(event) => setImportTarget(event.target.value)} options={targets} />
          <QuestionTextImport
            courseId={courseId}
            hint={m.importHint}
            send={(body, csrf) => api.importStudyPackQuestions(courseId, activityId, { ...body, target: importTarget, ...(body.mode === 'apply' ? { revision } : {}) }, csrf)}
            onImported={reload}
          />
        </div>
      </details>
      {unplaced.length ? <UnplacedList courseId={courseId} activityId={activityId} revision={revision} pack={pack} onView={onView} /> : null}
    </section>
  );
}

function AddTermForm({ courseId, activityId, revision, modules, onView }: { courseId: string; activityId: string; revision: number; modules: Array<{ value: string; label: string }>; onView: (view: StudyPackStaffView) => void }) {
  const { t } = useLocale();
  const m = t.studyPacks.team;
  const e = t.studyPacks.editor;
  const id = useId();
  const [moduleId, setModuleId] = useState(modules[0]?.value ?? '');
  const [term, setTerm] = useState('');
  const [definition, setDefinition] = useState('');
  const [page, setPage] = useState('');
  const { run, pending, result } = useCsrfAction();
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const pageNumber = page.trim() ? Number(page) : undefined;
    const view = await run(
      (csrf) => api.addStudyPackTerm(courseId, activityId, { revision, moduleId, term: term.trim(), definition: definition.trim(), ...(pageNumber ? { page: pageNumber } : {}) }, csrf),
      () => m.termAdded(term.trim()),
    );
    if (view) {
      onView(view);
      setTerm('');
      setDefinition('');
      setPage('');
    }
  };
  return (
    <form noValidate onSubmit={(event) => void submit(event)} className="mt-2 space-y-2">
      <SelectField id={`${id}-module`} label={m.module} value={moduleId} onChange={(event) => setModuleId(event.target.value)} options={modules} />
      <TextField id={`${id}-term`} label={e.term} value={term} maxLength={120} onChange={(event) => setTerm(event.target.value)} />
      <div>
        <label htmlFor={`${id}-definition`} className="block text-sm font-medium text-slate-800">
          {e.definition}
        </label>
        <textarea id={`${id}-definition`} rows={2} maxLength={1000} value={definition} onChange={(event) => setDefinition(event.target.value)} className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm" />
      </div>
      <TextField id={`${id}-page`} label={m.page} type="number" inputMode="numeric" min={1} value={page} hint={m.pageHint} onChange={(event) => setPage(event.target.value)} />
      {result ? <Alert tone={result.tone}>{result.message}</Alert> : null}
      <Button type="submit" size="sm" disabled={pending || !term.trim() || !definition.trim() || !moduleId}>
        {m.addTerm}
      </Button>
    </form>
  );
}

function AddQuestionForm({ courseId, activityId, revision, targets, onView }: { courseId: string; activityId: string; revision: number; targets: Array<{ value: string; label: string }>; onView: (view: StudyPackStaffView) => void }) {
  const { t } = useLocale();
  const m = t.studyPacks.team;
  const e = t.studyPacks.editor;
  const id = useId();
  const empty = () => ({ prompt: '', options: ['', '', '', ''], explanations: ['', '', '', ''], correct: 0, page: '' });
  const [target, setTarget] = useState(targets[0]?.value ?? EXAM);
  const [draft, setDraft] = useState(empty);
  const { run, pending, result } = useCsrfAction();
  const complete = draft.prompt.trim() && draft.options.every((option) => option.trim());
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const pageNumber = draft.page.trim() ? Number(draft.page) : undefined;
    const view = await run(
      (csrf) =>
        api.addStudyPackQuestion(
          courseId,
          activityId,
          {
            revision,
            target,
            prompt: draft.prompt.trim(),
            options: draft.options.map((option) => option.trim()),
            correct: draft.correct,
            explanations: draft.explanations.map((text) => text.trim() || null),
            ...(pageNumber ? { page: pageNumber } : {}),
          },
          csrf,
        ),
      () => m.questionAdded,
    );
    if (view) {
      onView(view);
      setDraft(empty());
    }
  };
  return (
    <form noValidate onSubmit={(event) => void submit(event)} className="mt-2 space-y-2">
      <SelectField id={`${id}-target`} label={m.target} value={target} onChange={(event) => setTarget(event.target.value)} options={targets} />
      <div>
        <label htmlFor={`${id}-prompt`} className="block text-sm font-medium text-slate-800">
          {e.prompt}
        </label>
        <textarea id={`${id}-prompt`} rows={2} maxLength={2000} value={draft.prompt} onChange={(event) => setDraft({ ...draft, prompt: event.target.value })} className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm" />
      </div>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium text-slate-800">{e.correct}</legend>
        {draft.options.map((option, index) => (
          <div key={index} className="space-y-1 rounded-md bg-slate-50 p-2">
            <div className="flex items-center gap-2">
              <input type="radio" name={`${id}-correct`} checked={draft.correct === index} onChange={() => setDraft({ ...draft, correct: index })} aria-label={`${e.correct}: ${LETTERS[index]}`} />
              <label htmlFor={`${id}-option-${index}`} className="w-20 text-xs font-medium text-slate-700">
                {e.option(LETTERS[index]!)}
              </label>
              <input
                id={`${id}-option-${index}`}
                value={option}
                maxLength={500}
                onChange={(event) => setDraft({ ...draft, options: draft.options.map((value, other) => (other === index ? event.target.value : value)) })}
                className="min-w-0 flex-1 rounded-md border border-slate-300 px-2 py-1 text-sm"
              />
            </div>
            <label className="block text-xs text-slate-600">
              {m.explanation(LETTERS[index]!)}
              <input
                value={draft.explanations[index]}
                maxLength={1000}
                onChange={(event) => setDraft({ ...draft, explanations: draft.explanations.map((value, other) => (other === index ? event.target.value : value)) })}
                className="mt-1 block w-full rounded-md border border-slate-300 px-2 py-1 text-sm"
              />
            </label>
          </div>
        ))}
      </fieldset>
      <TextField id={`${id}-page`} label={m.page} type="number" inputMode="numeric" min={1} value={draft.page} hint={m.pageHint} onChange={(event) => setDraft({ ...draft, page: event.target.value })} />
      {result ? <Alert tone={result.tone}>{result.message}</Alert> : null}
      <Button type="submit" size="sm" disabled={pending || !complete}>
        {m.addQuestion}
      </Button>
    </form>
  );
}

function UnplacedList({ courseId, activityId, revision, pack, onView }: { courseId: string; activityId: string; revision: number; pack: StudyPack; onView: (view: StudyPackStaffView) => void }) {
  const { t } = useLocale();
  const m = t.studyPacks.team;
  const { run, pending, result } = useCsrfAction();
  const unplaced = pack.unplaced ?? [];
  const [targets, setTargets] = useState<Record<string, string>>({});
  const modules = pack.modules.map((module) => ({ value: module.id, label: m.moduleOption(module.number, module.title) }));
  const move = async (itemId: string, target: string) => {
    const view = await run((csrf) => api.moveStudyPackUnplaced(courseId, activityId, itemId, { revision, target }, csrf), () => m.moved);
    if (view) onView(view);
  };
  return (
    <section aria-labelledby="study-pack-unplaced-heading" className="space-y-2 rounded-md border border-amber-200 bg-amber-50/50 p-2" data-testid="study-pack-unplaced">
      <h4 id="study-pack-unplaced-heading" className="text-sm font-semibold text-slate-900">
        {m.unplacedHeading(unplaced.length)}
      </h4>
      <p className="text-xs text-slate-600">{m.unplacedIntro}</p>
      {result ? <Alert tone={result.tone}>{result.message}</Alert> : null}
      <ul className="space-y-2">
        {unplaced.map((item) => {
          const options = item.kind === 'term' ? modules : [...modules, { value: EXAM, label: m.examBank }];
          const target = targets[item.id] ?? options[0]?.value ?? '';
          return (
            <li key={item.id} className="space-y-1 rounded-md bg-white p-2 text-sm" data-unplaced={item.id}>
              <p className="flex flex-wrap items-center gap-2">
                <Badge>{item.kind === 'term' ? m.termKind : m.questionKind}</Badge>
                <span className="font-medium break-words text-slate-900">{item.kind === 'term' ? item.term?.term : item.question?.prompt}</span>
              </p>
              <p className="text-xs text-slate-500">{m.unplacedFrom(item.from.number, item.from.title)}</p>
              <div className="flex flex-wrap items-end gap-2">
                <SelectField id={`move-${item.id}`} label={m.moveTo} value={target} onChange={(event) => setTargets({ ...targets, [item.id]: event.target.value })} options={options} />
                <Button size="sm" variant="secondary" onClick={() => void move(item.id, target)} disabled={pending || !target}>
                  {m.move}
                </Button>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
