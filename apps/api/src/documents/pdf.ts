import type { DocumentSegment, DocumentStructure } from '../db/schema/index.js';
import { DocumentRejection, EXTRACTION_LIMITS, normalizeText } from './formats.js';
import type { ExtractedText } from './ooxml.js';

/** `/Encrypt` in the trailer marks an encrypted PDF (including owner-password-only files). */
const ENCRYPT_MARKER = /\/Encrypt\s*(?:\d+\s+\d+\s+R|<<)/;

type TextItem = { str?: string; hasEOL?: boolean; height?: number; fontName?: string };
type OutlineNode = { title?: string; dest?: unknown; items?: OutlineNode[] };
type PdfDocument = {
  getOutline(): Promise<OutlineNode[] | null>;
  getDestination(name: string): Promise<unknown[] | null>;
  getPageIndex(ref: unknown): Promise<number>;
};

/** AP-STUDY-01: at most this many outline entries (3 levels) are kept. */
const MAX_OUTLINE_ENTRIES = 500;

/** The outline (bookmarks) flattened in reading order, with each entry's page; never fails the extraction. */
async function readOutline(document: PdfDocument): Promise<DocumentStructure['outline']> {
  const out: DocumentStructure['outline'] = [];
  try {
    const walk = async (nodes: OutlineNode[] | null | undefined, level: number) => {
      for (const node of nodes ?? []) {
        if (out.length >= MAX_OUTLINE_ENTRIES) return;
        const title = normalizeText(node.title ?? '').replace(/\s+/g, ' ');
        let page = 0;
        try {
          const dest = typeof node.dest === 'string' ? await document.getDestination(node.dest) : (node.dest as unknown[] | null);
          if (Array.isArray(dest) && dest[0] && typeof dest[0] === 'object') page = (await document.getPageIndex(dest[0])) + 1;
          else if (Array.isArray(dest) && typeof dest[0] === 'number') page = dest[0] + 1;
        } catch {
          page = 0;
        }
        if (title && page > 0) out.push({ title: title.slice(0, 300), level, page });
        if (level < 3) await walk(node.items, level + 1);
      }
    };
    await walk(await document.getOutline(), 1);
  } catch {
    return out;
  }
  return out;
}

/**
 * Selectable text per page with pdf.js (Mozilla). Rendering, scripts and network access are off: pdf.js
 * 6 contains no eval-based code paths, fonts and WebAssembly decoders are not loaded, XFA forms are
 * ignored and no URLs are configured, so links inside the PDF are never fetched. Scanned or image-only pages have no text and are reported as such.
 */
export async function extractPdfText(bytes: Uint8Array): Promise<ExtractedText> {
  if (ENCRYPT_MARKER.test(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1'))) {
    throw new DocumentRejection('DOCUMENT_ENCRYPTED', 'Encrypted or password-protected PDFs are not supported. Remove the protection and upload again.');
  }
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({
    // pdf.js accepts a plain Uint8Array only (not a Node Buffer); it gets its own copy.
    data: new Uint8Array(bytes),
    useWasm: false,
    disableFontFace: true,
    useSystemFonts: false,
    enableXfa: false,
    isOffscreenCanvasSupported: false,
    isImageDecoderSupported: false,
    useWorkerFetch: false,
    disableAutoFetch: true,
    disableStream: true,
    disableRange: true,
    stopAtErrors: false,
    verbosity: 0,
  });
  let document: Awaited<typeof task.promise>;
  try {
    document = await task.promise;
  } catch (error) {
    const name = (error as { name?: string }).name;
    if (name === 'PasswordException') {
      throw new DocumentRejection('DOCUMENT_ENCRYPTED', 'Encrypted or password-protected PDFs are not supported. Remove the protection and upload again.');
    }
    throw new DocumentRejection('DOCUMENT_MALFORMED', 'The PDF could not be read. It may be damaged or not a real PDF file.');
  }
  try {
    const segments: DocumentSegment[] = [];
    // AP-STUDY-01: per kept line, the largest font size on it and the id of its first font (see DocumentStructure).
    const lineHints: DocumentStructure['lineHints'] = [];
    const fontIds = new Map<string, number>();
    let characters = 0;
    let truncated = document.numPages > EXTRACTION_LIMITS.maxPdfPages;
    const pages = Math.min(document.numPages, EXTRACTION_LIMITS.maxPdfPages);
    for (let number = 1; number <= pages && !(characters >= EXTRACTION_LIMITS.maxCharacters); number += 1) {
      const page = await document.getPage(number);
      const content = await page.getTextContent();
      let raw = '';
      const rawHints: Array<[number, number]> = [];
      let size = 0;
      let font = -1;
      for (const item of content.items as TextItem[]) {
        if (typeof item.str !== 'string') continue;
        raw += item.str;
        if (item.str.trim()) {
          size = Math.max(size, Math.round((item.height ?? 0) * 2) / 2);
          if (font < 0 && item.fontName) {
            if (!fontIds.has(item.fontName)) fontIds.set(item.fontName, fontIds.size);
            font = fontIds.get(item.fontName)!;
          }
        }
        if (item.hasEOL) {
          raw += '\n';
          rawHints.push([size, font]);
          size = 0;
          font = -1;
        }
      }
      rawHints.push([size, font]);
      page.cleanup();
      const text = normalizeText(raw);
      if (!text) continue;
      const room = EXTRACTION_LIMITS.maxCharacters - characters;
      const kept = text.length > room ? text.slice(0, room) : text;
      if (kept.length < text.length) truncated = true;
      // One hint per non-empty line of the stored text (normalizeText keeps the order of non-empty lines).
      const hints = raw.split('\n').flatMap((line, index) => (normalizeText(line) ? [rawHints[index] ?? [0, -1]] : []));
      const keptLines = kept.split('\n').filter((line) => line.trim()).length;
      lineHints.push(hints.length >= keptLines ? (hints.slice(0, keptLines) as Array<[number, number]>) : null);
      segments.push({ index: segments.length, kind: 'page', label: `Page ${number}`, text: kept });
      characters += kept.length;
      if (number < pages && characters >= EXTRACTION_LIMITS.maxCharacters) truncated = true;
    }
    const pagesWithText = segments.length;
    const detail =
      pagesWithText === 0
        ? null
        : pagesWithText < document.numPages
          ? `${pagesWithText} of ${document.numPages} pages contain selectable text; the others may be scanned images (OCR is not available).`
          : null;
    const structure: DocumentStructure = { version: 1, outline: await readOutline(document as unknown as PdfDocument), lineHints, headings: [], slideTitles: [] };
    return { segments, characterCount: characters, truncated, detail, structure };
  } finally {
    await task.destroy();
  }
}
