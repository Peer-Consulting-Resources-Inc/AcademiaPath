'use client';

import { useLocale } from '@/components/i18n/LocaleProvider';
import { Button } from '@/components/ui/Button';
import type { Messages } from '@/lib/i18n/messages';

/** AP-RUBRIC-01: one performance level being edited (highest first). Points are text until validated. */
export type LevelDraft = { title: string; description: string; points: string };
export type CriterionDraft = { title: string; maxPoints: string; description: string; levels: LevelDraft[] };
export const RUBRIC_LIMITS = { criteria: 20, title: 200, description: 1000, maxPoints: 100, minLevels: 2, maxLevels: 6, levelTitle: 100, levelDescription: 1000 } as const;
export const emptyCriterion = (): CriterionDraft => ({ title: '', maxPoints: '', description: '', levels: [] });
const emptyLevel = (points = ''): LevelDraft => ({ title: '', description: '', points });

type RubricMessages = Messages['assignments']['rubric'];
/** Inline errors keyed by field: `c<i>-levels`, `c<i>-l<n>-title`, `c<i>-l<n>-points`, `c<i>-l<n>-description`. */
export type RubricFieldErrors = Record<string, string>;

const wholeNumber = (value: string) => (/^\d+$/.test(value.trim()) ? Number(value) : null);

/** The same rules as the API (assignments/model.ts): 2–6 levels, points from 0 to the maximum, strictly descending, top = maximum. */
export function rubricFieldErrors(criteria: CriterionDraft[], r: RubricMessages): RubricFieldErrors {
  const errors: RubricFieldErrors = {};
  criteria.forEach((criterion, c) => {
    if (!criterion.levels.length) return;
    const max = wholeNumber(criterion.maxPoints);
    if (criterion.levels.length < RUBRIC_LIMITS.minLevels || criterion.levels.length > RUBRIC_LIMITS.maxLevels) {
      errors[`c${c}-levels`] = r.levelsCount(RUBRIC_LIMITS.minLevels, RUBRIC_LIMITS.maxLevels);
    }
    let above: number | null = null;
    criterion.levels.forEach((level, n) => {
      if (!level.title.trim()) errors[`c${c}-l${n}-title`] = r.levelTitleRequired;
      else if (level.title.length > RUBRIC_LIMITS.levelTitle) errors[`c${c}-l${n}-title`] = r.levelTitleLength(RUBRIC_LIMITS.levelTitle);
      if (level.description.length > RUBRIC_LIMITS.levelDescription) errors[`c${c}-l${n}-description`] = r.levelDescriptionLength(RUBRIC_LIMITS.levelDescription);
      const points = wholeNumber(level.points);
      if (points === null || (max !== null && points > max)) errors[`c${c}-l${n}-points`] = r.levelPointsRange(max ?? RUBRIC_LIMITS.maxPoints);
      else if (n === 0 && max !== null && points !== max) errors[`c${c}-l${n}-points`] = r.levelTopMax(max);
      else if (n > 0 && above !== null && points >= above) errors[`c${c}-l${n}-points`] = r.levelDescending;
      above = points;
    });
  });
  return errors;
}

/** Returns an error message (in the interface language), or null when every criterion is valid. */
export function validateRubric(criteria: CriterionDraft[], r: RubricMessages): string | null {
  if (!criteria.length) return r.atLeastOne;
  if (criteria.length > RUBRIC_LIMITS.criteria) return r.atMost(RUBRIC_LIMITS.criteria);
  const levelErrors = rubricFieldErrors(criteria, r);
  for (const [index, criterion] of criteria.entries()) {
    const n = index + 1;
    if (!criterion.title.trim()) return r.enterTitle(n);
    if (criterion.title.length > RUBRIC_LIMITS.title) return r.titleLength(n, RUBRIC_LIMITS.title);
    const points = Number(criterion.maxPoints);
    if (!/^\d+$/.test(criterion.maxPoints.trim()) || points < 1 || points > RUBRIC_LIMITS.maxPoints) {
      return r.pointsRange(n, RUBRIC_LIMITS.maxPoints);
    }
    if (criterion.description.length > RUBRIC_LIMITS.description) return r.descriptionLength(n, RUBRIC_LIMITS.description);
    if (Object.keys(levelErrors).some((key) => key.startsWith(`c${index}-`))) return r.levelsInvalid(n);
  }
  return null;
}

