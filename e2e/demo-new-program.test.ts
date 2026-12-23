/**
 * AP-DEMO-08 rehearsal of the short demo "a new program, its content and an online class", in EN and in ES, run through
 * e2e/run.sh against the production build and the FAKE Microsoft (no real endpoint is called). It follows the runbook
 * (docs/demo-runbook.md, "Short demo") through the real interface only, one browser window per account as on the day:
 *
 *   - before the demo: Integrations shows Microsoft Teams Connected and Teams is the live class platform;
 *   - administrator: New course (a certification program, a subject with three sections, a published offering) and the
 *     course's people;
 *   - course team: a made-up PDF as the first section's main study document, its study pack and a lesson, all sent for
 *     review (EN: the instructor, as in the runbook; ES: the design team, who can review but not their own work);
 *   - student: nothing of that shows before the administrator approves it;
 *   - instructor: a live online class with its Teams meeting; student: the certification tabs, the approved lesson and
 *     study pack and "Join Microsoft Teams", and still no unapproved lesson or unpublished class;
 *   - when Teams fails: the class just saved gets a pasted link; or the platform is set to "Other" for the next classes.
 *
 * As on the deployed demo, no term covers today: every term is made to end before today, and put back at the end with
 * the platform, the Teams connection and the enrollments. Clicks and page loads per account are counted, reported and
 * compared with the runbook's numbers. Synthetic data only.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { Browser, Locator, Page } from 'playwright';
import { makeStructuredPdf, type StyledLine } from '../apps/api/test/helpers/study-pack-fixtures.ts';
import { API, apiGet, apiWrite, BASE, context, EMAIL, launch, leaks, MESSAGES, sessionCookies, settle, type Locale, type Role } from './support.ts';

const FAKE_MS = process.env.E2E_FAKE_MICROSOFT ?? 'http://127.0.0.1:4556';
const TAG = Date.now().toString(36).toUpperCase();
/** Made by hand in the Teams app when AcademiaPath cannot create the meeting. */
const HAND_MADE = 'https://teams.microsoft.com/l/meetup-join/19%3ameeting_by-hand/0';
type Meeting = { subject: string; joinWebUrl: string; startDateTime: string; endDateTime: string };

