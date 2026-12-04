/**
 * AP-CONTENT-01: rich-text lessons (a limited Markdown, `format: 'markdown'`) next to plain lessons (`format` absent or
 * 'plain', stored and shown exactly as before). The Markdown rules (allowed link schemes, no images, the plain-text copy
 * without Markdown syntax) run without a database; the API (validation, authorization, approval of the format, the
 * guided tutor and the quality rules reading the plain text) runs against a temporary PostgreSQL database with the shared
 * five-role world (skipped unless TEST_DATABASE_URL is set). Tests run in order. Synthetic content only.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { lessonText, markdownLinkProblems, markdownPlainText, pageContent } from '../../src/content/lesson.js';
import { ApiProblem } from '../../src/http/errors.js';
import { testServerUrl } from '../helpers/database.js';
import { createWorld, expectProblem, IN_A, ROLES, type Person, type Role, type World } from '../helpers/authz.js';

/** Markdown syntax that must never reach the tutor, quality rules or search. */
const MARKDOWN_SYNTAX = /\*\*|__|\]\(|^#{1,6} |^\s*[-*+] |^\s*\d+\. |^> |`|^\|.*\||^-{3,}$/m;
const LESSON = [
  '## The service value chain',
  '',
  'The **value chain** turns *demand* into value. Read [the official guide](https://example.edu/itil) and the `plan` activity.',
  '',
  '- Plan and improve',
  '- Engage',
  '  - With users',
  '',
  '1. Design',
  '2. Deliver',
  '',
  '> Focus on value.',
  '',
  '---',
  '',
  '| Activity | Purpose |',
  '| --- | --- |',
  '| Plan | Shared vision |',
  '',
  '```',
  'obtain -> build',
  '```',
].join('\n');

const problemOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof ApiProblem, String(error));
    return error;
  }
  assert.fail('expected an ApiProblem');
};

