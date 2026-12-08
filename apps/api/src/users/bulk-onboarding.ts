/**
 * AP-ENROLL-02 bulk student onboarding: reading the course CSV and writing the one-time activation links file.
 *
 * Accepted files (at most MAX_IMPORT_ROWS data rows): comma- or semicolon-separated (Spanish-locale Excel writes
 * semicolons; the first line with a delimiter decides), an optional UTF-8 BOM, LF, CRLF or CR line endings, and quoted
 * fields (RFC 4180: the delimiter, doubled quotes or a line break inside quotes). Unquoted fields are trimmed.
 *
 * With a header line (its first cell is `email`), columns are matched by name in any case, with spaces or hyphens for
 * underscores: `email` (required), `given_name`, `family_name`, `preferred_language` (`es` or `en`),
 * `institutional_id` and `role` (only `student`). An unknown or repeated column refuses the whole file. Without a
 * header, every line is `email[,role]`, as the import always accepted. Rows are validated here without a database;
 * whether an account exists (and so whether names are needed) is decided by the caller.
 */
import type { ImportErrorCode } from '../routes/user-schemas.js';
import { hasControlCharacters, isValidEmail, normalizeEmail } from './accounts.js';

export const MAX_IMPORT_ROWS = 500;
export const MAX_NAME_LENGTH = 100;
export type ImportField = 'email' | 'given_name' | 'family_name' | 'preferred_language' | 'institutional_id' | 'role';
export type Delimiter = ',' | ';';

export type ParsedRow = {
  line: number;
  email: string;
  givenName: string | null;
  familyName: string | null;
  preferredLocale: 'es' | 'en' | null;
  institutionalId: string | null;
  role: 'student' | null;
  errorCode: ImportErrorCode | null;
  errorField: ImportField | null;
};
export type ParsedFile = { delimiter: Delimiter; hasNameColumns: boolean; rows: ParsedRow[] };

/** A problem with the file itself (its header), not with one row. */
export class ImportFileError extends Error {
  constructor(
    readonly code: 'IMPORT_HEADER_INVALID',
    message: string,
  ) {
    super(message);
  }
}

const COLUMNS: readonly ImportField[] = ['email', 'given_name', 'family_name', 'preferred_language', 'institutional_id', 'role'];
const COURSE_ROLES = new Set(['design_team', 'instructor', 'non_editing_instructor', 'student']);
const INSTITUTIONAL_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** The delimiter of the first line that has one outside quotes (the more frequent of the two); comma by default. */
function detectDelimiter(text: string): Delimiter {
  let commas = 0;
  let semicolons = 0;
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (c === '"') quoted = !quoted;
    else if (!quoted && c === ',') commas += 1;
    else if (!quoted && c === ';') semicolons += 1;
    else if (!quoted && (c === '\n' || c === '\r')) {
      if (commas || semicolons) break;
    }
  }
  return semicolons > commas ? ';' : ',';
}

/** RFC 4180 records with the physical line each starts on; blank lines are skipped. */
export function readCsv(input: string): { delimiter: Delimiter; records: Array<{ line: number; fields: string[] }> } {
  const text = input.startsWith('﻿') ? input.slice(1) : input;
  const delimiter = detectDelimiter(text);
  const records: Array<{ line: number; fields: string[] }> = [];
  let fields: string[] = [];
  let field = '';
  let quotedField = false;
  let inQuotes = false;
  let line = 1;
  let recordLine = 1;
  const endField = () => {
    fields.push(quotedField ? field : field.trim());
    field = '';
    quotedField = false;
  };
  const endRecord = () => {
    endField();
    // Rows of empty cells (spreadsheets write `;;;` for blank lines) are blank lines too.
    if (fields.some((value) => value !== '')) records.push({ line: recordLine, fields });
    fields = [];
  };
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i]!;
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else inQuotes = false;
      } else {
        if (c === '\n' || (c === '\r' && text[i + 1] !== '\n')) line += 1;
        field += c;
      }
      continue;
    }
    if (c === '"' && field.trim() === '') {
      inQuotes = true;
      quotedField = true;
      field = '';
    } else if (c === delimiter) endField();
    else if (c === '\r' || c === '\n') {
      if (c === '\r' && text[i + 1] === '\n') i += 1;
      endRecord();
      line += 1;
      recordLine = line;
    } else if (!(quotedField && /\s/.test(c))) field += c;
  }
  if (field !== '' || quotedField || fields.length) endRecord();
  return { delimiter, records };
}

const normalizeHeader = (cell: string) => cell.trim().toLowerCase().replace(/[\s-]+/g, '_');