const heading = (text: string): StyledLine => ({ text, size: 20, bold: true });
const TEXT = {
  en: {
    program: 'Harbour Operations',
    subject: 'Safe Mooring',
    sections: ['Mooring basics', 'Working in bad weather', 'Final practice'],
    document: 'Mooring handbook',
    lesson: 'Before your first class',
    body: 'Read the handbook and bring one question about mooring lines.',
    draft: 'Notes the team has not approved',
    session: 'Opening class',
    hidden: 'Class the team has not published',
    pages: [
      [heading('Chapter 1. Mooring lines'), 'A mooring line is a strong rope that holds a ship against the quay.', 'A bollard is a short iron post on the quay that receives the mooring line.', 'A fender is a rubber cushion that protects the hull from the quay.', 'The crew checks every mooring line before the ship arrives.', 'A worn line must be replaced before it is used again.'],
      [heading('Chapter 2. Tides and wind'), 'The tidal range is the difference in height between high water and low water.', 'A spring line is a mooring line that stops the ship from moving forward or backward.', 'A squall is a sudden strong wind that lasts a few minutes.', 'The crew tightens the lines when the tide falls and loosens them when it rises.', 'Strong wind from the sea pushes the ship away from the quay.'],
      [heading('Chapter 3. Safe work'), 'The snap-back zone is the area where a broken line can hit a person.', 'A toolbox talk is a short safety meeting held before the work starts.', 'Nobody stands in the snap-back zone while the lines are under load.', 'Every worker wears a helmet, gloves and a life jacket near the water.', 'The supervisor stops the work when the wind is too strong.'],
    ],
  },
  es: {
    program: 'Operaciones Portuarias',
    subject: 'Amarre Seguro',
    sections: ['Bases del amarre', 'Trabajo con mal tiempo', 'Práctica final'],
    document: 'Manual de amarre',
    lesson: 'Antes de tu primera clase',
    body: 'Lee el manual y trae una pregunta sobre los cabos de amarre.',
    draft: 'Notas que el equipo no ha aprobado',
    session: 'Clase inaugural',
    hidden: 'Clase que el equipo no ha publicado',
    pages: [
      [heading('Capítulo 1. Cabos de amarre'), 'Un cabo de amarre es una cuerda resistente que sujeta el barco al muelle.', 'Un noray es un poste corto de hierro del muelle que recibe el cabo de amarre.', 'Una defensa es un cojín de caucho que protege el casco contra el muelle.', 'La tripulación revisa cada cabo de amarre antes de la llegada del barco.', 'Un cabo gastado se cambia antes de volver a usarlo.'],
      [heading('Capítulo 2. Mareas y viento'), 'La amplitud de marea es la diferencia de altura entre la pleamar y la bajamar.', 'Un esprín es un cabo de amarre que evita que el barco avance o retroceda.', 'Una racha es un viento fuerte y repentino que dura pocos minutos.', 'La tripulación tensa los cabos cuando baja la marea y los afloja cuando sube.', 'El viento fuerte del mar aleja el barco del muelle.'],
      [heading('Capítulo 3. Trabajo seguro'), 'La zona de latigazo es el área donde un cabo roto puede golpear a una persona.', 'Una charla de seguridad es una reunión corta que se hace antes de empezar el trabajo.', 'Nadie se queda en la zona de latigazo mientras los cabos están bajo carga.', 'Cada trabajador usa casco, guantes y chaleco salvavidas cerca del agua.', 'La persona supervisora detiene el trabajo cuando el viento es demasiado fuerte.'],
    ],
  },
} satisfies Record<Locale, Record<string, unknown>>;

/** Clicks and page loads from the page shown after signing in. EN is the runbook's flow; ES adds the design team. */
type Count = { clicks: number; pageLoads: number };
const COUNTS: Record<Locale, Partial<Record<Role, Count>>> = {
  en: { admin: { clicks: 27, pageLoads: 7 }, instructor: { clicks: 23, pageLoads: 5 }, student: { clicks: 7, pageLoads: 5 } },
  es: { admin: { clicks: 31, pageLoads: 7 }, reviewer: { clicks: 16, pageLoads: 4 }, instructor: { clicks: 8, pageLoads: 2 }, student: { clicks: 7, pageLoads: 5 } },
};

let browser: Browser;
const consoleErrors: string[] = [];
const enrollments: Array<{ courseId: string; id: string }> = [];
let terms: Array<{ id: string; starts_on: string; ends_on: string }> = [];

async function sql<T>(query: string, params: unknown[] = []): Promise<T[]> {
  const pg = ((await import(process.env.PG_MODULE!)) as { default: typeof import('pg') }).default;
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    return (await client.query(query, params)).rows as T[];
  } finally {
    await client.end();
  }
}
const fake = async (path: string, body?: unknown) => (await fetch(`${FAKE_MS}/__fake/${path}`, body ? { method: 'POST', body: JSON.stringify(body) } : undefined)).json();
/** What the class form needs for a start `minutes` from now: the date and time in Lima, the form's own time zone. */
function lima(minutes: number) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(Date.now() + minutes * 60_000));
  const part = (type: string) => parts.find((p) => p.type === type)!.value;
  return { date: `${part('year')}-${part('month')}-${part('day')}`, time: `${part('hour')}:${part('minute')}` };
}

/**
 * One account's window. One click for each click, field entered or box ticked; two for a list or a file (open it, choose).
 * A page load is a new address; tabs of the same page are not counted.
 */