/** The rubric as the API expects it; `levels` only on criteria graded by level. */
export function rubricInput(criteria: CriterionDraft[]) {
  return criteria.map((c) => ({
    title: c.title.trim(),
    maxPoints: Number(c.maxPoints),
    ...(c.description.trim() ? { description: c.description.trim() } : {}),
    ...(c.levels.length
      ? { levels: c.levels.map((level) => ({ title: level.title.trim(), description: level.description.trim() || null, points: Number(level.points) })) }
      : {}),
  }));
}

/** Drafts for an existing rubric (the levels it has, highest first). */
export function criterionDrafts(rubric: Array<{ title: string; maxPoints: number; description: string | null; levels?: Array<{ title: string; description: string | null; points: number }> }>): CriterionDraft[] {
  return rubric.map((c) => ({
    title: c.title,
    maxPoints: String(c.maxPoints),
    description: c.description ?? '',
    levels: (c.levels ?? []).map((level) => ({ title: level.title, description: level.description ?? '', points: String(level.points) })),
  }));
}

const inputClasses = 'mt-1 block w-full rounded-lg border bg-white px-3 py-2 text-sm text-slate-900 shadow-sm';

function FieldError({ id, message }: { id: string; message?: string }) {
  return message ? (
    <p id={id} className="mt-1 text-xs text-red-700">
      {message}
    </p>
  ) : null;
}