/** Reads and validates the rows of an onboarding CSV (see the module comment). Throws ImportFileError for the header. */
export function parseEnrollmentCsv(csv: string): ParsedFile {
  const { delimiter, records } = readCsv(csv);
  let columns: ImportField[] | null = null;
  let body = records;
  const first = records[0];
  if (first && normalizeHeader(first.fields[0] ?? '') === 'email') {
    const names = first.fields.map(normalizeHeader);
    for (const name of names) {
      if (!COLUMNS.includes(name as ImportField)) throw new ImportFileError('IMPORT_HEADER_INVALID', `Unknown column "${name}". Use: ${COLUMNS.join(', ')}.`);
    }
    if (new Set(names).size !== names.length) throw new ImportFileError('IMPORT_HEADER_INVALID', 'Each column can appear only once.');
    columns = names as ImportField[];
    body = records.slice(1);
  } else if (first && first.fields.some((cell) => COLUMNS.includes(normalizeHeader(cell) as ImportField)) && !first.fields[0]?.includes('@')) {
    throw new ImportFileError('IMPORT_HEADER_INVALID', 'The header must include an "email" column, first.');
  }

  const seen = new Set<string>();
  const rows = body.map(({ line, fields }): ParsedRow => {
    const cell = (name: ImportField) => {
      if (!columns) return name === 'email' ? (fields[0] ?? '') : name === 'role' ? (fields[1] ?? '') : '';
      const index = columns.indexOf(name);
      return index < 0 ? '' : (fields[index] ?? '');
    };
    const email = normalizeEmail(cell('email'));
    const row: ParsedRow = { line, email, givenName: null, familyName: null, preferredLocale: null, institutionalId: null, role: 'student', errorCode: null, errorField: null };
    const fail = (errorCode: ImportErrorCode, errorField: ImportField | null): ParsedRow => ({ ...row, errorCode, errorField });
    if (fields.length > (columns ? columns.length : 2)) return fail('INVALID_ROW', null);
    if (!isValidEmail(email)) return fail('INVALID_EMAIL', 'email');
    const roleText = cell('role').trim().toLowerCase();
    if (roleText && !COURSE_ROLES.has(roleText)) return fail('INVALID_ROLE', 'role');
    // Staff roles grant content and grading permissions: they are assigned one person at a time.
    if (roleText && roleText !== 'student') return fail('ROLE_NOT_ALLOWED', 'role');
    if (seen.has(email)) return fail('DUPLICATE_ROW', 'email');
    seen.add(email);
    for (const [name, key] of [
      ['given_name', 'givenName'],
      ['family_name', 'familyName'],
    ] as const) {
      const value = cell(name).trim();
      if (!value) continue;
      if (value.length > MAX_NAME_LENGTH || hasControlCharacters(value)) return fail('INVALID_NAME', name);
      row[key] = value;
    }
    const language = cell('preferred_language').trim().toLowerCase();
    if (language) {
      if (language !== 'es' && language !== 'en') return fail('INVALID_LANGUAGE', 'preferred_language');
      row.preferredLocale = language;
    }
    const institutionalId = cell('institutional_id').trim();
    if (institutionalId) {
      if (!INSTITUTIONAL_ID.test(institutionalId)) return fail('INVALID_INSTITUTIONAL_ID', 'institutional_id');
      row.institutionalId = institutionalId;
    }
    return row;
  });
  return { delimiter, hasNameColumns: Boolean(columns && (columns.includes('given_name') || columns.includes('family_name'))), rows };
}

/**
 * One cell of the links file: a value a spreadsheet would read as a formula (starting with =, +, -, @, a tab or a
 * carriage return) gets a leading apostrophe, and a cell with the delimiter, a quote or a line break is quoted.
 */
export function csvCell(value: string, delimiter: Delimiter): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /["\r\n]/.test(safe) || safe.includes(delimiter) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

export type ActivationLink = { email: string; givenName: string; familyName: string; link: string; expiresAt: Date };

/** The activation links file, in the uploaded file's delimiter, with a BOM so spreadsheets read accents. */
export function activationLinksCsv(links: readonly ActivationLink[], delimiter: Delimiter): string {
  const lines = [
    ['email', 'given_name', 'family_name', 'activation_link', 'expires_at'],
    ...links.map((link) => [link.email, link.givenName, link.familyName, link.link, link.expiresAt.toISOString()]),
  ].map((cells) => cells.map((cell) => csvCell(cell, delimiter)).join(delimiter));
  return `﻿${lines.join('\r\n')}\r\n`;
}
