import localFont from 'next/font/local';

/**
 * AP-STUDY-04: the study pages' variable font, Plus Jakarta Sans (SIL Open Font License 1.1, see
 * plus-jakarta-sans/OFL.txt), bundled in the repository: builds never download it and readers' browsers load it from
 * this app only. The Latin subset (weights 200–800) covers English and Spanish; any other character uses the system font.
 */
export const readerFont = localFont({
  src: [{ path: './plus-jakarta-sans/PlusJakartaSans-latin-wght.woff2', weight: '200 800', style: 'normal' }],
  display: 'swap',
  variable: '--font-reader',
  fallback: ['ui-sans-serif', 'system-ui', 'sans-serif'],
});
