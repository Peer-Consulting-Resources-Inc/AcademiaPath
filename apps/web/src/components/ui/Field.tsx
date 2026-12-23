import type { FocusEvent, InputHTMLAttributes, MouseEvent, SelectHTMLAttributes } from 'react';
import { cn } from '@/lib/cn';

const controlClasses =
  'mt-1 block w-full rounded-lg border bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-500 focus:border-brand-700 disabled:bg-slate-100';

type FieldProps = { id: string; label: string; error?: string; hint?: string };

function describedBy(id: string, error?: string, hint?: string) {
  return [error ? `${id}-error` : null, hint ? `${id}-hint` : null].filter(Boolean).join(' ') || undefined;
}

function FieldMessages({ id, error, hint }: Omit<FieldProps, 'label'>) {
  return (
    <>
      {hint ? (
        <p id={`${id}-hint`} className="mt-1 text-xs text-slate-500">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={`${id}-error`} className="mt-1 text-sm text-red-700">
          {error}
        </p>
      ) : null}
    </>
  );
}

/**
 * Selects all of a field's suggested value when it gets the focus, so typing replaces it. The click that focuses a
 * field would put the cursor in the text and lose the selection, so that first click only focuses.
 */
const selectAllOnFocus = {
  onFocus: (event: FocusEvent<HTMLInputElement>) => event.currentTarget.select(),
  onMouseDown: (event: MouseEvent<HTMLInputElement>) => {
    if (document.activeElement === event.currentTarget) return;
    event.preventDefault();
    event.currentTarget.focus();
  },
};

/**
 * Labelled text input with accessible hint and validation message. `suggested`: its value is a suggestion, which is
 * selected on focus (AP-UX-01).
 */
export function TextField({ id, label, error, hint, className, suggested = false, ...input }: FieldProps & InputHTMLAttributes<HTMLInputElement> & { suggested?: boolean }) {
  return (
    <div className={className}>
      <label htmlFor={id} className="block text-sm font-medium text-slate-800">
        {label}
      </label>
      <input
        id={id}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(id, error, hint)}
        className={cn(controlClasses, error ? 'border-red-500' : 'border-slate-300')}
        {...(suggested ? selectAllOnFocus : {})}
        {...input}
      />
      <FieldMessages id={id} error={error} hint={hint} />
    </div>
  );
}

/** Labelled select with accessible hint and validation message. */
export function SelectField({
  id,
  label,
  error,
  hint,
  className,
  options,
  ...select
}: FieldProps & SelectHTMLAttributes<HTMLSelectElement> & { options: Array<{ value: string; label: string }> }) {
  return (
    <div className={className}>
      <label htmlFor={id} className="block text-sm font-medium text-slate-800">
        {label}
      </label>
      <select
        id={id}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(id, error, hint)}
        className={cn(controlClasses, error ? 'border-red-500' : 'border-slate-300')}
        {...select}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      <FieldMessages id={id} error={error} hint={hint} />
    </div>
  );
}
