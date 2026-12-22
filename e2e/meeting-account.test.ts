/**
 * AP-MEET-04 in the browser, through e2e/run.sh against the production build, a FAKE Google and a FAKE Microsoft (no
 * real endpoint is called). With Teams as the platform and the institution's account connected, an instructor opens "My
 * meeting account" from the profile menu, is refused with an account of another organization, connects their own (the
 * consent page never asks for Mail.Send) and creates classes on it; a second class at the same time shows the overlap
 * warning and is still saved. An administrator sees the account in the list; the instructor disconnects it after seeing
 * the classes affected, which become link-only; the administrator revokes it after it was connected again. EN and ES.
 * Accounts are disconnected and the platform set back to Google Meet at the end.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import type { Browser, Page } from 'playwright';
import { apiGet, apiWrite, BASE, context, EMAIL, isolatedCourse, launch, leaks, MESSAGES, settle, type Locale, type Role } from './support.ts';

const FAKE_MS = process.env.E2E_FAKE_MICROSOFT ?? 'http://127.0.0.1:4556';
const FAKE_GOOGLE = process.env.E2E_FAKE_GOOGLE ?? 'http://127.0.0.1:4555';
const TAG = Date.now().toString(36).toUpperCase();
const FIRST = `Own account class ${TAG}`;
const SECOND = `Parallel class ${TAG}`;
const TEACHER = { email: 'teacher.own@academiapath.example', oid: randomUUID() };
type Consent = { email: string; oid: string; tenantId: string };
let browser: Browser;
let course: Awaited<ReturnType<typeof isolatedCourse>>;
let shared: Consent;

/** Which account signs in on the fake consent page (returns the settings after the change). */
const consent = async (values: Partial<Consent>) =>
  (await (await fetch(`${FAKE_MS}/__fake/consent`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(values) })).json()) as Consent;
const meetings = async () => ((await (await fetch(`${FAKE_MS}/__fake/meetings`)).json()) as { meetings: Array<{ subject: string; owner: string }> }).meetings;

async function open(role: Role, locale: Locale, path: string): Promise<Page> {
  const page = await (await context(browser, locale, role)).newPage();
  await page.goto(`${BASE}${path}`);
  await settle(page);
  return page;
}
async function cleanUp() {
  for (const role of ['instructor', 'admin'] as const) for (const platform of ['google_meet', 'microsoft_teams']) await apiWrite(role, 'DELETE', `/me/meeting-account/${platform}`).catch(() => undefined);
  await apiWrite('admin', 'PUT', '/integrations/live-class-platform', { platform: 'google_meet' }).catch(() => undefined);
  for (const provider of ['microsoft-teams', 'google-meet']) await apiWrite('admin', 'DELETE', `/integrations/${provider}`).catch(() => undefined);
}
/** The institution's account of a provider, connected by the administrator through its (fake) page. */
async function connectShared(provider: 'google-meet' | 'microsoft-teams') {
  const { authorizationUrl } = await apiWrite<{ authorizationUrl: string }>('admin', 'POST', `/integrations/${provider}/connect`);
  const page = await (await context(browser, 'en', 'admin')).newPage();
  await page.goto(authorizationUrl);
  await page.locator('#allow').click();
  await page.waitForURL(/\/admin\/integrations\?(googleMeet|microsoftTeams)=connected$/);
  await page.context().close();
}
/** Accepts on the fake Microsoft page and waits to be back on "My meeting account". */
async function accept(page: Page, result: string) {
  await page.waitForURL((url) => url.href.startsWith(FAKE_MS));
  const scopes = new URL(page.url()).searchParams.get('scope')!.split(' ');
  assert.ok(scopes.includes('OnlineMeetings.ReadWrite') && !scopes.includes('Mail.Send'), 'meeting permissions only');
  await page.getByRole('link', { name: 'Accept' }).click();
  await page.waitForURL(`${BASE}/meeting-account?microsoftTeams=${result}`);
  await settle(page);
}
/** Fills the class form for tomorrow 10:00–11:00, up to (not including) saving it. */
async function fillClass(page: Page, locale: Locale, title: string, number: number) {
  const m = MESSAGES[locale].communications.calendar;
  const form = page.locator('form[data-event-form="create"]');
  const date = new Date(Date.now() + 24 * 60 * 60_000).toISOString().slice(0, 10);
  await form.getByLabel(m.manage.title).fill(title);
  await form.getByLabel(m.manage.startDate).fill(date);
  await form.getByLabel(m.manage.startTime).fill('10:00');
  await form.getByLabel(m.manage.endDate).fill(date);
  await form.getByLabel(m.manage.endTime).fill('11:00');
  await form.getByLabel(m.manage.visibility).selectOption('published');
  await form.getByLabel(m.session.form.toggle).check();
  await form.getByLabel(m.session.form.number).fill(String(number));
  await form.getByLabel(m.session.form.autoTeams).waitFor();
  return form;
}

