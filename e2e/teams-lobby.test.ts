/**
 * AP-MEET-06 in the browser, through e2e/run.sh against the production build and a FAKE Microsoft (no real endpoint is
 * called). On the Microsoft Teams card an administrator sees who skips the lobby (everyone) and who can present (the
 * organizer), checks the connection ("Working", no meeting created), changes both settings (existing meetings keep theirs,
 * a new one gets them) and applies them to the upcoming classes (a past class is not touched, one that Microsoft refuses
 * is listed with the reason). When Microsoft refuses the token the check shows "Reconnect needed". EN and ES. The settings,
 * the platform and the connection are put back.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { Browser, Page } from 'playwright';
import { apiGet, apiWrite, BASE, context, isolatedCourse, launch, leaks, MESSAGES, settle, type Locale } from './support.ts';

const FAKE_MS = process.env.E2E_FAKE_MICROSOFT ?? 'http://127.0.0.1:4556';
const TAG = Date.now().toString(36).toUpperCase();
const CODE = `ZZ-LOBBY-${TAG}`;
const HOUR = 3_600_000;
type FakeMeeting = { subject: string; lobbyScope: string; allowedPresenters: string };
let browser: Browser;
let course: Awaited<ReturnType<typeof isolatedCourse>>;
let sessions = 0;

async function sql(query: string) {
  const pg = ((await import(process.env.PG_MODULE!)) as { default: typeof import('pg') }).default;
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    await client.query(query);
  } finally {
    await client.end();
  }
}
const fake = async <T>(path: string, body?: object) =>
  (await (await fetch(`${FAKE_MS}/__fake/${path}`, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {})).json()) as T;
/** Who skips the lobby and who can present in the (fake) Teams meeting with this title. */
const optionsOf = async (title: string) => {
  const { meetings } = await fake<{ meetings: FakeMeeting[] }>('meetings');
  const meeting = meetings.find((item) => item.subject === title)!;
  return [meeting.lobbyScope, meeting.allowedPresenters];
};
/** A live class with its Teams meeting on the institution's account, starting `hours` from now. */
async function teamsClass(title: string, hours: number) {
  sessions += 1;
  const start = new Date(Date.now() + hours * HOUR);
  const event = await apiWrite<{ id: string }>('instructor', 'POST', `/courses/${course.courseId}/calendar/events`, {
    title,
    allDay: false,
    startsAt: start.toISOString(),
    endsAt: new Date(start.getTime() + HOUR).toISOString(),
    status: 'published',
    session: { number: sessions, deliveryMode: 'live_online', joinUrl: null },
  });
  await apiWrite('instructor', 'POST', `/calendar/events/${event.id}/teams`);
}
async function integrations(locale: Locale): Promise<Page> {
  const page = await (await context(browser, locale, 'admin')).newPage();
  await page.goto(`${BASE}/admin/integrations`);
  await settle(page);
  return page;
}
const card = (page: Page) => page.locator('[data-integration="microsoft-teams"]');

async function restore() {
  const teams = await apiGet<{ status: string }>('admin', '/integrations/microsoft-teams').catch(() => null);
  if (teams && teams.status !== 'disconnected' && teams.status !== 'not_configured') await apiWrite('admin', 'DELETE', '/integrations/microsoft-teams').catch(() => undefined);
  await sql('DELETE FROM live_class_settings');
}

before(async () => {
  browser = await launch();
  await restore();
  // Upcoming Teams classes of earlier test files, if any, would be counted here.
  await sql('UPDATE calendar_event_teams_meetings SET cancelled_at = now() WHERE cancelled_at IS NULL');
  course = await isolatedCourse(CODE, `Teams lobby ${TAG}`, [['instructor', 'instructor']]);
});
after(async () => {
  await browser?.close();
  await restore();
  await course?.cleanup();
});

