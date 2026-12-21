/**
 * AP-MAIL-01: the MIME builder — UTF-8 subjects as RFC 2047 encoded words, header injection, base64url for Gmail,
 * Bcc chunking — and the email text (escaped, no private content).
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { renderNotificationEmail } from '../../src/messaging/email/content.js';
import { buildMime, chunk, encodeHeaderWords, escapeHtml, headerText, MAX_RECIPIENTS, MimeError, toRaw, type MailMessage } from '../../src/messaging/email/mime.js';
import { isReservedAddress } from '../../src/messaging/email/outbox.js';
import { readMime } from '../helpers/fake-google.js';

const message = (overrides: Partial<MailMessage> = {}): MailMessage => ({
  fromName: 'AcademiaPath',
  from: 'it.training@school.example.org',
  to: ['ana@school.example.org'],
  bcc: [],
  subject: 'Hello',
  text: 'Plain text',
  html: '<p>HTML</p>',
  language: 'en',
  ...overrides,
});

describe('AP-MAIL-01 MIME builder', () => {
  it('writes an ASCII subject as is and a UTF-8 subject as encoded words that decode back exactly', () => {
    assert.equal(encodeHeaderWords('A grade was released'), 'A grade was released');
    const subject = 'Se publicó una calificación en GTI-101 Gestión de TI — ñandú 🎓 '.repeat(3).trim();
    const encoded = encodeHeaderWords(subject);
    for (const line of encoded.split('\r\n')) {
      assert.match(line.trim(), /^=\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=$/);
      assert.ok(line.trim().length <= 75, 'an encoded word is at most 75 characters');
    }
    const mime = buildMime(message({ subject }));
    assert.equal(readMime(mime).subject, subject);
  });

  it('never lets a value start a new header (CR/LF injection)', () => {
    assert.equal(headerText('Hi\r\nBcc: victim@school.example.org'), 'Hi Bcc: victim@school.example.org');
    const mime = buildMime(message({ subject: 'Hi\r\nBcc: victim@school.example.org\nX-Evil: 1', fromName: 'Academia\rPath\n' }));
    const head = mime.split('\r\n\r\n')[0]!;
    assert.equal(head.split('\r\n').filter((line) => /^bcc:/i.test(line)).length, 0);
    assert.equal(head.split('\r\n').filter((line) => /^x-evil:/i.test(line)).length, 0);
    assert.ok(!/\r(?!\n)|(?<!\r)\n/.test(mime), 'only CRLF line endings');
    assert.throws(() => buildMime(message({ to: ['ana@school.example.org\r\nBcc: x@y.example.org'] })), MimeError);
    assert.throws(() => buildMime(message({ bcc: ['"Ana" <ana@school.example.org>'] })), MimeError);
    assert.throws(() => buildMime(message({ to: ['a@b.example.org, c@d.example.org'] })), MimeError);
    assert.throws(() => buildMime(message({ to: [] })), MimeError);
  });

  it('encodes the message as base64url for Gmail and keeps both parts in UTF-8', () => {
    const mime = buildMime(message({ text: 'Línea ñ ? > / +', html: '<p>ñ</p>' }));
    const raw = toRaw(mime);
    assert.match(raw, /^[A-Za-z0-9_-]+$/, 'base64url: no +, / or padding');
    const back = Buffer.from(raw, 'base64url').toString('utf8');
    assert.equal(back, mime);
    const read = readMime(back);
    assert.equal(read.text, 'Línea ñ ? > / +');
    assert.equal(read.html, '<p>ñ</p>');
    assert.match(read.headers['content-type']!, /^multipart\/alternative; boundary="ap-[0-9a-f]{24}"$/);
    assert.equal(read.headers['auto-submitted'], 'auto-generated');
    assert.equal(read.headers['content-language'], 'en');
    assert.equal(read.from, '"AcademiaPath" <it.training@school.example.org>');
  });

  it('chunks recipients by 90 and folds long Bcc lists under the line limit', () => {
    const recipients = Array.from({ length: 200 }, (_, i) => `student.${i}@school.example.org`);
    const chunks = chunk(recipients);
    assert.equal(MAX_RECIPIENTS, 90);
    assert.deepEqual(chunks.map((part) => part.length), [90, 90, 20]);
    assert.deepEqual(chunks.flat(), recipients);
    const mime = buildMime(message({ to: ['it.training@school.example.org'], bcc: chunks[0]! }));
    assert.ok(mime.split('\r\n').every((line) => line.length <= 998));
    const read = readMime(mime);
    assert.deepEqual(read.bcc, chunks[0]);
    assert.deepEqual(read.to, ['it.training@school.example.org']);
    assert.throws(() => buildMime(message({ bcc: recipients.slice(0, 91) })), MimeError);
  });

  it('escapes HTML and recognizes reserved test domains', () => {
    assert.equal(escapeHtml(`<script>"&'`), '&lt;script&gt;&quot;&amp;&#39;');
    for (const address of ['a@example.com', 'a@mail.example.org', 'a@example.net', 'a@academiapath.example', 'a@x.test', 'a@x.invalid', 'a@localhost', 'a@x.localhost']) {
      assert.equal(isReservedAddress(address), true, address);
    }
    for (const address of ['a@school.edu.pe', 'a@examples.com', 'a@example.com.pe']) assert.equal(isReservedAddress(address), false, address);
  });

  it('says only that a grade was released, escapes titles in HTML and links absolutely', () => {
    const email = renderNotificationEmail({
      type: 'grade_released',
      locale: 'es',
      data: { activityTitle: 'Examen final', score: '17' },
      course: { code: 'GTI-101', title: 'Gestión de TI' },
      link: 'https://lms.school.example.org/courses/1/grades',
      settingsLink: 'https://lms.school.example.org/notifications/preferences',
      timeZone: 'America/Lima',
    });
    assert.equal(email.subject, 'Se publicó una calificación en GTI-101 Gestión de TI');
    assert.ok(!email.text.includes('Examen final') && !email.text.includes('17') && !email.html.includes('Examen final'));
    assert.match(email.text, /https:\/\/lms\.school\.example\.org\/courses\/1\/grades/);
    assert.match(email.text, /notifications\/preferences/);
    const announcement = renderNotificationEmail({
      type: 'announcement',
      locale: 'en',
      data: { title: '<b>Exam</b> & "room"' },
      course: null,
      link: 'https://lms.school.example.org/announcements/1',
      settingsLink: 'https://lms.school.example.org/notifications/preferences',
      timeZone: 'America/Lima',
    });
    assert.ok(announcement.html.includes('&lt;b&gt;Exam&lt;/b&gt; &amp; &quot;room&quot;'));
    assert.ok(!announcement.html.includes('<b>Exam'));
    assert.ok(!/<img|<script|tracking/i.test(announcement.html));
  });
});
