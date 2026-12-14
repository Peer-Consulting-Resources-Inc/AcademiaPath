import { Plus_Jakarta_Sans } from 'next/font/google';
import type { CSSProperties, ReactNode } from 'react';

/**
 * AP-STUDY-02/03: the study pack's variable font, for the reader, flashcards, practice tests and mock exam. next/font
 * downloads it when the app is built and serves it from this app: readers' browsers never contact Google. The rest of
 * the app keeps the system font stack.
 */
const readerFont = Plus_Jakarta_Sans({ subsets: ['latin', 'latin-ext'], display: 'swap', variable: '--font-reader' });
const fontStyle = { '--font-sans': 'var(--font-reader), ui-sans-serif, system-ui, sans-serif' } as CSSProperties;

export default function StudyLayout({ children }: { children: ReactNode }) {
  return (
    <div className={`${readerFont.variable} font-sans`} style={fontStyle}>
      {children}
    </div>
  );
}