describe('lesson Markdown rules (no database)', () => {
  it('the plain-text copy keeps the words and drops every Markdown mark', () => {
    assert.equal(
      markdownPlainText(LESSON),
      [
        'The service value chain',
        'The value chain turns demand into value. Read the official guide and the plan activity.',
        'Plan and improve\nEngage\nWith users',
        'Design\nDeliver',
        'Focus on value.',
        'Activity · Purpose\nPlan · Shared vision',
        'obtain -> build',
      ].join('\n\n'),
    );
    assert.doesNotMatch(markdownPlainText(LESSON), MARKDOWN_SYNTAX);
    // Raw HTML is text: it is kept as written (it is displayed that way), never interpreted.
    assert.equal(markdownPlainText('Before <b onclick="alert(1)">bold</b> after'), 'Before <b onclick="alert(1)">bold</b> after');
    assert.equal(markdownPlainText('<script>alert(1)</script>'), '<script>alert(1)</script>');
  });

  it('allows https, http and mailto links only; refuses javascript:, data:, vbscript:, file:, relative links and images, wherever they hide', () => {
    for (const ok of [
      '[guide](https://example.edu/a)',
      '[old](http://example.edu/b)',
      '[mail](mailto:tutor@example.edu)',
      '<https://example.edu/c>',
      'Visit www.example.edu today',
      'Write to tutor@example.edu',
      'Plain words: javascript and data are fine as text.',
    ]) {
      assert.deepEqual(markdownLinkProblems(ok), [], ok);
    }
    const refused: Array<[string, string]> = [
      ['[x](javascript:alert(1))', 'link_scheme'],
      ['[x](JaVaScRiPt:alert(1))', 'link_scheme'],
      ['[x](javascript&#58;alert(1))', 'link_scheme'],
      ['[x]( javascript:alert(1) )', 'link_scheme'],
      ['<javascript:alert(1)>', 'link_scheme'],
      ['[x](data:text/html;base64,PHNjcmlwdD4=)', 'link_scheme'],
      ['[x](vbscript:msgbox(1))', 'link_scheme'],
      ['[x](file:///etc/passwd)', 'link_scheme'],
      ['[x](/courses/abc)', 'link_scheme'],
      ['[x][ref]\n\n[ref]: javascript:alert(1)', 'link_scheme'],
      ['![logo](https://example.edu/logo.png)', 'image_not_supported'],
      ['![x][img]\n\n[img]: https://example.edu/i.png', 'image_not_supported'],
    ];
    for (const [markdown, code] of refused) {
      const problems = markdownLinkProblems(markdown);
      assert.ok(problems.length > 0 && problems.every((p) => p.code === code), `${markdown}: ${JSON.stringify(problems)}`);
    }
    assert.deepEqual(markdownLinkProblems('ok\n\n[bad](javascript:x)').map((p) => p.line), [3], 'the line is reported');
  });

  it('a lesson is stored with its format and a plain-text copy; plain lessons exactly as before; problems are field errors', () => {
    assert.deepEqual(pageContent('Line one\n**not bold here**', 'plain'), { body: 'Line one\n**not bold here**' });
    assert.deepEqual(pageContent('Hello **world**', 'markdown'), { body: 'Hello **world**', format: 'markdown', plainText: 'Hello world' });
    const problem = problemOf(() => pageContent('[a](javascript:alert(1))\n\n![b](https://example.edu/b.png)', 'markdown'));
    assert.deepEqual([problem.status, problem.code], [422, 'INVALID_LESSON_MARKDOWN']);
    assert.deepEqual(problem.errors, [
      { field: '/body/body', code: 'link_scheme' },
      { field: '/body/body', code: 'image_not_supported' },
    ]);
    assert.match(problem.message, /line 1/);
    // Reading: absent format is plain; the plain text of a Markdown lesson comes from its stored copy.
    assert.deepEqual(lessonText({ body: '**x**' }), { body: '**x**', format: 'plain', plainText: '**x**' });
    assert.deepEqual(lessonText({ body: '**x**', format: 'markdown', plainText: 'x' }), { body: '**x**', format: 'markdown', plainText: 'x' });
    assert.deepEqual(lessonText({ body: '**y**', format: 'markdown' }), { body: '**y**', format: 'markdown', plainText: 'y' }, 'derived when the copy is missing');
  });
});

