'use client';

import { useId, useState, type FormEvent } from 'react';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { useCsrfAction } from '@/components/session/useCsrfAction';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { TextField } from '@/components/ui/Field';
import { api } from '@/lib/api/endpoints';
import type { SyllabusPreview } from '@/lib/api/types';

/** Where the structure goes: a course's sections, or a new version of a subject. */
export type SyllabusTarget = { kind: 'course'; courseId: string } | { kind: 'subject'; templateId: string; baseVersion: number };

type Draft = { key: number; title: string; topics: string; truncated: boolean };
type Problem = 'chooseFile' | 'needModule' | 'needTitle' | 'tooMany';

const linesOf = (text: string) =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

/**
 * AP-SETUP-01 "Create structure from syllabus": the syllabus is read by the API (never stored) and its proposed modules
 * shown for editing (rename, delete, reorder, merge two, add, include a part not used); Apply adds one section per
 * module after the existing ones (a course) or saves them in a new version (a subject). Proposed by fixed rules.
 */
export function SyllabusStructure({ target, published = false, onApplied }: { target: SyllabusTarget; /** AP-STUDY-07B: the course is published, so new sections show at once. */ published?: boolean; onApplied: () => Promise<void> | void }) {
  const { t } = useLocale();
  const s = t.syllabus;
  const id = useId();
  const [open, setOpen] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<SyllabusPreview | null>(null);
  const [modules, setModules] = useState<Draft[]>([]);
  const [included, setIncluded] = useState<ReadonlySet<number>>(new Set());
  const [nextKey, setNextKey] = useState(0);
  const [problem, setProblem] = useState<Problem | null>(null);
  const reading = useCsrfAction();
  const applying = useCsrfAction();

  const reset = () => {
    setPreview(null);
    setFile(null);
    setModules([]);
    setIncluded(new Set());
    setProblem(null);
  };

  const read = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!file) {
      setProblem('chooseFile');
      return;
    }
    setProblem(null);
    const value = await reading.run((csrf) =>
      target.kind === 'course' ? api.previewCourseSyllabus(target.courseId, file, csrf) : api.previewSubjectSyllabus(target.templateId, file, csrf),
    );
    if (!value) return;
    setPreview(value);
    setModules(value.modules.map((module, index) => ({ key: index, title: module.title, topics: module.topics.join('\n'), truncated: module.truncated })));
    setNextKey(value.modules.length);
    setIncluded(new Set());
  };

  const update = (key: number, change: Partial<Draft>) => setModules((list) => list.map((module) => (module.key === key ? { ...module, ...change } : module)));
  const move = (index: number, by: -1 | 1) =>
    setModules((list) => {
      const next = [...list];
      const [moved] = next.splice(index, 1);
      next.splice(index + by, 0, moved!);
      return next;
    });
  const merge = (index: number) =>
    setModules((list) => {
      const first = list[index]!;
      const second = list[index + 1]!;
      const joined = { ...first, topics: [...linesOf(first.topics), ...linesOf(second.topics)].join('\n'), truncated: first.truncated || second.truncated };
      return [...list.slice(0, index), joined, ...list.slice(index + 2)];
    });
  const add = (title: string, topics: string[]) => {
    setModules((list) => [...list, { key: nextKey, title, topics: topics.join('\n'), truncated: false }]);
    setNextKey((key) => key + 1);
  };

  const apply = async () => {
    if (!preview) return;
    const body = { language: preview.language, modules: modules.map((module) => ({ title: module.title.trim(), topics: linesOf(module.topics) })) };
    if (!body.modules.length) return setProblem('needModule');
    if (body.modules.some((module) => !module.title || module.title.length > 180)) return setProblem('needTitle');
    if (body.modules.length > 50 || body.modules.some((module) => module.topics.length > 20 || module.topics.some((topic) => topic.length > 300))) return setProblem('tooMany');
    setProblem(null);
    const value =
      target.kind === 'course'
        ? await applying.run(
            (csrf) => api.applyCourseSyllabus(target.courseId, body, csrf),
            (applied) => s.appliedCourse(applied.sections.length, applied.existingCount),
          )
        : await applying.run(
            (csrf) => api.applySubjectSyllabus(target.templateId, { ...body, baseVersion: target.baseVersion }, csrf),
            (applied) => s.appliedSubject(applied.version.version, applied.addedCount),
          );
    if (!value) return;
    reset();
    setOpen(false);
    await onApplied();
  };

  const word = preview?.language === 'es' ? 'Módulo' : 'Module';

  if (!open) {
    return (
      <div className="space-y-3" data-syllabus-structure>
        <Button variant="secondary" onClick={() => setOpen(true)}>
          {s.open}
        </Button>
        {applying.result ? <Alert tone={applying.result.tone}>{applying.result.message}</Alert> : null}
      </div>
    );
  }

  return (
    <section aria-labelledby={`${id}-heading`} className="space-y-4 rounded-2xl border border-slate-200 bg-slate-50 p-4" data-syllabus-structure>
      <div className="flex flex-wrap items-center gap-2">
        <h3 id={`${id}-heading`} className="text-base font-semibold text-slate-900">
          {s.heading}
        </h3>
        <Badge tone="neutral">{s.ruleBased}</Badge>
      </div>
      {preview ? null : (
        <form noValidate onSubmit={read} className="space-y-3">
          <p className="text-sm text-slate-600">{s.intro}</p>
          <div>
            <label htmlFor={`${id}-file`} className="block text-sm font-medium text-slate-800">
              {s.fileLabel}
            </label>
            <input
              id={`${id}-file`}
              type="file"
              accept=".pdf,.docx,.pptx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.presentationml.presentation"
              onChange={(event) => setFile(event.target.files?.[0] ?? null)}
              className="mt-1 block w-full text-sm text-slate-700"
            />
          </div>
          {problem === 'chooseFile' ? <Alert tone="error">{s.chooseFile}</Alert> : null}
          {reading.result ? <Alert tone={reading.result.tone}>{reading.result.message}</Alert> : null}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={reading.pending}>
              {reading.pending ? s.reading : s.read}
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                reset();
                setOpen(false);
              }}
            >
              {s.cancel}
            </Button>
          </div>
        </form>
      )}

      {preview ? (
        <div className="space-y-4">
          <p role="status" className="text-sm font-medium text-slate-800">
            {s.found(preview.modules.length)}
          </p>
          {/* AP-STUDY-07B: the course is published, so the sections Apply creates are visible to students at once. */}
          {published && target.kind === 'course' ? (
            <div data-testid="syllabus-published-warning">
              <Alert tone="info">{s.publishedWarning}</Alert>
            </div>
          ) : null}
          {preview.existingSections ? <Alert tone="info">{target.kind === 'course' ? s.existingCourse(preview.existingSections) : s.existingSubject(preview.existingSections)}</Alert> : null}
          <h4 className="text-sm font-semibold text-slate-900">{s.modulesHeading}</h4>
          {modules.length ? (
            <ol className="space-y-3" aria-label={s.modulesHeading}>
              {modules.map((module, index) => {
                const number = index + 1;
                const topics = linesOf(module.topics).length;
                return (
                  <li key={module.key} className="space-y-2 rounded-xl border border-slate-200 bg-white p-3" data-syllabus-module={number}>
                    <TextField id={`${id}-title-${module.key}`} label={s.titleLabel(number)} value={module.title} maxLength={180} onChange={(event) => update(module.key, { title: event.target.value })} />
                    <p className="text-xs text-slate-500">{s.sectionTitle(`${word} ${number}: ${module.title.trim()}`)}</p>
                    <div>
                      <label htmlFor={`${id}-topics-${module.key}`} className="block text-sm font-medium text-slate-800">
                        {s.topicsLabel(number)}
                      </label>
                      <textarea
                        id={`${id}-topics-${module.key}`}
                        rows={Math.min(10, Math.max(2, topics))}
                        value={module.topics}
                        onChange={(event) => update(module.key, { topics: event.target.value })}
                        className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-sm"
                      />
                      {module.truncated ? <p className="mt-1 text-xs text-amber-800">{s.truncated}</p> : null}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button variant="ghost" size="sm" disabled={index === 0} aria-label={s.moveUp(number)} onClick={() => move(index, -1)}>
                        {s.up}
                      </Button>
                      <Button variant="ghost" size="sm" disabled={index === modules.length - 1} aria-label={s.moveDown(number)} onClick={() => move(index, 1)}>
                        {s.down}
                      </Button>
                      <Button variant="ghost" size="sm" disabled={index === modules.length - 1} aria-label={s.mergeNext(number)} onClick={() => merge(index)}>
                        {s.merge}
                      </Button>
                      <Button variant="ghost" size="sm" aria-label={s.remove(number)} onClick={() => setModules((list) => list.filter((entry) => entry.key !== module.key))}>
                        {s.delete}
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ol>
          ) : (
            <p className="text-sm text-slate-600">{s.noModules}</p>
          )}
          <Button variant="secondary" size="sm" onClick={() => add('', [])}>
            {s.addModule}
          </Button>

          {preview.unused.length ? (
            <section aria-labelledby={`${id}-unused`} className="space-y-2">
              <h4 id={`${id}-unused`} className="text-sm font-semibold text-slate-900">
                {s.notUsed}
              </h4>
              <p className="text-xs text-slate-500">{s.notUsedHint}</p>
              <ul className="space-y-2">
                {preview.unused.map((part, index) => (
                  <li key={`${part.title}-${index}`} className="flex flex-wrap items-start justify-between gap-2 rounded-xl border border-dashed border-slate-300 bg-white p-3" data-syllabus-unused={part.title}>
                    <div className="min-w-0 space-y-1">
                      <p className="flex flex-wrap items-center gap-2 text-sm font-medium text-slate-800">
                        {part.title}
                        <Badge tone="neutral">{s.notUsed}</Badge>
                      </p>
                      {part.lines.length ? <p className="text-xs whitespace-pre-line text-slate-600">{part.lines.join('\n')}</p> : null}
                    </div>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={included.has(index)}
                      aria-label={s.includeLabel(part.title)}
                      onClick={() => {
                        add(part.title, part.lines);
                        setIncluded((set) => new Set([...set, index]));
                      }}
                    >
                      {s.include}
                    </Button>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {problem && problem !== 'chooseFile' ? <Alert tone="error">{s[problem]}</Alert> : null}
          {applying.result?.tone === 'error' ? <Alert tone="error">{applying.result.message}</Alert> : null}
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => void apply()} disabled={applying.pending}>
              {applying.pending ? s.applying : s.apply(modules.length)}
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                reset();
                setOpen(false);
              }}
            >
              {s.cancel}
            </Button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