class AccountWindow {
  clicks = 0;
  readonly loads: string[] = [];
  constructor(readonly page: Page) {
    let last = new URL(page.url()).pathname;
    page.on('framenavigated', (frame) => {
      if (frame !== page.mainFrame()) return;
      const path = new URL(frame.url()).pathname;
      if (path !== last) this.loads.push((last = path));
    });
  }
  static async open(role: Role, locale: Locale, path: string) {
    const page = await (await context(browser, locale, role)).newPage();
    page.setDefaultTimeout(15_000);
    page.on('console', (message) => message.type() === 'error' && consoleErrors.push(`${role} ${locale} ${new URL(page.url()).pathname}: ${message.text()}`));
    page.on('pageerror', (error) => consoleErrors.push(`${role} ${locale}: ${error.message}`));
    await page.goto(`${BASE}${path}`);
    await settle(page);
    return new AccountWindow(page);
  }
  async click(target: Locator) {
    await target.click();
    this.clicks += 1;
  }
  async fill(target: Locator, text: string) {
    await this.click(target);
    await target.fill(text);
  }
  async choose(target: Locator, value: string) {
    await target.selectOption(value);
    this.clicks += 2;
  }
  async attach(target: Locator, file: { name: string; mimeType: string; buffer: Buffer }) {
    await target.setInputFiles(file);
    this.clicks += 2;
  }
  /** A click that opens another page. */
  async follow(target: Locator, url: RegExp) {
    await this.click(target);
    await this.page.waitForURL(url);
    await settle(this.page);
  }
  count = (): Count => ({ clicks: this.clicks, pageLoads: this.loads.length });
  async close(locale: Locale) {
    assert.deepEqual(await leaks(this.page, locale), []);
    await this.page.context().close();
  }
}
async function shot(page: Page, name: string) {
  if (process.env.DEMO_REHEARSAL_SHOTS) await page.screenshot({ path: `${process.env.DEMO_REHEARSAL_SHOTS}/${name}.png`, fullPage: true });
}
const statusFor = async (role: Role, path: string) => (await fetch(`${API}${path}`, { headers: { cookie: (await sessionCookies(role)).map((c) => `${c.name}=${c.value}`).join('; ') } })).status;

before(async () => {
  browser = await launch();
  terms = await sql('SELECT id, starts_on::text, ends_on::text FROM terms WHERE ends_on >= CURRENT_DATE');
  await sql('UPDATE terms SET ends_on = CURRENT_DATE - 12, starts_on = LEAST(starts_on, CURRENT_DATE - 120) WHERE ends_on >= CURRENT_DATE');
});
after(async () => {
  for (const term of terms) await sql('UPDATE terms SET starts_on = $2, ends_on = $3 WHERE id = $1', [term.id, term.starts_on, term.ends_on]);
  for (const { courseId, id } of enrollments) await apiWrite('admin', 'PUT', `/courses/${courseId}/enrollments/${id}`, { status: 'inactive' }).catch(() => undefined);
  // Back to the default platform, which the API only accepts while a Google account is connected.
  await sql('DELETE FROM live_class_settings');
  const teams = await apiGet<{ status: string }>('admin', '/integrations/microsoft-teams').catch(() => null);
  if (teams && teams.status !== 'disconnected' && teams.status !== 'not_configured') await apiWrite('admin', 'DELETE', '/integrations/microsoft-teams').catch(() => undefined);
  await browser?.close();
});

