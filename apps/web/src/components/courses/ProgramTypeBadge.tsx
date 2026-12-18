'use client';

import { useLocale } from '@/components/i18n/LocaleProvider';
import { Badge } from '@/components/ui/Badge';
import { SelectField } from '@/components/ui/Field';
import type { ProgramType } from '@/lib/api/types';

/** AP-PROG-01: a course's (or program's) type, as a small badge: Certification or Academic. */
export function ProgramTypeBadge({ type }: { type: ProgramType }) {
  const { t } = useLocale();
  return (
    <span data-program-type={type}>
      <Badge tone={type === 'certification' ? 'gold' : 'neutral'}>
        <span className="sr-only">{t.programTypes.badgeLabel}: </span>
        {t.programTypes.types[type]}
      </Badge>
    </span>
  );
}

/** AP-PROG-01: the program type chooser of the program forms (administrators). */
export function ProgramTypeField({ id, value, onChange, className }: { id: string; value: ProgramType; onChange: (type: ProgramType) => void; className?: string }) {
  const { t } = useLocale();
  const p = t.programTypes;
  return (
    <SelectField
      id={id}
      label={p.label}
      hint={p.hint}
      className={className}
      value={value}
      onChange={(event) => onChange(event.target.value as ProgramType)}
      options={(['academic', 'certification'] as const).map((type) => ({ value: type, label: p.types[type] }))}
    />
  );
}
