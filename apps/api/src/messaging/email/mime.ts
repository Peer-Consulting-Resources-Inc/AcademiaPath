/**
 * AP-MAIL-01: builds the RFC 5322 / MIME message handed to Gmail's users.messages.send (`raw`, base64url). No
 * dependency: a multipart/alternative message with a UTF-8 plain-text part and a simple HTML part, both base64.
 *
 * Header safety: every value placed in a header has CR, LF and other control characters removed; addresses must be
 * plain `local@domain` (no display names, quotes, commas or angle brackets) or the message is refused; a subject with
 * non-ASCII characters is written as RFC 2047 encoded words (UTF-8, base64), never split inside a character. Long
 * address lists are folded so no header line exceeds the 998-character limit.
 */
import { randomBytes } from 'node:crypto';

export type MailMessage = {
  fromName: string;
  from: string;
  to: string[];
  bcc: string[];
  subject: string;
  text: string;
  html: string;
  /** Content language of the bodies (es or en). */
  language: string;
};

/** Recipients per message (Bcc); Gmail allows more, this keeps every message well below its limits. */
export const MAX_RECIPIENTS = 90;
const ADDRESS = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;
/** Bytes per encoded word: 45 bytes are 60 base64 characters, so `=?UTF-8?B?…?=` stays within 75 characters. */
const WORD_BYTES = 45;

export class MimeError extends Error {}

/** Removes CR, LF and every other control character (a header value can never start a new header). */
export const headerText = (value: string) => value.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').trim();

export function isPlainAddress(value: string): boolean {
  return value.length <= 254 && ADDRESS.test(value);
}

function address(value: string): string {
  if (!isPlainAddress(value)) throw new MimeError('Invalid email address');
  return value;
}

/** RFC 2047: ASCII text stays as it is; anything else becomes UTF-8 base64 encoded words, folded onto lines. */
export function encodeHeaderWords(value: string): string {
  const clean = headerText(value);
  if (/^[\x20-\x7e]*$/.test(clean)) return clean;
  const words: string[] = [];
  let bytes: Buffer[] = [];
  let size = 0;
  for (const char of clean) {
    const encoded = Buffer.from(char, 'utf8');
    if (size + encoded.length > WORD_BYTES) {
      words.push(`=?UTF-8?B?${Buffer.concat(bytes).toString('base64')}?=`);
      bytes = [];
      size = 0;
    }
    bytes.push(encoded);
    size += encoded.length;
  }
  if (bytes.length) words.push(`=?UTF-8?B?${Buffer.concat(bytes).toString('base64')}?=`);
  return words.join('\r\n ');
}

/** A display name: quoted when ASCII, encoded words otherwise. */
function displayName(value: string): string {
  const clean = headerText(value).replace(/["\\]/g, '');
  return /^[\x20-\x7e]*$/.test(clean) ? `"${clean}"` : encodeHeaderWords(clean);
}

const foldAddresses = (values: string[]) => values.map(address).join(',\r\n ');
const base64Lines = (value: string) => (Buffer.from(value, 'utf8').toString('base64').match(/.{1,76}/g) ?? []).join('\r\n');

/** The full message text, lines ending in CRLF. */
export function buildMime(message: MailMessage, boundary = `ap-${randomBytes(12).toString('hex')}`): string {
  if (!message.to.length) throw new MimeError('A message needs a recipient');
  if (message.to.length + message.bcc.length > MAX_RECIPIENTS + 1) throw new MimeError('Too many recipients');
  const language = /^[a-z]{2}$/.test(message.language) ? message.language : 'es';
  const headers = [
    `From: ${displayName(message.fromName)} <${address(message.from)}>`,
    `To: ${foldAddresses(message.to)}`,
    ...(message.bcc.length ? [`Bcc: ${foldAddresses(message.bcc)}`] : []),
    `Subject: ${encodeHeaderWords(message.subject)}`,
    'MIME-Version: 1.0',
    'Auto-Submitted: auto-generated',
    `Content-Language: ${language}`,
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
  ];
  const part = (type: string, body: string) => [`--${boundary}`, `Content-Type: ${type}; charset=UTF-8`, 'Content-Transfer-Encoding: base64', '', base64Lines(body)];
  return [...headers, '', ...part('text/plain', message.text), ...part('text/html', message.html), `--${boundary}--`, ''].join('\r\n');
}

/** Gmail's `raw` field: the message in base64url. */
export const toRaw = (mime: string) => Buffer.from(mime, 'utf8').toString('base64url');

/** Splits recipients into messages of at most `size`. */
export function chunk<T>(items: readonly T[], size = MAX_RECIPIENTS): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size));
  return chunks;
}

const HTML_ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (char) => HTML_ESCAPES[char]!);