describe('Short demo: a new program, its content and a Teams class (AP-DEMO-08)', () => {
  it('before the demo: Teams is connected and is the live class platform, and no term covers today', async () => {
    const m = MESSAGES.en.integrations;
    const { page } = await AccountWindow.open('admin', 'en', '/admin/integrations');
    await page.getByRole('button', { name: m.teams.connect }).click();
    await page.getByRole('link', { name: 'Accept' }).click();
    await page.locator('[data-teams-status="connected"]').getByText(m.teams.status.connected).waitFor();
    await page.locator('[data-platform-option="microsoft_teams"] input').check();
    await page.getByRole('button', { name: m.platform.save }).click();
    await page.locator('[data-live-platform-current="microsoft_teams"]').waitFor();
    await page.context().close();
    const today = new Date().toISOString().slice(0, 10);
    const { items } = await apiGet<{ items: Array<{ startsOn: string; endsOn: string }> }>('admin', '/terms?limit=100');
    assert.ok(items.length && items.every((term) => term.endsOn < today), 'every term has ended');
  });

  for (const locale of ['en', 'es'] as const) {
    describe(locale.toUpperCase(), () => {
      const m = MESSAGES[locale];
      const text = TEXT[locale];
      const code = `${locale.toUpperCase()}-${TAG}`;
      // The instructor may add content but not review it; the design team may review, but not what they submitted.
      const author: Role = locale === 'en' ? 'instructor' : 'reviewer';
      const members: Array<[Role, string]> = [['instructor', 'instructor'], ...(author === 'reviewer' ? [['reviewer', 'design_team'] as [Role, string]] : []), ['student', 'student']];
      const windows = {} as Record<Role, AccountWindow>;
      const ids = { course: '', section: '', document: '', lesson: '', draft: '' };
      const coursePage = () => new RegExp(`/courses/${ids.course}$`);
      const activityPage = /\/courses\/[0-9a-f-]{36}\/activities\/[0-9a-f-]{36}$/;
      const main = (role: Role) => windows[role].page.locator('main');
      const backToCourse = (role: Role) => windows[role].follow(main(role).locator('nav').getByRole('link', { name: text.subject, exact: true }), coursePage());
      const review = (role: Role) => windows[role].page.locator('section[aria-labelledby="review-heading"]');
      const pack = (role: Role) => windows[role].page.getByTestId('study-pack-panel');

      it('the administrator creates the certification program, its subject and a published offering, and enrolls the people', async () => {
        const n = m.newCourse;
        const admin = (windows.admin = await AccountWindow.open('admin', locale, '/admin'));
        const { page } = admin;
        await admin.follow(page.locator('main').getByRole('link', { name: n.action }).first(), /\/courses\/new$/);
        const form = page.locator('[data-new-course]');
        await admin.click(form.locator('input[name="program-source"][value="new"]'));
        await admin.fill(form.locator('#new-course-programCode'), `P-${code}`);
        await admin.fill(form.locator('#new-course-programName'), text.program);
        assert.equal(await form.locator('#new-course-program-type').inputValue(), 'academic', 'a certification must be chosen');
        await admin.choose(form.locator('#new-course-program-type'), 'certification');
        await admin.fill(form.locator('#new-course-subjectCode'), `S-${code}`);
        await admin.fill(form.locator('#new-course-subjectTitle'), text.subject);
        await admin.fill(form.locator('#new-course-subjectSections'), text.sections.join('\n'));
        assert.ok(await form.locator('#new-course-term').inputValue(), 'an ended term is still suggested');
        assert.equal(await form.locator('#new-course-courseTitle').inputValue(), text.subject);
        await admin.click(form.locator('input[name="offering-status"][value="published"]'));
        await shot(page, `${locale}-1-new-course`);
        assert.deepEqual(await leaks(page, locale), []);
        await admin.follow(form.getByRole('button', { name: n.createOpen }), /\/courses\/(?!new)[0-9a-f-]{36}$/);
        ids.course = new URL(page.url()).pathname.split('/')[2]!;
        assert.equal(await page.locator('main h1').innerText(), text.subject);
        await page.locator('main [data-program-type="certification"]').first().waitFor();
        await page.locator('main').getByText(m.status.published).first().waitFor();
        const sections = (await apiGet<{ items: Array<{ id: string; title: string }> }>('admin', `/courses/${ids.course}/sections`)).items;
        assert.deepEqual(sections.map((section) => section.title), text.sections);
        ids.section = sections[0]!.id;

        await admin.follow(page.locator('main').getByRole('link', { name: m.setup.hierarchy.enrollments, exact: true }), new RegExp(`/admin/courses/${ids.course}$`));
        for (const [role, courseRole] of members) {
          await admin.fill(page.locator('#course-enroll-email'), EMAIL[role]);
          if ((await page.locator('#course-enroll-role').inputValue()) !== courseRole) await admin.choose(page.locator('#course-enroll-role'), courseRole);
          await admin.click(page.getByRole('button', { name: m.courseAdmin.enroll, exact: true }));
          await page.getByText(m.courseAdmin.enrolled(EMAIL[role])).waitFor();
        }
        await shot(page, `${locale}-2-enrollments`);
        const people = (await apiGet<{ items: Array<{ id: string }> }>('admin', `/courses/${ids.course}/enrollments?limit=100`)).items;
        assert.equal(people.length, members.length);
        enrollments.push(...people.map(({ id }) => ({ courseId: ids.course, id })));
      });

      it('the course team uploads the main study document, its study pack is built, and both go to review with a lesson', async () => {
        const lib = m.documents.library;
        const team = (windows[author] = await AccountWindow.open(author, locale, '/dashboard'));
        const { page } = team;
        await team.follow(page.locator(`main a[href="/courses/${ids.course}"]`).first(), coursePage());
        await team.click(page.locator('[data-upload-toggle]'));
        const upload = page.locator('form:has(#document-file)');
        assert.equal(await upload.locator('#document-section').inputValue(), ids.section, 'the first section is chosen');
        assert.equal(await upload.getByLabel(lib.mainStudyDocument).isChecked(), true, 'the main study document');
        await team.fill(upload.locator('#document-title'), text.document);
        await team.attach(upload.locator('#document-file'), { name: `${text.document}.pdf`, mimeType: 'application/pdf', buffer: makeStructuredPdf(text.pages) });
        await team.click(upload.getByRole('button', { name: lib.upload }));
        await page.getByText(lib.uploadedDraft(text.document)).waitFor({ timeout: 30_000 });
        await shot(page, `${locale}-3-uploaded`);

        // The study pack is already built: it and the document have their own reviews, on the same page.
        await team.follow(page.getByRole('link', { name: lib.openDocument }), activityPage);
        ids.document = new URL(page.url()).pathname.split('/').at(-1)!;
        await pack(author).getByText(m.studyPacks.status.draft).first().waitFor();
        await team.click(pack(author).getByRole('button', { name: m.studyPacks.submit, exact: true }));
        await pack(author).getByText(m.studyPacks.submitted).waitFor();
        await team.click(review(author).getByRole('button', { name: m.content.review.submit, exact: true }));
        await review(author).getByText(m.content.review.submitted).waitFor();
        // Who submitted cannot approve; the page names who can.
        await review(author).getByText(m.content.review.whoCanApprove).waitFor();
        if (author === 'reviewer') {
          await review(author).getByText(m.content.review.ownSubmission).waitFor();
          assert.equal(await review(author).getByRole('button', { name: m.content.review.approve, exact: true }).isDisabled(), true);
        } else assert.equal(await review(author).getByRole('button', { name: m.content.review.approve, exact: true }).count(), 0);
        assert.equal(await pack(author).getByRole('button', { name: m.studyPacks.approve, exact: true }).count(), 0, 'nor the study pack');
        for (const path of ['review', 'study-pack/review']) {
          await assert.rejects(apiWrite(author, 'POST', `/courses/${ids.course}/activities/${ids.document}/${path}`, { decision: 'approve' }), /: 4(03|09) /, `the API refuses it too: ${path}`);
        }
        await shot(page, `${locale}-4-document-in-review`);
        assert.deepEqual(await leaks(page, locale), []);

        await backToCourse(author);
        const section = page.locator(`#section-${ids.section}`);
        await team.click(section.getByRole('button', { name: m.content.section.addContent }));
        const lesson = section.locator('form').filter({ has: page.getByRole('button', { name: m.content.section.saveDraft }) });
        await team.fill(lesson.locator('input[id$="-title"]'), text.lesson);
        await team.fill(lesson.locator('textarea').first(), text.body);
        await team.click(lesson.getByRole('button', { name: m.content.section.saveDraft }));
        await team.follow(section.getByRole('link', { name: text.lesson }), activityPage);
        ids.lesson = new URL(page.url()).pathname.split('/').at(-1)!;
        await team.click(review(author).getByRole('button', { name: m.content.review.submit, exact: true }));
        await review(author).getByText(m.content.review.submitted).waitFor();
        // One more lesson stays a draft, to check that students never see it.
        ids.draft = (await apiWrite<{ id: string }>(author, 'POST', `/courses/${ids.course}/sections/${ids.section}/activities`, { type: 'page', title: text.draft, body: text.draft })).id;
      });

      it('before approval the student sees none of it', async () => {
        const { page } = await AccountWindow.open('student', locale, `/courses/${ids.course}?tab=chapters`);
        await page.locator(`#section-${ids.section}`).getByText(m.courseHome.empty).waitFor();
        for (const title of [text.document, text.lesson, text.draft]) assert.equal(await page.getByText(title, { exact: true }).count(), 0, title);
        for (const id of [ids.document, ids.lesson, ids.draft]) assert.equal(await statusFor('student', `/courses/${ids.course}/activities/${id}`), 404);
        await page.context().close();
      });

      it('the administrator approves the document, its study pack and the lesson', async () => {
        const admin = windows.admin;
        const { page } = admin;
        // From the enrollments page, where the administrator's window was left.
        await admin.follow(page.locator(`main a[href="/courses/${ids.course}"]`).first(), coursePage());
        const queue = page.locator('section[aria-labelledby="review-queue-heading"]');
        await queue.getByRole('link', { name: text.lesson, exact: true }).waitFor();
        await queue.locator(`[data-study-pack-in-review="${ids.document}"]`).waitFor();
        await shot(page, `${locale}-5-review-queue`);
        await admin.follow(queue.getByRole('link', { name: text.document, exact: true }), activityPage);
        await admin.click(pack('admin').getByRole('button', { name: m.studyPacks.approve, exact: true }));
        await pack('admin').getByText(m.studyPacks.liveLine(1)).waitFor();
        await admin.click(review('admin').getByRole('button', { name: m.content.review.approve, exact: true }));
        await review('admin').getByText(m.content.review.approved).waitFor();
        await backToCourse('admin');
        await admin.follow(queue.getByRole('link', { name: text.lesson, exact: true }), activityPage);
        await admin.click(review('admin').getByRole('button', { name: m.content.review.approve, exact: true }));
        await review('admin').getByText(m.content.review.approved).waitFor();
        await shot(page, `${locale}-6-approved`);
      });

      it('the instructor publishes a live online class and its Teams meeting is created', async () => {
        const c = m.communications.calendar;
        windows.instructor ??= await AccountWindow.open('instructor', locale, '/dashboard');
        const instructor = windows.instructor;
        const { page } = instructor;
        if (new URL(page.url()).pathname === '/dashboard') await instructor.follow(page.locator(`main a[href="/courses/${ids.course}"]`).first(), coursePage());
        await instructor.follow(page.locator('aside').getByRole('link', { name: m.nav.liveClasses }), /\/calendar$/);
        const form = page.locator('form[data-event-form="create"]');
        await form.getByLabel(c.session.form.autoTeams).waitFor();
        assert.equal(await form.getByLabel(c.session.form.autoTeams).isChecked(), true);
        assert.equal(await form.getByLabel(c.session.form.kind).inputValue(), 'live_online');
        assert.equal(await form.getByLabel(c.manage.timeZone).inputValue(), 'America/Lima');
        const start = lima(10);
        await instructor.fill(form.getByLabel(c.manage.title), text.session);
        await instructor.fill(form.getByLabel(c.manage.startDate), start.date);
        await instructor.fill(form.getByLabel(c.manage.startTime), start.time);
        await instructor.choose(form.getByLabel(c.manage.visibility), 'published');
        await instructor.click(form.getByRole('button', { name: c.manage.create }));
        await form.getByText(`${c.manage.created} ${c.session.form.teamsCreated}`).waitFor();
        const join = page.locator(`[data-agenda] [data-event="${text.session}"]`).getByRole('link', { name: c.session.joinTeams });
        const meeting = ((await fake('meetings')) as { meetings: Meeting[] }).meetings.find((entry) => entry.joinWebUrl && entry.subject.includes(text.session));
        assert.ok(meeting, 'the meeting exists at (fake) Microsoft');
        assert.equal(await join.getAttribute('href'), meeting.joinWebUrl);
        await shot(page, `${locale}-7-class`);
        // A class that is not published, to check that students never see it.
        const later = Date.now() + 86_400_000;
        await apiWrite('instructor', 'POST', `/courses/${ids.course}/calendar/events`, { title: text.hidden, allDay: false, startsAt: new Date(later).toISOString(), endsAt: new Date(later + 3_600_000).toISOString(), timeZone: 'America/Lima', status: 'hidden' });
      });

      it('the student studies the approved content and joins the class; nothing unapproved shows', async () => {
        const h = m.courseHome;
        const student = (windows.student = await AccountWindow.open('student', locale, '/dashboard'));
        const { page } = student;
        await student.follow(page.locator(`main a[href="/courses/${ids.course}"]`).first(), coursePage());
        const tabs = page.getByTestId('course-home-tabs').getByRole('link');
        assert.deepEqual(await tabs.allInnerTexts(), Object.values(h.tabs));
        await shot(page, `${locale}-8-student-home`);
        await student.click(tabs.filter({ hasText: h.tabs.chapters }));
        const section = page.locator(`#section-${ids.section}`);
        await section.getByRole('link', { name: text.lesson }).waitFor();
        await section.locator(`[data-study-pack="${ids.document}"]`).getByText(m.studyPacks.label).first().waitFor();
        for (const title of [text.draft, text.hidden]) assert.equal(await page.getByText(title).count(), 0, title);
        await shot(page, `${locale}-9-student-chapters`);
        assert.deepEqual(await leaks(page, locale), []);

        await student.follow(section.getByRole('link', { name: text.lesson }), activityPage);
        await page.getByText(text.body).waitFor();
        await student.follow(page.locator('main').getByRole('link', { name: h.backToCourse }).first(), new RegExp(`/courses/${ids.course}(\\?|$)`));
        await student.click(tabs.filter({ hasText: h.tabs.chapters }));
        await student.follow(section.getByRole('link', { name: new RegExp(`^${m.studyPacks.home.start}`) }), /\/study/);
        await page.getByTestId('reader-section').waitFor();
        await shot(page, `${locale}-10-student-reader`);
        await student.follow(page.locator('aside').getByRole('link', { name: m.nav.liveClasses }), /\/calendar$/);
        const entry = page.locator(`[data-agenda] [data-event="${text.session}"]`);
        await entry.locator('[data-join-state="open"]').getByRole('link', { name: m.communications.calendar.session.joinTeams }).waitFor();
        assert.equal(await page.getByText(text.hidden).count(), 0, 'the unpublished class');
        await shot(page, `${locale}-11-student-join`);
        assert.equal(await statusFor('student', `/courses/${ids.course}/activities/${ids.draft}`), 404);
        assert.equal(await statusFor('student', `/courses/${ids.course}/activities/${ids.lesson}`), 200);
      });

      it('clicks and page loads for each account are the runbook\'s', async (t) => {
        const counts = Object.fromEntries(Object.entries(windows).map(([role, window]) => [role, window.count()]));
        for (const [role, { clicks, pageLoads }] of Object.entries(counts)) t.diagnostic(`${locale} ${role}: ${clicks} clicks, ${pageLoads} page loads`);
        assert.deepEqual(counts, COUNTS[locale]);
      });

      it('if Teams fails: a pasted link in the class just saved, or the platform "Other" for the next ones', async () => {
        const c = m.communications.calendar;
        const f = c.session.form;
        const { page } = windows.instructor;
        const form = page.locator('form[data-event-form="create"]');
        const schedule = async (title: string) => {
          const start = lima(80);
          await form.getByLabel(c.manage.title).fill(title);
          await form.getByLabel(c.manage.startDate).fill(start.date);
          await form.getByLabel(c.manage.startTime).fill(start.time);
          await form.getByLabel(c.manage.visibility).selectOption('published');
          await form.getByRole('button', { name: c.manage.create }).click();
        };
        // 1. Microsoft does not answer: the class is saved without a link, and says so.
        const failed = `${text.session} 2`;
        await fake('fail', { endpoint: 'meetings.create', status: 503 });
        const expected = consoleErrors.length;
        await schedule(failed);
        const problem = form.getByText(f.teamsFailed('').split(':')[0]!);
        await problem.waitFor();
        await shot(page, `${locale}-12-teams-failed`);
        assert.ok(consoleErrors.splice(expected).every((error) => error.includes('Failed to load resource')), 'only the refused request');
        const entry = page.locator(`[data-agenda] [data-event="${failed}"]`);
        assert.equal(await entry.getByRole('link', { name: c.session.joinTeams }).count(), 0);
        await entry.getByRole('button', { name: c.manage.edit }).click();
        const edit = page.locator('form[data-event-form="edit"]');
        await edit.getByLabel(f.autoTeams).uncheck();
        await edit.getByLabel(f.joinUrl).fill(HAND_MADE);
        await edit.getByRole('button', { name: c.manage.save }).click();
        assert.equal(await entry.getByRole('link', { name: c.session.joinTeams }).getAttribute('href'), HAND_MADE);

        // 2. The administrator changes the platform; the class form then asks for a link and creates nothing.
        const p = m.integrations.platform;
        const { page: admin } = windows.admin;
        await admin.goto(`${BASE}/admin/integrations`);
        await admin.locator('[data-platform-option="other"]').getByText(p.options.other).click();
        await admin.getByRole('button', { name: p.save }).click();
        await admin.locator('[data-live-platform-current="other"]').waitFor();
        await page.reload();
        await settle(page);
        await form.getByLabel(f.joinUrlOther).waitFor();
        assert.equal(await form.getByLabel(f.autoTeams).count(), 0);
        await form.getByLabel(f.joinUrlOther).fill(HAND_MADE);
        const meetings = ((await fake('meetings')) as { meetings: Meeting[] }).meetings.length;
        await schedule(`${text.session} 3`);
        await form.getByText(c.manage.created).waitFor();
        assert.equal(await page.locator(`[data-agenda] [data-event="${text.session} 3"]`).getByRole('link', { name: c.session.joinTeams }).getAttribute('href'), HAND_MADE);
        assert.equal(((await fake('meetings')) as { meetings: Meeting[] }).meetings.length, meetings, 'no meeting is created');
        // Back to Teams, which is still connected.
        await admin.locator('[data-platform-option="microsoft_teams"] input').check();
        await admin.getByRole('button', { name: p.save }).click();
        await admin.locator('[data-live-platform-current="microsoft_teams"]').waitFor();
        for (const window of Object.values(windows)) await window.close(locale);
        assert.deepEqual(consoleErrors, []);
      });
    });
  }
});
