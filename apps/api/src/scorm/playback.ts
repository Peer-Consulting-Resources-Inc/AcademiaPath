/**
 * AP-SCORM-02 serving a stored package: the index of its files (built once, when it is added), content types, byte
 * ranges, and the runtime script tag added to every HTML file. The zip is never extracted: a request reads only its own
 * file's bytes from it. Nothing here touches the database or the student's session.
 */
import type { ArchiveScan } from './archive.js';
import type { PlayableItem } from './manifest.js';
import { checkEntryName, collisionKey } from './paths.js';

/** Where one file's bytes are in the stored zip. `method`: 0 stored, 8 deflated. */
export type PlaybackFile = { path: string; key: string; offset: number; compressedSize: number; size: number; method: number };
export type PlaybackPlan = { items: PlayableItem[]; files: PlaybackFile[] };

/** Bytes before an entry's data: the 30-byte local header, then its name and extra field (whose lengths it holds). */
const dataOffset = (bytes: Buffer, headerOffset: number) => headerOffset + 30 + bytes.readUInt16LE(headerOffset + 26) + bytes.readUInt16LE(headerOffset + 28);

/** The file index of an archive that passed every safety and integrity check (see archive.ts). */
export function playbackPlan(bytes: Buffer, archive: ArchiveScan, items: PlayableItem[]): PlaybackPlan {
  return {
    items,
    files: [...archive.files.values()].map(({ path, size, headerOffset, compressedSize, method }) => ({ path, key: collisionKey(path), offset: dataOffset(bytes, headerOffset), compressedSize, size, method })),
  };
}

/**
 * The index key of a requested path, or null when it could never name a package file (absolute, "..", backslashes,
 * control characters). The zip scan refused names that differ only in case, so a different letter case still finds the
 * one file meant (packages made on Windows often mix them).
 */
export const requestedKey = (path: string): string | null => (checkEntryName(path) === null && !path.endsWith('/') ? collisionKey(path) : null);

const TYPES: Record<string, string> = {
  html: 'text/html',
  htm: 'text/html',
  xhtml: 'application/xhtml+xml',
  xht: 'application/xhtml+xml',
  js: 'text/javascript',
  mjs: 'text/javascript',
  css: 'text/css',
  json: 'application/json',
  xml: 'application/xml',
  xsd: 'application/xml',
  dtd: 'application/xml-dtd',
  txt: 'text/plain',
  vtt: 'text/vtt',
  csv: 'text/csv',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  wav: 'audio/wav',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  ogv: 'video/ogg',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  otf: 'font/otf',
  eot: 'application/vnd.ms-fontobject',
  pdf: 'application/pdf',
  wasm: 'application/wasm',
};

/** From the extension only; no charset, so a page's own declaration counts. Anything unknown is a plain download. */
export const contentTypeOf = (path: string): string => TYPES[/\.([A-Za-z0-9]{1,8})$/.exec(path)?.[1]?.toLowerCase() ?? ''] ?? 'application/octet-stream';
export const isHtmlType = (type: string) => type === 'text/html' || type === 'application/xhtml+xml';

/** The largest HTML file served: it is held in memory to add the runtime script (other files are streamed). */
export const MAX_HTML_BYTES = 10 * 1024 * 1024;
/** Why a package that is valid SCORM still cannot be added (in the errors of 422 SCORM_PACKAGE_INVALID). */
export const HTML_TOO_LARGE = 'SCORM_HTML_TOO_LARGE';
export const hasTooLargeHtml = (plan: PlaybackPlan) => plan.files.some((file) => file.size > MAX_HTML_BYTES && isHtmlType(contentTypeOf(file.path)));

/** The runtime script's reserved name under a launch (it is served before any package file of that name). */
export const RUNTIME_PATH = '~academiapath/runtime.js';

/**
 * Adds `<script src>` as the first thing in the page's head, before any script of the package. Works on the bytes, so
 * the page's own encoding is kept (UTF-16 is recognised by its byte order mark), and the tag is short, so an encoding
 * declaration after it is still found by the browser.
 */
export function injectRuntime(html: Buffer, src: string): Buffer {
  const tag = `<script src="${src}"></script>`;
  const utf16le = html[0] === 0xff && html[1] === 0xfe;
  const utf16be = html[0] === 0xfe && html[1] === 0xff;
  if (utf16le || utf16be) {
    // A big-endian page is served as little-endian: the byte order mark says so.
    const text = Buffer.from(html.subarray(0, html.length - (html.length % 2)));
    if (utf16be) text.swap16();
    const page = text.toString('utf16le');
    const at = headPosition(page);
    return Buffer.from(page.slice(0, at) + tag + page.slice(at), 'utf16le');
  }
  // latin1 maps every byte to one character, so positions are byte offsets.
  const at = headPosition(html.toString('latin1'));
  return Buffer.concat([html.subarray(0, at), Buffer.from(tag, 'latin1'), html.subarray(at)]);
}

/** Just after `<head>`; without one, after the document type, comments and `<html>` that start the page. */
function headPosition(page: string): number {
  let at = page.startsWith('\u00ef\u00bb\u00bf') ? 3 : page.startsWith('\ufeff') ? 1 : 0;
  for (;;) {
    const rest = /\S/.exec(page.slice(at, at + 100_000));
    if (!rest) return at;
    const start = at + rest.index;
    const next = page.slice(start, start + 6).toLowerCase();
    let end: number;
    if (next.startsWith('<!--')) end = page.indexOf('-->', start) + 3;
    else if (next.startsWith('<!') || next.startsWith('<?')) end = page.indexOf('>', start) + 1;
    else if (/^<html[\s>]/.test(next) || /^<head[\s>]/.test(next)) end = page.indexOf('>', start) + 1;
    else return start;
    // An unterminated tag or comment: before it.
    if (end < start + 3) return start;
    at = end;
    if (next.startsWith('<head')) return at;
  }
}

/** One `bytes=` range (players of audio and video ask for one); null for none or several, 'invalid' when outside the file. */
export function parseRange(header: string | undefined, size: number): { start: number; end: number } | 'invalid' | null {
  const match = header ? /^bytes=(\d{0,15})-(\d{0,15})$/.exec(header.trim()) : null;
  if (!match || (match[1] === '' && match[2] === '')) return null;
  const start = match[1] === '' ? Math.max(0, size - Number(match[2])) : Number(match[1]);
  const end = match[1] === '' || match[2] === '' ? size - 1 : Math.min(size - 1, Number(match[2]));
  return start > end || start >= size ? 'invalid' : { start, end };
}
