/**
 * AP-MAIL-02 "Send from" on the Integrations email card, in the browser through e2e/run.sh against the production build,
 * a FAKE Google and a FAKE Microsoft (nothing is ever sent). With only Google connected, Google is the one choice; once
 * the Microsoft account is connected (the consent page asks for Mail.Send too), both are offered and Google stays the
 * sender until the administrator saves Microsoft (EN), then Google again (ES). Disconnecting Microsoft leaves Google as
 * the only choice. Both accounts are disconnected at the end and email stays off throughout.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { Browser, Page } from 'playwright';
import { apiGet, apiWrite, BASE, context, launch, leaks, MESSAGES, settle, type Locale, type Role } from './support.ts';

const FAKE_GOOGLE = process.env.E2E_FAKE_GOOGLE ?? 'http://127.0.0.1:4555';
const FAKE_MS = process.env.E2E_FAKE_MICROSOFT ?? 'http://127.0.0.1:4556';
const GOOGLE_ACCOUNT = 'it.training@academiapath.example';
const MS_ACCOUNT = 'teams.organizer@academiapath.example';
type Sender = { sender: 'google' | 'microsoft' | null; choices: Array<{ sender: string; accountEmail: string }> };
let browser: Browser;

async function open(role: Role, locale: Locale, path: string): Promise<Page> {
  const page = await (await context(browser, locale, role)).newPage();
  await page.goto(`${BASE}${path}`);
  await settle(page);
  return page;
}
const radio = (page: Page, sender: 'google' | 'microsoft') => page.locator(`[data-email-send-from] input[value="${sender}"]`);
async function disconnectAll() {
  await apiWrite('admin', 'PUT', '/integrations/email', { enabled: false }).catch(() => undefined);
  for (const path of ['/integrations/microsoft-teams', '/integrations/google-meet']) {
    const found = await apiGet<{ status: string }>('admin', path).catch(() => null);
    if (found && found.status !== 'disconnected' && found.status !== 'not_configured') await apiWrite('admin', 'DELETE', path).catch(() => undefined);
  }
}

before(async () => {
  browser = await launch();
  await disconnectAll();
});
after(async () => {
  await disconnectAll();
  await browser?.close();
});

describe('Email "Send from" (AP-MAIL-02)', () => {
  it('EN: Google alone is the one choice; with Microsoft connected both are offered, Google stays until Microsoft is saved', async () => {
    const e = MESSAGES.en.integrations.email;
    const page = await open('admin', 'en', '/admin/integrations');
    await page.locator('[data-email-status="not_granted"]').waitFor();
    assert.equal(await page.locator('[data-email-send-from]').count(), 0, 'no account can send: nothing to choose');
    await page.getByRole('button', { name: MESSAGES.en.integrations.meet.connect }).click();
    await page.waitForURL((url) => url.href.startsWith(FAKE_GOOGLE));
    await page.getByRole('link', { name: 'Allow' }).click();
    await page.waitForURL(`${BASE}/admin/integrations?googleMeet=connected`);
    await settle(page);
    await page.locator('[data-email-status="off"]').waitFor();
    const fieldset = page.getByRole('group', { name: e.sendFrom });
    await fieldset.waitFor();
    assert.equal(await fieldset.getByRole('radio').count(), 1);
    assert.equal(await page.getByRole('radio', { name: `${e.providers.google} (${GOOGLE_ACCOUNT})` }).isChecked(), true);
    assert.equal(await page.getByRole('button', { name: e.saveSender }).count(), 0, 'one account: nothing to save');
    // Connect Microsoft: its consent page asks for Mail.Send next to the Teams permissions.
    await page.getByRole('button', { name: MESSAGES.en.integrations.teams.connect }).click();
    await page.waitForURL((url) => url.href.startsWith(FAKE_MS));
    assert.ok(new URL(page.url()).searchParams.get('scope')!.split(' ').includes('Mail.Send'));
    await page.getByRole('link', { name: 'Accept' }).click();
    await page.waitForURL(`${BASE}/admin/integrations?microsoftTeams=connected`);
    await settle(page);
    await page.locator('[data-email-status="off"]').waitFor();
    await radio(page, 'microsoft').waitFor();
    assert.equal(await fieldset.getByRole('radio').count(), 2);
    assert.equal(await radio(page, 'google').isChecked(), true, 'both can send: Google until an administrator changes it');
    assert.equal(await page.locator('[data-email-sender]').innerText(), GOOGLE_ACCOUNT);
    const save = page.getByRole('button', { name: e.saveSender });
    assert.equal(await save.isDisabled(), true, 'nothing changed yet');
    await page.getByRole('radio', { name: `${e.providers.microsoft} (${MS_ACCOUNT})` }).check();
    await save.click();
    await page.getByText(e.senderSaved('microsoft')).waitFor();
    await page.locator('[data-email-sender]').getByText(MS_ACCOUNT).waitFor();
    assert.equal(await radio(page, 'microsoft').isChecked(), true);
    assert.equal((await apiGet<Sender>('admin', '/integrations/email/sender')).sender, 'microsoft');
    assert.equal((await apiGet<{ status: string }>('admin', '/integrations/email')).status, 'off', 'choosing does not turn email on');
    assert.deepEqual(await leaks(page, 'en'), []);
    await page.context().close();
  });

  it('ES: the administrator switches back to Google; with Microsoft disconnected only Google is offered', async () => {
    const e = MESSAGES.es.integrations.email;
    const page = await open('admin', 'es', '/admin/integrations');
    const fieldset = page.getByRole('group', { name: e.sendFrom });
    await fieldset.waitFor();
    assert.ok(await page.getByText(e.sendFromHint).isVisible());
    assert.equal(await page.getByRole('radio', { name: `${e.providers.microsoft} (${MS_ACCOUNT})` }).isChecked(), true);
    await page.getByRole('radio', { name: `${e.providers.google} (${GOOGLE_ACCOUNT})` }).check();
    await page.getByRole('button', { name: e.saveSender }).click();
    await page.getByText(e.senderSaved('google')).waitFor();
    await page.locator('[data-email-sender]').getByText(GOOGLE_ACCOUNT).waitFor();
    assert.equal((await apiGet<Sender>('admin', '/integrations/email/sender')).sender, 'google');
    assert.deepEqual(await leaks(page, 'es'), []);
    await apiWrite('admin', 'DELETE', '/integrations/microsoft-teams');
    await page.reload();
    await settle(page);
    await page.locator('[data-email-status="off"]').waitFor();
    await radio(page, 'google').waitFor();
    assert.equal(await fieldset.getByRole('radio').count(), 1);
    assert.equal(await radio(page, 'google').isChecked(), true);
    await page.context().close();
  });
});