describe('rich-text lessons (PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let w: World;
  const ids: Record<string, string> = {};
  const id = (key: string) => {
    assert.ok(ids[key], `missing fixture ${key}`);
    return ids[key]!;
  };
  const A = () => `/courses/${w.courses.A.id}`;
  const act = (activityId: string) => w.activityUrl('A', activityId);
  const createUrl = () => `${A()}/sections/${w.courses.A.sectionId}/activities`;
  const stored = async (activityId: string) =>
    (await w.database.pool.query<{ config: Record<string, unknown>; approved_config: Record<string, unknown> | null }>('SELECT config, approved_config FROM activities WHERE id = $1', [activityId])).rows[0]!;
  const callers: Array<Person | null> = [null, 'outsider', 'studentB', ...ROLES.map((role) => IN_A[role])];
  const roles = (administrator: number, design_team: number, instructor: number, non_editing_instructor: number, student: number) => ({ administrator, design_team, instructor, non_editing_instructor, student });
  const expected = (byRole: Record<Role, number>) => (who: Person | null) =>
    who === null ? 401 : who === 'outsider' || who === 'studentB' ? 404 : byRole[(Object.keys(IN_A) as Role[]).find((role) => IN_A[role] === who)!];

  before(async () => {
    w = await createWorld();
  });
  after(async () => {
    await w?.close();
  });

  it('a Markdown lesson stores its format and plain text; a lesson without a format is stored and shown exactly as before', async () => {
    const markdown = await w.ok<{ id: string; content: Record<string, unknown> }>('instructor', 'POST', createUrl(), 201, { payload: { type: 'page', title: 'Value chain', body: LESSON, format: 'markdown' } });
    assert.deepEqual(markdown.content, { body: LESSON, format: 'markdown' }, 'the plain-text copy is internal');
    const row = await stored(markdown.id);
    assert.equal(row.config.format, 'markdown');
    assert.equal(row.config.plainText, markdownPlainText(LESSON));
    ids.markdown = markdown.id;

    const plainBody = 'Line one\n# not a heading\n**not bold**';
    const plain = await w.ok<{ id: string; content: Record<string, unknown> }>('instructor', 'POST', createUrl(), 201, { payload: { type: 'page', title: 'Plain', body: plainBody } });
    assert.deepEqual(plain.content, { body: plainBody, format: 'plain' });
    assert.deepEqual((await stored(plain.id)).config, { body: plainBody }, 'plain lessons are stored exactly as before');
    const explicit = await w.ok<{ id: string }>('instructor', 'POST', createUrl(), 201, { payload: { type: 'page', title: 'Explicit plain', body: plainBody, format: 'plain' } });
    assert.deepEqual((await stored(explicit.id)).config, { body: plainBody });
    ids.plain = plain.id;
  });

  it('validation: an unknown format is 400; unsafe links and images are 422 with field errors; raw HTML is accepted as text', async () => {
    const post = (body: string, format: unknown = 'markdown') => w.call('instructor', 'POST', createUrl(), { payload: { type: 'page', title: 'Prueba', body, format } });
    expectProblem(await post('Hola', 'html'), 400, 'VALIDATION_ERROR');
    expectProblem(await post('Hola', 'MARKDOWN'), 400, 'VALIDATION_ERROR');
    for (const body of ['[x](javascript:alert(1))', '[x](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)', '<vbscript:msgbox(1)>', '![x](https://example.edu/a.png)']) {
      const res = await post(`Intro\n\n${body}`);
      expectProblem(res, 422, 'INVALID_LESSON_MARKDOWN');
      assert.equal(res.json().errors[0].field, '/body/body', body);
    }
    // The same text in a plain lesson is just text (it was always shown as text).
    assert.equal((await post('[x](javascript:alert(1))', 'plain')).statusCode, 201);
    // Raw HTML and event-handler-like text are kept as text (the browser shows them, never runs them).
    const html = await w.ok<{ id: string; content: { body: string } }>('instructor', 'POST', createUrl(), 201, {
      payload: { type: 'page', title: 'HTML as text', body: 'See <img src=x onerror="alert(1)"> and <script>alert(2)</script>', format: 'markdown' },
    });
    assert.match(String((await stored(html.id)).config.plainText), /<img src=x onerror="alert\(1\)">/);
    // Editing is validated the same way.
    expectProblem(await w.call('instructor', 'PUT', act(html.id), { payload: { title: 'HTML as text', body: '[y](javascript:void(0))', format: 'markdown' } }), 422, 'INVALID_LESSON_MARKDOWN');
  });

  it('authorization is unchanged: who may create, edit and read lessons', async () => {
    const create = expected(roles(201, 201, 201, 403, 403));
    for (const who of callers) {
      const res = await w.call(who, 'POST', createUrl(), { payload: { type: 'page', title: `Lesson by ${who}`, body: '**Bold** text', format: 'markdown' } });
      assert.equal(res.statusCode, create(who), `create as ${who}: ${res.body}`);
    }
    const edit = expected(roles(200, 200, 200, 403, 403));
    for (const who of callers) {
      const res = await w.call(who, 'PUT', act(id('markdown')), { payload: { title: 'Value chain', body: LESSON, format: 'markdown' } });
      assert.equal(res.statusCode, edit(who), `edit as ${who}: ${res.body}`);
    }
    await w.approve('A', id('markdown'));
    const read = expected(roles(200, 200, 200, 200, 200));
    for (const who of callers) {
      const res = await w.call(who, 'GET', act(id('markdown')));
      assert.equal(res.statusCode, read(who), `read as ${who}: ${res.body}`);
      if (res.statusCode === 200) assert.equal(res.json().content.format, 'markdown', `${who}`);
    }
  });

  it('the format is approved content: a change of format waits for approval, and students see the approved one', async () => {
    const studentView = async () => (await w.ok<{ content: { body: string; format: string } }>('student', 'GET', act(id('markdown')), 200)).content;
    assert.deepEqual(await studentView(), { body: LESSON, format: 'markdown' });
    await w.ok('instructor', 'PUT', act(id('markdown')), 200, { payload: { title: 'Value chain', body: 'Now plain **text**', format: 'plain' } });
    assert.deepEqual(await studentView(), { body: LESSON, format: 'markdown' }, 'the approved version is unchanged');
    const staff = await w.ok<{ content: { format: string }; liveVersion: { content: { format: string } } }>('instructor', 'GET', act(id('markdown')), 200);
    assert.deepEqual([staff.content.format, staff.liveVersion.content.format], ['plain', 'markdown']);
    await w.approve('A', id('markdown'));
    assert.deepEqual(await studentView(), { body: 'Now plain **text**', format: 'plain' });
    // Back to Markdown, approved again.
    await w.ok('instructor', 'PUT', act(id('markdown')), 200, { payload: { title: 'Value chain', body: LESSON, format: 'markdown' } });
    await w.approve('A', id('markdown'));
    assert.deepEqual(await studentView(), { body: LESSON, format: 'markdown' });
    assert.equal((await stored(id('markdown'))).approved_config!.plainText, markdownPlainText(LESSON), 'the approved copy carries the plain text');
  });

  it('the guided tutor quotes the plain text, never Markdown syntax', async () => {
    const message = await w.ok<{ text: string; citations: Array<{ activityId: string; excerpt: string }> }>('student', 'POST', `${A()}/tutor/messages`, 200, {
      payload: { question: 'value chain demand', language: 'en' },
    });
    const cited = message.citations.filter((c) => c.activityId === id('markdown'));
    assert.ok(cited.length > 0, JSON.stringify(message));
    for (const citation of cited) assert.doesNotMatch(citation.excerpt, MARKDOWN_SYNTAX, citation.excerpt);
    assert.doesNotMatch(message.text, /\*\*|\]\(/);
    assert.ok(cited.some((c) => c.excerpt.includes('The value chain turns demand into value.')), JSON.stringify(cited));
    const guide = await w.ok<{ blocks: Array<{ text: string | null; items: string[] }> }>('student', 'POST', `${A()}/tutor/guide`, 200, {
      payload: { action: 'explain', activityId: id('markdown'), language: 'en' },
    });
    const text = guide.blocks.flatMap((b) => [b.text ?? '', ...b.items]).join('\n');
    assert.ok(text.length > 0);
    assert.doesNotMatch(text, MARKDOWN_SYNTAX, text);
  });

  it('quality rules read the plain text (empty lessons, placeholders) and still check link targets', async () => {
    const report = async (body: string) => {
      const { id: activityId } = await w.ok<{ id: string }>('instructor', 'POST', createUrl(), 201, { payload: { type: 'page', title: 'Quality', body, format: 'markdown' } });
      return (await w.ok<{ findings: Array<{ code: string; value: string | null }> }>('instructor', 'GET', `${act(activityId)}/quality`, 200)).findings.map((f) => [f.code, f.value]);
    };
    assert.deepEqual(await report('---'), [['PAGE_BODY_EMPTY', null]], 'only a horizontal rule: no text');
    assert.deepEqual(await report('Write the **TODO** list'), [['PLACEHOLDER_TEXT', 'TODO']]);
    assert.deepEqual(await report('See [the old site](http://example.edu/old)'), [['TEXT_LINK_INSECURE', 'http://example.edu/old']], 'the link target is checked');
    const missing = `${A()}/activities/00000000-0000-4000-8000-000000000000`;
    assert.deepEqual((await report(`Go to [the reading](https://academiapath.example${missing})`)).map(([code]) => code), ['INTERNAL_LINK_BROKEN']);
  });
});
