/**
 * AP-SCORM-02 a SCORM activity's settings (`activities.config`, type 'scorm'). They name one stored package and repeat
 * the few facts about it that lists show; the package itself is in scorm_packages.
 */
import type { ActivityConfig } from '../db/schema/index.js';
import type { ScormModelVersion } from './data-model.js';

/** Which attempt is the grade: the best score, the latest, or none (the package is not part of the gradebook). */
export const GRADING_METHODS = ['best', 'last', 'none'] as const;
export type GradingMethod = (typeof GRADING_METHODS)[number];
export const DEFAULT_GRADING_METHOD: GradingMethod = 'best';

/** A SCORM grade is a whole percentage. */
export const SCORM_MAX_POINTS = 100;

export type ScormConfig = {
  packageId: string;
  fileName: string;
  standard: ScormModelVersion;
  itemCount: number;
  /** The package declares SCORM 2004 sequencing or navigation rules, which are not applied. */
  sequencing: boolean;
  gradingMethod: GradingMethod;
};

export function readScormConfig(config: ActivityConfig | null): ScormConfig | null {
  if (!config || typeof config.packageId !== 'string' || !config.packageId) return null;
  return {
    packageId: config.packageId,
    fileName: typeof config.fileName === 'string' ? config.fileName : '',
    standard: config.standard === 'scorm_2004' ? 'scorm_2004' : 'scorm_1_2',
    itemCount: typeof config.itemCount === 'number' ? config.itemCount : 1,
    sequencing: config.sequencing === true,
    gradingMethod: (GRADING_METHODS as readonly unknown[]).includes(config.gradingMethod) ? (config.gradingMethod as GradingMethod) : DEFAULT_GRADING_METHOD,
  };
}

/** What activity endpoints show. */
export function presentScormContent(config: ActivityConfig | null): ActivityConfig | null {
  const scorm = readScormConfig(config);
  if (!scorm) return null;
  const { packageId: _internal, ...content } = scorm;
  return content;
}
