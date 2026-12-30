import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { describe } from 'node:test';
import { extractDocument } from '../../src/documents/extract.js';
import { createPdfReader, defaultReaderDirectory, defaultReaderPython } from '../../src/documents/pdf-reader.js';
import { rulesStructurer, segmentsOf } from '../../src/documents/pdf-structure.js';
import { buildStudyPack } from '../../src/study-packs/generator.js';
import type { StudyPack } from '../../src/study-packs/types.js';

/** The PDF reader the tests use: the one `apps/api/pdf-reader/install.sh` installed, or PDF_READER_DIR / PDF_READER_PYTHON. */
export const readerDirectory = process.env.PDF_READER_DIR || defaultReaderDirectory;
export const readerPython = process.env.PDF_READER_PYTHON || defaultReaderPython();
if (!existsSync(readerDirectory)) throw new Error('These tests need the PDF reader: run `bash apps/api/pdf-reader/install.sh` once (docs/pdf-reader.md).');
export const readerConfig = { directory: readerDirectory, python: readerPython, memoryMb: 512, stepMs: 60_000, killMs: 90_000 };
const read = createPdfReader(readerConfig);

export type BuildPack = (pdf: Buffer, seed: string) => Promise<StudyPack>;

/** Study packs of a PDF from the text extracted at upload, and from what the PDF reader reads. */
const paths: Array<[string, BuildPack]> = [
  ['its text layer', async (pdf, seed) => {
    const extracted = await extractDocument(pdf, 'pdf');
    assert.ok(extracted.ok);
    return buildStudyPack({ title: 'module-file', segments: extracted.segments, format: 'pdf', structure: extracted.structure ?? null, restoredPages: [], seed }).pack;
  }],
  ['the PDF reader', async (pdf, seed) => {
    const [text, result] = await Promise.all([extractDocument(pdf, 'pdf'), read(pdf, { first: 1, last: 500, stepMs: 60_000, killMs: 90_000 })]);
    assert.ok(text.ok && result.ok, JSON.stringify(result));
    const extracted = rulesStructurer.structure({ pages: result.pages, pageCount: result.pageCount, outline: text.structure?.outline ?? [] });
    return buildStudyPack({ title: 'module-file', segments: segmentsOf(extracted), format: 'pdf', structure: null, restoredPages: [], seed, extracted }).pack;
  }],
];

/** The same tests for both: what holds for a PDF's text layer holds for the PDF reader (AP-REBUILD-01B). */
export function describeBothPaths(name: string, tests: (build: BuildPack) => void): void {
  for (const [path, build] of paths) describe(`${name} (${path})`, () => tests(build));
}
