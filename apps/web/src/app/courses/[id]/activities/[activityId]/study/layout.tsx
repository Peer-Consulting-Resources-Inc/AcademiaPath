import type { CSSProperties, ReactNode } from 'react';
import { readerFont } from '@/fonts/reader';

/** AP-STUDY-02/04: the study pack pages (reader, flashcards, practice, mock exam) use the bundled reader font. */
const fontStyle = { '--font-sans': 'var(--font-reader), ui-sans-serif, system-ui, sans-serif' } as CSSProperties;

export default function StudyLayout({ children }: { children: ReactNode }) {
  return (
    <div className={`${readerFont.variable} font-sans`} style={fontStyle}>
      {children}
    </div>
  );
}
