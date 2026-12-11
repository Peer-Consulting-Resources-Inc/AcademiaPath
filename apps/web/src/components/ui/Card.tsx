import type { HTMLAttributes } from 'react';
import { cn } from '@/lib/cn';

export type CardProps = HTMLAttributes<HTMLElement> & {
  /** Semantic element to render. Defaults to `div`. */
  as?: 'div' | 'article' | 'section' | 'li';
  /** Inner spacing. Defaults to `md`. */
  padding?: 'none' | 'md' | 'lg';
};

const paddingClasses = { none: '', md: 'p-5', lg: 'p-6 sm:p-8' } as const;

export function Card({ as: Element = 'div', padding = 'md', className, ...props }: CardProps) {
  return (
    <Element
      className={cn(
        // A white card on the grey page: 1 px light border, 12 px radius, soft shadow. Section headings in navy.
        'rounded-xl border border-slate-200 bg-white shadow-panel [&_h2]:text-brand-600',
        paddingClasses[padding],
        className,
      )}
      {...props}
    />
  );
}