describe('Teams lobby, presenters and connection check (AP-MEET-06)', () => {
  it('EN: check connection, change both settings, apply them to the upcoming class only', async () => {
    const g = MESSAGES.en.integrations.teams;
    const o = g.options;
    const page = await integrations('en');
    assert.equal(await card(page).getByRole('button', { name: g.check }).count(), 0, 'nothing to check before connecting');
    await card(page).getByRole('button', { name: g.connect }).click();
    await page.getByRole('link', { name: 'Accept' }).click();
    await page.waitForURL(`${BASE}/admin/integrations?microsoftTeams=connected`);
    await settle(page);

    const created = async () => (await fake<{ meetings: unknown[] }>('meetings')).meetings.length;
    const meetings = await created();
    await card(page).getByRole('button', { name: g.check }).focus();
    await page.keyboard.press('Enter');
    await card(page).locator('[data-teams-check="working"]').getByText(g.checkResults.working).waitFor();
    assert.equal(await created(), meetings, 'no meeting is created');

    await apiWrite('admin', 'PUT', '/integrations/live-class-platform', { platform: 'microsoft_teams' });
    await teamsClass(`Past ${TAG}`, -3);
    await teamsClass(`Upcoming ${TAG}`, 24);
    const lobby = card(page).getByLabel(o.lobby);
    const presenters = card(page).getByLabel(o.presenters);
    const apply = card(page).getByRole('button', { name: o.apply });
    assert.deepEqual([await lobby.inputValue(), await presenters.inputValue()], ['everyone', 'organizer']);
    assert.deepEqual(await lobby.locator('option').allInnerTexts(), ['Everyone', 'People in the organization', 'Only the organizer']);
    assert.deepEqual(await presenters.locator('option').allInnerTexts(), ['Organizer only', 'Everyone']);
    assert.deepEqual(await optionsOf(`Upcoming ${TAG}`), ['everyone', 'organizer']);

    await lobby.selectOption('organization');
    await presenters.selectOption('everyone');
    assert.ok(await card(page).getByText(o.lobbyHints.organization).isVisible());
    assert.equal(await apply.isDisabled(), true, 'only saved settings can be applied');
    await card(page).getByRole('button', { name: o.save }).click();
    await card(page).getByText(o.saved).waitFor();
    await card(page).locator('[data-teams-options="organization everyone"]').waitFor();
    await teamsClass(`New ${TAG}`, 48);
    assert.deepEqual([await optionsOf(`Upcoming ${TAG}`), await optionsOf(`New ${TAG}`)], [['everyone', 'organizer'], ['organization', 'everyone']], 'saving changes new meetings only');

    await apply.click();
    await card(page).locator('[data-teams-applied="2"]').getByText(o.updated(2)).waitFor();
    assert.equal(await card(page).locator('[data-teams-apply-failed]').count(), 0);
    assert.deepEqual([await optionsOf(`Past ${TAG}`), await optionsOf(`Upcoming ${TAG}`)], [['everyone', 'organizer'], ['organization', 'everyone']]);
    assert.deepEqual(await leaks(page, 'en'), []);
    await page.context().close();
  });

  it('ES: the saved settings are shown; a class that Microsoft refuses is listed with the reason, the other one is updated', async () => {
    const o = MESSAGES.es.integrations.teams.options;
    const page = await integrations('es');
    const lobby = card(page).getByLabel(o.lobby);
    const presenters = card(page).getByLabel(o.presenters);
    assert.deepEqual([await lobby.inputValue(), await presenters.inputValue()], ['organization', 'everyone']);
    await lobby.selectOption({ label: 'Solo el organizador' });
    await presenters.selectOption({ label: 'Solo el organizador' });
    await card(page).getByRole('button', { name: o.save }).click();
    await card(page).getByText(o.saved).waitFor();
    await fake('fail', { endpoint: 'meetings.update', status: 503 });
    await card(page).getByRole('button', { name: o.apply }).click();
    await card(page).locator('[data-teams-applied="1"]').getByText(o.updated(1)).waitFor();
    const failed = card(page).locator('[data-teams-apply-failed="1"]');
    assert.ok(await failed.getByText(o.failed(1)).isVisible());
    const line = await failed.getByRole('listitem').innerText();
    assert.ok(line.includes(TAG) && line.includes(CODE) && line.endsWith(o.reasons.unavailable), line);
    assert.deepEqual(await leaks(page, 'es'), []);

    // Again, now that Microsoft answers: every upcoming class has the settings.
    await card(page).getByRole('button', { name: o.apply }).click();
    await card(page).locator('[data-teams-applied="2"]').waitFor();
    assert.equal(await failed.count(), 0);
    assert.deepEqual([await optionsOf(`Upcoming ${TAG}`), await optionsOf(`New ${TAG}`), await optionsOf(`Past ${TAG}`)], [['organizer', 'organizer'], ['organizer', 'organizer'], ['everyone', 'organizer']]);
    await page.context().close();
  });

  for (const locale of ['en', 'es'] as const) {
    it(`${locale.toUpperCase()}: when Microsoft refuses the token, the check shows "Reconnect needed"`, async () => {
      const g = MESSAGES[locale].integrations.teams;
      const page = await integrations(locale);
      if (locale === 'es') {
        // Connected again after the English run.
        await card(page).getByRole('button', { name: g.reconnect }).click();
        await page.getByRole('link', { name: 'Accept' }).click();
        await page.waitForURL(`${BASE}/admin/integrations?microsoftTeams=connected`);
        await settle(page);
        await card(page).getByRole('button', { name: g.check }).click();
        await card(page).getByText(g.checkResults.working).waitFor();
      }
      await fake('fail', { endpoint: 'me', status: 401 });
      await card(page).getByRole('button', { name: g.check }).click();
      await card(page).locator('[data-teams-status="reconnect_needed"]').getByText(g.status.reconnect_needed).waitFor();
      await card(page).getByText(g.reconnectNeeded).waitFor();
      assert.equal(await card(page).getByRole('button', { name: g.check }).count(), 0);
      assert.equal(await card(page).locator('[data-teams-result]').count(), 0, 'no "connected" message left over');
      assert.deepEqual(await leaks(page, locale), []);
      await page.context().close();
    });
  }
});