before(async () => {
  browser = await launch();
  course = await isolatedCourse(`ZZ-OWN-${TAG}`, `Own accounts ${TAG}`, [
    ['instructor', 'instructor'],
    ['student', 'student'],
  ]);
  shared = await consent({});
  await cleanUp();
  // The institution's accounts, then Teams as the platform (a platform can only be chosen while its account is connected).
  await connectShared('google-meet');
  await connectShared('microsoft-teams');
  await apiWrite('admin', 'PUT', '/integrations/live-class-platform', { platform: 'microsoft_teams' });
});
after(async () => {
  if (shared) await consent(shared);
  await cleanUp();
  await browser?.close();
  await course?.cleanup();
});

describe('My meeting account (AP-MEET-04)', () => {
  it('EN: from the profile menu: not connected, another organization refused, then connected', async () => {
    const a = MESSAGES.en.meetingAccount;
    const page = await open('instructor', 'en', '/dashboard');
    await page.locator('[data-profile-button]').click();
    await page.locator('[data-profile-menu]').getByRole('link', { name: a.title }).click();
    await page.waitForURL(`${BASE}/meeting-account`);
    await settle(page);
    const card = page.locator('[data-meeting-account="microsoft_teams"]');
    await card.locator('[data-meeting-account-status="none"]').waitFor();
    assert.ok(await card.getByText(a.none).isVisible());
    assert.ok(await card.getByText(a.permissions).isVisible());
    assert.equal(await card.getByRole('button', { name: a.disconnect }).count(), 0);
    assert.deepEqual(await leaks(page, 'en'), []);

    await consent({ ...TEACHER, tenantId: randomUUID() });
    await card.getByRole('button', { name: a.connect.microsoft_teams }).focus();
    await page.keyboard.press('Enter');
    await accept(page, 'wrong_tenant');
    await page.locator('[data-meeting-account-result="wrong_tenant"]').getByText(a.results.wrong_tenant('microsoft_teams')).waitFor();
    await card.locator('[data-meeting-account-status="none"]').waitFor();

    await consent({ ...TEACHER, tenantId: shared.tenantId });
    await card.getByRole('button', { name: a.connect.microsoft_teams }).click();
    await accept(page, 'connected');
    await page.getByText(a.results.connected('microsoft_teams')).waitFor();
    await card.locator('[data-meeting-account-status="connected"]').waitFor();
    assert.equal((await card.locator('[data-meeting-account-email]').innerText()).trim(), TEACHER.email);
    assert.deepEqual(await leaks(page, 'en'), []);
    await page.context().close();
  });

  it('EN/ES: classes are hosted on the own account; a second one at the same time is warned about and still saved', async () => {
    const m = MESSAGES.en.communications.calendar;
    const f = MESSAGES.en.meetingAccount.form;
    const page = await open('instructor', 'en', `/courses/${course.courseId}/calendar`);
    const form = await fillClass(page, 'en', FIRST, 1);
    await form.locator('[data-meeting-host="own"]').getByText(f.hostedOn.own).waitFor();
    assert.equal(await form.getByText(f.overlap).count(), 0);
    await form.getByRole('button', { name: m.manage.create }).click();
    await form.getByText(`${m.manage.created} ${m.session.form.teamsCreated}`).waitFor();
    assert.equal((await meetings()).find((meeting) => meeting.subject === FIRST)?.owner, TEACHER.oid, 'created on the instructor\'s account');
    await page.context().close();

    const es = MESSAGES.es.communications.calendar;
    const spanish = await open('instructor', 'es', `/courses/${course.courseId}/calendar`);
    const second = await fillClass(spanish, 'es', SECOND, 2);
    const notice = second.locator('[data-meeting-overlap="true"]');
    await notice.getByText(MESSAGES.es.meetingAccount.form.overlap).waitFor();
    assert.ok(await notice.getByText(MESSAGES.es.meetingAccount.form.hostedOn.own).isVisible());
    assert.deepEqual(await leaks(spanish, 'es'), []);
    // The warning follows the times, and never blocks.
    await second.getByLabel(es.manage.startTime).fill('11:00');
    await second.getByLabel(es.manage.endTime).fill('12:00');
    await second.locator('[data-meeting-overlap="false"][data-meeting-host="own"]').waitFor();
    await second.getByLabel(es.manage.startTime).fill('10:30');
    await notice.waitFor();
    await second.getByRole('button', { name: es.manage.create }).click();
    await second.getByText(`${es.manage.created} ${es.session.form.teamsCreated}`).waitFor();
    await spanish.context().close();
  });

  it('EN/ES: administrators see who connected which account; students have no such page', async () => {
    for (const locale of ['en', 'es'] as const) {
      const a = MESSAGES[locale].meetingAccount;
      const admin = await open('admin', locale, '/admin/integrations');
      const row = admin.locator(`[data-personal-account="${TEACHER.email}"]`);
      await row.waitFor();
      assert.ok((await row.innerText()).includes(EMAIL.instructor) && (await row.innerText()).includes(a.admin.platforms.microsoft_teams));
      assert.ok(await admin.getByRole('heading', { level: 2, name: a.admin.heading }).isVisible());
      assert.deepEqual(await leaks(admin, locale), []);
      await admin.context().close();
      const student = await open('student', locale, '/meeting-account');
      await student.getByText(a.forbidden).waitFor();
      assert.equal(await student.locator('[data-meeting-account]').count(), 0);
      await student.locator('[data-profile-button]').click();
      assert.equal(await student.locator('[data-profile-menu]').getByRole('link', { name: a.title }).count(), 0);
      assert.deepEqual(await leaks(student, locale), []);
      await student.context().close();
    }
  });

  it('ES: disconnecting lists the classes affected; they keep their link and are shown as link-only', async () => {
    const a = MESSAGES.es.meetingAccount;
    const page = await open('instructor', 'es', '/meeting-account');
    const card = page.locator('[data-meeting-account="microsoft_teams"]');
    await card.getByRole('button', { name: a.disconnect }).click();
    const confirm = card.locator('[data-meeting-account-confirm]');
    await confirm.getByText(a.affected(2)).waitFor();
    for (const title of [FIRST, SECOND]) assert.ok(await confirm.getByText(title).isVisible(), title);
    assert.ok(await confirm.getByText(a.effect).isVisible());
    assert.deepEqual(await leaks(page, 'es'), []);
    await confirm.getByRole('button', { name: a.keep }).click();
    assert.equal(await confirm.count(), 0);
    await card.getByRole('button', { name: a.disconnect }).click();
    await confirm.getByRole('button', { name: a.disconnect }).click();
    await page.getByText(a.disconnected(2)).waitFor();
    await card.locator('[data-meeting-account-status="none"]').waitFor();

    await page.goto(`${BASE}/courses/${course.courseId}/calendar`);
    await settle(page);
    const entry = page.locator(`[data-agenda] [data-event="${FIRST}"]`);
    await entry.locator('button[aria-controls^="recordings-"]').click();
    await entry.locator('[data-link-only]').getByText(a.form.linkOnly).waitFor();
    assert.equal(await entry.locator('[data-teams-recordings]').count(), 0, 'no "check now" for a link-only class');
    assert.deepEqual(await leaks(page, 'es'), []);
    await page.context().close();
    const range = new URLSearchParams({ from: new Date().toISOString(), to: new Date(Date.now() + 5 * 24 * 60 * 60_000).toISOString() });
    const { events } = await apiGet<{ events: Array<{ title: string; session: { joinUrl: string | null; linkOnly: boolean } | null }> }>('student', `/courses/${course.courseId}/calendar?${range}`);
    assert.deepEqual(events.map((item) => [item.title, Boolean(item.session?.joinUrl), item.session?.linkOnly]).sort(), [[FIRST, true, false], [SECOND, true, false]], 'students keep the links');
  });

  it('EN: connected again, the administrator revokes it after confirming; the current platform decides what can be connected', async () => {
    const a = MESSAGES.en.meetingAccount;
    const page = await open('instructor', 'en', '/meeting-account');
    await page.getByRole('button', { name: a.connect.microsoft_teams }).click();
    await accept(page, 'connected');
    const name = (await apiGet<{ items: Array<{ person: { name: string } }> }>('admin', '/integrations/meeting-accounts')).items[0]!.person.name;
    // Google Meet as the platform: a Google account can be connected; the Teams one can only be disconnected.
    await apiWrite('admin', 'PUT', '/integrations/live-class-platform', { platform: 'google_meet' });
    await page.goto(`${BASE}/meeting-account`);
    await settle(page);
    const google = page.locator('[data-meeting-account="google_meet"]');
    await google.getByRole('button', { name: a.connect.google_meet }).waitFor();
    const teams = page.locator('[data-meeting-account="microsoft_teams"]');
    assert.ok(await teams.getByText(a.otherPlatform).isVisible());
    assert.equal(await teams.getByRole('button', { name: a.reconnect }).count(), 0);
    await google.getByRole('button', { name: a.connect.google_meet }).click();
    await page.waitForURL((url) => url.href.startsWith(FAKE_GOOGLE));
    assert.ok(!new URL(page.url()).searchParams.get('scope')!.includes('gmail'));
    await page.getByRole('link', { name: 'Deny' }).click();
    await page.waitForURL(`${BASE}/meeting-account?googleMeet=denied`);
    await page.getByText(a.results.denied('google_meet')).waitFor();
    await page.context().close();

    const admin = await open('admin', 'en', '/admin/integrations');
    await admin.getByRole('button', { name: a.admin.revokeFor(name) }).click();
    const confirm = admin.locator('[data-personal-account-confirm]');
    await confirm.getByText(a.admin.confirm(name, TEACHER.email)).waitFor();
    assert.ok(await confirm.getByText(a.affected(0)).isVisible(), 'classes of the earlier connection stay link-only');
    assert.deepEqual(await leaks(admin, 'en'), []);
    await confirm.getByRole('button', { name: a.admin.revoke }).click();
    await admin.getByText(a.admin.revoked(0)).waitFor();
    await admin.locator('[data-personal-accounts="0"]').waitFor();
    await admin.context().close();
  });
});
