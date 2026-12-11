import type { ComponentPropsWithRef } from 'react';
import { cn } from '@/lib/cn';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'inverse' | 'light';
export type ButtonSize = 'sm' | 'md' | 'lg';

const variantClasses: Record<ButtonVariant, string> = {
  /** Solid navy. */
  primary: 'border border-brand-600 bg-brand-600 text-white shadow-panel hover:border-brand-700 hover:bg-brand-700',
  /** Outlined. */
  secondary: 'border border-slate-300 bg-white text-brand-600 hover:border-brand-700 hover:bg-brand-50 hover:text-brand-700',
  ghost: 'text-slate-700 hover:bg-slate-100 hover:text-slate-900',
  /** Outlined, on navy surfaces. */
  inverse: 'border border-white/50 text-white hover:border-white hover:bg-white/10',
  /** The filled call to action on navy surfaces. */
  light: 'border border-white bg-white text-brand-600 shadow-panel hover:border-brand-50 hover:bg-brand-50',
};

// Minimum (not fixed) heights so long labels, e.g. in Spanish, wrap inside the button instead of overflowing it.
const sizeClasses: Record<ButtonSize, string> = {
  sm: 'min-h-8 px-3 py-1 text-sm',
  md: 'min-h-10 px-4 py-2 text-sm',
  lg: 'min-h-12 px-6 py-2.5 text-base',
};

/**
 * Button styles as a class string, so links (e.g. Next.js `Link`) can look
 * like buttons while keeping correct link semantics.
 */
export function buttonClasses({
  variant = 'primary',
  size = 'md',
  className,
}: { variant?: ButtonVariant; size?: ButtonSize; className?: string } = {}): string {
  return cn(
    'inline-flex items-center justify-center gap-2 rounded-lg text-center font-semibold transition-colors',
    'disabled:pointer-events-none disabled:opacity-50',
    variantClasses[variant],
    sizeClasses[size],
    className,
  );
}

/** `ref` reaches the underlying <button> (React 19 passes it as an ordinary prop), e.g. to move focus to it. */
export type ButtonProps = ComponentPropsWithRef<'button'> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
};

export function Button({ variant, size, className, type = 'button', ...props }: ButtonProps) {
  return <button type={type} className={buttonClasses({ variant, size, className })} {...props} />;
}