/** Points-based rubric: a title and maximum points per criterion, optionally graded by performance levels. */
export function RubricEditor({
  idPrefix,
  criteria,
  onChange,
  error,
  fieldErrors = {},
}: {
  idPrefix: string;
  criteria: CriterionDraft[];
  onChange: (criteria: CriterionDraft[]) => void;
  error?: string;
  fieldErrors?: RubricFieldErrors;
}) {
  const { t } = useLocale();
  const r = t.assignments.rubric;
  const update = (index: number, change: Partial<CriterionDraft>) =>
    onChange(criteria.map((criterion, i) => (i === index ? { ...criterion, ...change } : criterion)));
  const setLevels = (index: number, levels: LevelDraft[]) => update(index, { levels });
  const moveLevel = (index: number, from: number, to: number) => {
    const levels = [...criteria[index]!.levels];
    const [moved] = levels.splice(from, 1);
    levels.splice(to, 0, moved!);
    setLevels(index, levels);
  };
  return (
    <fieldset className="space-y-3" aria-describedby={error ? `${idPrefix}-rubric-error` : undefined}>
      <legend className="text-sm font-medium text-slate-800">{r.legend}</legend>
      {criteria.map((criterion, index) => {
        const fieldId = (suffix: string) => `${idPrefix}-criterion-${index}-${suffix}`;
        const levelsError = fieldErrors[`c${index}-levels`];
        return (
          <div key={index} className="grid gap-2 rounded-lg border border-slate-200 p-3 sm:grid-cols-[1fr_8rem]" data-criterion-editor={index + 1}>
            <div>
              <label htmlFor={fieldId('title')} className="block text-xs font-medium text-slate-700">
                {r.criterionTitle(index + 1)}
              </label>
              <input
                id={fieldId('title')}
                value={criterion.title}
                maxLength={RUBRIC_LIMITS.title}
                onChange={(event) => update(index, { title: event.target.value })}
                className={`${inputClasses} border-slate-300`}
              />
            </div>
            <div>
              <label htmlFor={fieldId('points')} className="block text-xs font-medium text-slate-700">
                {r.criterionPoints(index + 1)}
              </label>
              <input
                id={fieldId('points')}
                inputMode="numeric"
                value={criterion.maxPoints}
                onChange={(event) => update(index, { maxPoints: event.target.value })}
                className={`${inputClasses} border-slate-300`}
              />
            </div>
            <div className="sm:col-span-2">
              <label htmlFor={fieldId('description')} className="block text-xs font-medium text-slate-700">
                {r.criterionDescription(index + 1)}
              </label>
              <input
                id={fieldId('description')}
                value={criterion.description}
                maxLength={RUBRIC_LIMITS.description}
                onChange={(event) => update(index, { description: event.target.value })}
                className={`${inputClasses} border-slate-300`}
              />
            </div>
            <div className="sm:col-span-2">
              {criterion.levels.length ? (
                <fieldset className="space-y-2 rounded-lg bg-slate-50 p-3" aria-describedby={`${fieldId('levels')}-hint${levelsError ? ` ${fieldId('levels')}-error` : ''}`} data-levels-editor>
                  <legend className="text-xs font-semibold text-slate-800">{r.levelsLegend(index + 1)}</legend>
                  <p id={`${fieldId('levels')}-hint`} className="text-xs text-slate-600">
                    {r.levelsHint}
                  </p>
                  <ol className="space-y-2">
                    {criterion.levels.map((level, n) => {
                      const levelId = (suffix: string) => `${fieldId('level')}-${n}-${suffix}`;
                      const errorOf = (suffix: string) => fieldErrors[`c${index}-l${n}-${suffix}`];
                      const field = (suffix: string, label: string, input: { value: string; maxLength?: number; inputMode?: 'numeric'; onChange: (value: string) => void }) => (
                        <div>
                          <label htmlFor={levelId(suffix)} className="block text-xs font-medium text-slate-700">
                            {label}
                          </label>
                          <input
                            id={levelId(suffix)}
                            value={input.value}
                            maxLength={input.maxLength}
                            inputMode={input.inputMode}
                            aria-invalid={errorOf(suffix) ? true : undefined}
                            aria-describedby={errorOf(suffix) ? `${levelId(suffix)}-error` : undefined}
                            onChange={(event) => input.onChange(event.target.value)}
                            className={`${inputClasses} ${errorOf(suffix) ? 'border-red-500' : 'border-slate-300'}`}
                          />
                          <FieldError id={`${levelId(suffix)}-error`} message={errorOf(suffix)} />
                        </div>
                      );
                      const change = (patch: Partial<LevelDraft>) => setLevels(index, criterion.levels.map((l, i) => (i === n ? { ...l, ...patch } : l)));
                      return (
                        <li key={n} className="grid gap-2 rounded-md border border-slate-200 bg-white p-2 sm:grid-cols-[1fr_7rem]" data-level-editor={n + 1}>
                          {field('title', r.levelTitle(n + 1), { value: level.title, maxLength: RUBRIC_LIMITS.levelTitle, onChange: (title) => change({ title }) })}
                          {field('points', r.levelPoints(n + 1), { value: level.points, inputMode: 'numeric', onChange: (points) => change({ points }) })}
                          <div className="sm:col-span-2">
                            {field('description', r.levelDescription(n + 1), {
                              value: level.description,
                              maxLength: RUBRIC_LIMITS.levelDescription,
                              onChange: (description) => change({ description }),
                            })}
                          </div>
                          <div className="flex flex-wrap gap-1 sm:col-span-2">
                            <Button variant="ghost" size="sm" aria-label={r.moveLevelUp(n + 1)} disabled={n === 0} onClick={() => moveLevel(index, n, n - 1)}>
                              {r.up}
                            </Button>
                            <Button variant="ghost" size="sm" aria-label={r.moveLevelDown(n + 1)} disabled={n === criterion.levels.length - 1} onClick={() => moveLevel(index, n, n + 1)}>
                              {r.down}
                            </Button>
                            <Button variant="ghost" size="sm" aria-label={r.removeLevel(n + 1)} onClick={() => setLevels(index, criterion.levels.filter((_, i) => i !== n))}>
                              {r.remove}
                            </Button>
                          </div>
                        </li>
                      );
                    })}
                  </ol>
                  <FieldError id={`${fieldId('levels')}-error`} message={levelsError} />
                  <div className="flex flex-wrap gap-2">
                    {criterion.levels.length < RUBRIC_LIMITS.maxLevels ? (
                      <Button variant="secondary" size="sm" onClick={() => setLevels(index, [...criterion.levels, emptyLevel()])}>
                        {r.addLevel}
                        <span className="sr-only"> ({r.criterionN(index + 1)})</span>
                      </Button>
                    ) : null}
                    <Button variant="ghost" size="sm" onClick={() => setLevels(index, [])}>
                      {r.removeLevels}
                      <span className="sr-only"> ({r.criterionN(index + 1)})</span>
                    </Button>
                  </div>
                </fieldset>
              ) : (
                <Button variant="secondary" size="sm" onClick={() => setLevels(index, [emptyLevel(criterion.maxPoints.trim()), emptyLevel('0')])}>
                  {r.addLevels}
                  <span className="sr-only"> ({r.criterionN(index + 1)})</span>
                </Button>
              )}
            </div>
            {criteria.length > 1 ? (
              <div className="sm:col-span-2">
                <Button variant="ghost" size="sm" onClick={() => onChange(criteria.filter((_, i) => i !== index))}>
                  {r.remove}
                  <span className="sr-only"> {r.criterionN(index + 1)}</span>
                </Button>
              </div>
            ) : null}
          </div>
        );
      })}
      {criteria.length < RUBRIC_LIMITS.criteria ? (
        <Button variant="secondary" size="sm" onClick={() => onChange([...criteria, emptyCriterion()])}>
          {r.add}
        </Button>
      ) : null}
      {error ? (
        <p id={`${idPrefix}-rubric-error`} className="text-sm text-red-700">
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}
