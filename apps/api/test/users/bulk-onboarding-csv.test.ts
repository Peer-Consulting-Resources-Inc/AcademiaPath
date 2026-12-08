/**
 * AP-ENROLL-02: the bulk onboarding CSV, without a database. A file may use commas or semicolons (Spanish-locale Excel),
 * start with a UTF-8 BOM, end lines with CRLF and quote fields (with the delimiter, doubled quotes or a line break
 * inside). With a header, columns are email (required), given_name, family_name, preferred_language (es or en),
 * institutional_id and role (student only); without one, each line is `email[,role]` as before. Every row is reported
 * with a field-level reason; emails are compared case-insensitively. The links file escapes spreadsheet formulas.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { activationLinksCsv, csvCell, ImportFileError, MAX_IMPORT_ROWS, parseEnrollmentCsv, readCsv } from '../../src/users/bulk-onboarding.js';

const rowsOf = (csv: string) => parseEnrollmentCsv(csv).rows.map((r) => [r.line, r.email, r.errorCode, r.errorField]);

describe('bulk onboarding CSV (AP-ENROLL-02)', () => {
  it('reads comma and semicolon files, a BOM, CRLF line endings and quoted fields', () => {
    const comma = readCsv('email,given_name,family_name\r\nana@x.example,Ana,"Quispe, Mamani"\r\n');
    assert.equal(comma.delimiter, ',');
    assert.deepEqual(comma.records, [
      { line: 1, fields: ['email', 'given_name', 'family_name'] },
      { line: 2, fields: ['ana@x.example', 'Ana', 'Quispe, Mamani'] },
    ]);
    const semicolon = readCsv('﻿email;given_name;family_name\r\n"luis@x.example";"Luis ""Lucho""";"Pérez; Ríos"\r\n\r\n');
    assert.equal(semicolon.delimiter, ';');
    assert.deepEqual(semicolon.records.map((r) => r.fields), [
      ['email', 'given_name', 'family_name'],
      ['luis@x.example', 'Luis "Lucho"', 'Pérez; Ríos'],
    ]);
    // A line break inside quotes stays in the field; the next record keeps its physical line number.
    const multiline = readCsv('email,given_name\n"a@x.example","Ana\nMaría"\nb@x.example,Beto');
    assert.deepEqual(multiline.records.map((r) => [r.line, r.fields[1]]), [
      [1, 'given_name'],
      [2, 'Ana\nMaría'],
      [4, 'Beto'],
    ]);
    // Old Mac line endings, and spaces around unquoted fields.
    assert.deepEqual(readCsv('email\r a@x.example \r').records.map((r) => r.fields), [['email'], ['a@x.example']]);
  });

  it('maps header columns (any case, spaces or hyphens) and normalizes values', () => {
    const parsed = parseEnrollmentCsv('Email; Given Name ;FAMILY-NAME;preferred_language;institutional_id\nAna.Q@Example.EDU;Ana;Quispe;EN;20231234\nb@x.example;Beto;Ríos;;');
    assert.equal(parsed.delimiter, ';');
    assert.equal(parsed.hasNameColumns, true);
    assert.deepEqual(
      parsed.rows.map((r) => [r.line, r.email, r.givenName, r.familyName, r.preferredLocale, r.institutionalId, r.errorCode]),
      [
        [2, 'ana.q@example.edu', 'Ana', 'Quispe', 'en', '20231234', null],
        [3, 'b@x.example', 'Beto', 'Ríos', null, null, null],
      ],
    );
  });

  it('reports every row with a field-level reason: invalid email, duplicate, language, name, id, role, extra columns', () => {
    const csv = [
      'email,given_name,family_name,preferred_language,institutional_id,role',
      'ok@x.example,Ok,Row,es,A-1,student',
      'not an email,Bad,Email,,,',
      'OK@X.EXAMPLE,Same,Person,,,',
      'lang@x.example,Lang,Bad,fr,,',
      'name@x.example,Bad\u0007,Name,,,',
      `long@x.example,${'x'.repeat(101)},Name,,,`,
      'id@x.example,Id,Bad,,has space,',
      'staff@x.example,Staff,Role,,,instructor',
      'dean@x.example,Dean,Role,,,dean',
      'extra@x.example,Too,Many,es,B-2,student,surprise',
    ].join('\n');
    assert.deepEqual(rowsOf(csv), [
      [2, 'ok@x.example', null, null],
      [3, 'not an email', 'INVALID_EMAIL', 'email'],
      [4, 'ok@x.example', 'DUPLICATE_ROW', 'email'],
      [5, 'lang@x.example', 'INVALID_LANGUAGE', 'preferred_language'],
      [6, 'name@x.example', 'INVALID_NAME', 'given_name'],
      [7, 'long@x.example', 'INVALID_NAME', 'given_name'],
      [8, 'id@x.example', 'INVALID_INSTITUTIONAL_ID', 'institutional_id'],
      [9, 'staff@x.example', 'ROLE_NOT_ALLOWED', 'role'],
      [10, 'dean@x.example', 'INVALID_ROLE', 'role'],
      [11, 'extra@x.example', 'INVALID_ROW', null],
    ]);
  });

  it('keeps the old format: `email[,role]` lines, an optional email,role header, blank lines ignored', () => {
    const parsed = parseEnrollmentCsv('email,role\nA@x.example\n\n"b@x.example",student\nnot-an-email\nc@x.example,instructor\nd@x.example,dean\na@x.example\ne@x.example,student,extra');
    assert.equal(parsed.hasNameColumns, false);
    assert.deepEqual(
      parsed.rows.map((r) => [r.line, r.errorCode]),
      [
        [2, null],
        [4, null],
        [5, 'INVALID_EMAIL'],
        [6, 'ROLE_NOT_ALLOWED'],
        [7, 'INVALID_ROLE'],
        [8, 'DUPLICATE_ROW'],
        [9, 'INVALID_ROW'],
      ],
    );
    // Without any header line: the first line is a student.
    assert.deepEqual(parseEnrollmentCsv('first@x.example\nsecond@x.example;student').rows.map((r) => [r.line, r.email, r.errorCode]), [
      [1, 'first@x.example', null],
      [2, 'second@x.example', null],
    ]);
  });

  it('refuses a header without an email column or with an unknown or repeated column (nothing guessed)', () => {
    for (const header of ['given_name,family_name', 'email,first_name', 'email,email']) {
      assert.throws(() => parseEnrollmentCsv(`${header}\na@x.example,Ana`), (error: unknown) => error instanceof ImportFileError && error.code === 'IMPORT_HEADER_INVALID', header);
    }
  });

  it(`counts data rows for the ${MAX_IMPORT_ROWS}-row limit (header and blank lines excluded)`, () => {
    const file = (n: number) => ['email;given_name;family_name', ...Array.from({ length: n }, (_, i) => `s${i}@x.example;S;${i}`), '', ''].join('\r\n');
    assert.equal(parseEnrollmentCsv(file(500)).rows.length, 500);
    assert.equal(parseEnrollmentCsv(file(501)).rows.length, 501, 'the route refuses more than 500');
  });

  it('escapes spreadsheet formulas and quotes cells in the activation links file', () => {
    assert.equal(csvCell('=HYPERLINK("http://evil.example")', ','), `"'=HYPERLINK(""http://evil.example"")"`);
    for (const value of ['+1', '-1', '@sum', '\tx', '\rx']) assert.ok(csvCell(value, ',').startsWith(`"'`) || csvCell(value, ',').startsWith(`'`), value);
    assert.equal(csvCell('Ana', ';'), 'Ana');
    assert.equal(csvCell('Quispe; Mamani', ';'), '"Quispe; Mamani"');
    const file = activationLinksCsv(
      [{ email: 'ana@x.example', givenName: '=cmd', familyName: 'Quispe', link: 'http://localhost:3000/activate#token=abc', expiresAt: new Date('2026-12-09T15:00:00.000Z') }],
      ';',
    );
    assert.ok(file.startsWith('﻿'), 'a BOM, so spreadsheets read accents');
    assert.deepEqual(file.slice(1).split('\r\n'), ['email;given_name;family_name;activation_link;expires_at', `ana@x.example;'=cmd;Quispe;http://localhost:3000/activate#token=abc;2026-12-09T15:00:00.000Z`, '']);
  });
});
