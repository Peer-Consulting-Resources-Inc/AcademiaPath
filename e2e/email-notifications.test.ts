/**
 * AP-MAIL-01 email notifications in the browser, run through e2e/run.sh against the production build and a FAKE Google
 * (apps/api/test/helpers/fake-google-server.ts on 127.0.0.1; nothing is ever sent). While email is not set up, the email
 * column of the notification settings says so (EN and ES) and offers no email choices. The administrator connects the
 * organizer account (the consent page asks for gmail.send too), sees the Integrations email card go from "Not granted"
 * to "Off" to "On", and a test email to their reserved test address is refused. With email on, the student chooses
 * email notifications per type in Spanish (deadline reminders stay in-app only). Email is turned off, the student's
 * preferences restored and the account disconnected at the end; every address is in a reserved domain, so nothing is
 * queued.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { Browser, Page } from 'playwright';
import { apiGet, apiWrite, BASE, context, launch, leaks, MESSAGES, settle, type Locale, type Role } from './support.ts';

const FAKE = process.env.E2E_FAKE_GOOGLE ?? 'http://127.0.0.1:4555';
const ACCOUNT = 'it.training@academiapath.example';
const GMAIL_SEND = 'https://www.googleapis.com/auth/gmail.send';
type Preferences = { channels: string[]; emailAvailable: boolean; preferences: Array<{ type: string; channel: string; enabled: boolean }> };
const prefsText = (locale: Locale) => MESSAGES[locale].messaging.notifications.preferences;
const emailText = (locale: Locale) => MESSAGES[locale].integrations.email;
let browser: Browser;
let original: Preferences;

async function open(role: Role, locale: Locale, path: string): Promise<Page> {
  const page = await (await context(browser, locale, role)).newPage();
  await page.goto(`${BASE}${path}`);
  await settle(page);
  return page;
}

before(async () => {
  browser = await launch();
  original = await apiGet<Preferences>('student', '/me/notification-preferences');
});
after(async () => {
  await apiWrite('student', 'PUT', '/me/notification-preferences', { preferences: original.preferences }).catch(() => undefined);
  await apiWrite('admin', 'PUT', '/integrations/email', { enabled: false }).catch(() => undefined);
  const meet = await apiGet<{ status: string }>('admin', '/integrations/google-meet').catch(() => null);
  if (meet && meet.status !== 'disconnected' && meet.status !== 'not_configured') await apiWrite('admin', 'DELETE', '/integrations/google-meet').catch(() => undefined);
  await browser?.close();
});

describe('Email notifications (AP-MAIL-01)', () => {
  for (const locale of ['en', 'es'] as const) {
    it(`${locale.toUpperCase()}: while email is not set up, the email column says so and offers no email choices`, async () => {
      const p = prefsText(locale);
      const page = await open('student', locale, '/notifications/preferences');
      const note = page.locator('[data-email-not-set-up]');
      await note.waitFor();
      assert.equal((await note.innerText()).trim(), p.emailNotSetUp);
      assert.equal(await page.locator('[data-email-column="unavailable"]').innerText(), p.emailColumn);
      assert.equal(await page.getByRole('columnheader', { name: p.inAppColumn, exact: true }).count(), 1);
      assert.equal(await page.locator('[data-email-preference]').count(), 0, 'no email checkboxes');
      assert.ok(await page.getByText(p.emailNotSetUpNote).isVisible());
      assert.equal(await page.getByRole('checkbox', { name: p.types.live_class, exact: true }).isChecked(), true, 'the new types are listed, in-app on');
      assert.equal(await page.getByRole('checkbox', { name: p.types.course_added, exact: true }).isChecked(), true);
      assert.deepEqual(await leaks(page, locale), []);
      await page.context().close();
    });
  }

  it('EN: the Integrations email card goes from "Not granted" to "Off" to "On"; a test email to a reserved address is refused', async () => {
    const e = emailText('en');
    const page = await open('admin', 'en', '/admin/integrations');
    await page.getByRole('heading', { level: 2, name: e.heading }).waitFor();
    await page.locator('[data-email-status="not_granted"]').waitFor();
    assert.ok(await page.getByText(e.notGranted).isVisible());
    assert.equal(await page.getByRole('button', { name: e.turnOn }).count(), 0, 'nothing to switch without the permission');
    // Connect: the consent page asks for gmail.send next to the Meet scopes.
    await page.getByRole('button', { name: MESSAGES.en.integrations.meet.connect }).focus();
    await page.keyboard.press('Enter');
    await page.waitForURL((url) => url.href.startsWith(`${FAKE}/o/oauth2/v2/auth`));
    assert.ok(new URL(page.url()).searchParams.get('scope')!.split(' ').includes(GMAIL_SEND));
    await page.getByRole('link', { name: 'Allow' }).focus();
    await page.keyboard.press('Enter');
    await page.waitForURL(`${BASE}/admin/integrations?googleMeet=connected`);
    await settle(page);
    await page.locator('[data-email-status="off"]').waitFor();
    assert.equal(await page.locator('[data-email-sender]').innerText(), ACCOUNT);
    assert.ok(await page.getByText(e.off).isVisible());
    await page.getByRole('button', { name: e.turnOn }).focus();
    await page.keyboard.press('Enter');
    await page.locator('[data-email-status="on"]').waitFor();
    await page.getByText(e.turnedOn).waitFor();
    assert.equal(await page.locator('[data-email-waiting]').getAttribute('data-email-waiting'), '0');
    assert.ok(await page.getByText(e.waiting(0)).isVisible());
    assert.equal(await page.getByRole('button', { name: e.sendWaiting }).isDisabled(), true, 'nothing waiting');
    await page.getByRole('button', { name: e.test }).click();
    await page.getByText(MESSAGES.en.errors.codes.EMAIL_ADDRESS_RESERVED!).waitFor();
    const sent = (await (await fetch(`${FAKE}/__fake/emails`)).json()) as { emails: unknown[] };
    assert.deepEqual(sent.emails, [], 'nothing reached Gmail');
    assert.deepEqual(await leaks(page, 'en'), []);
    await page.context().close();
  });

  it('ES: with email on, the student chooses email notifications per type (deadline reminders are in-app only); the card is in Spanish', async () => {
    const p = prefsText('es');
    const page = await open('student', 'es', '/notifications/preferences');
    await page.locator('[data-email-column="available"]').waitFor();
    const emailBox = (type: keyof typeof p.types) => page.getByRole('checkbox', { name: `${p.emailColumn}: ${p.types[type]}`, exact: true });
    assert.equal(await emailBox('announcement').isChecked(), true, 'on by default');
    assert.equal(await emailBox('live_class').isChecked(), true);
    assert.equal(await emailBox('direct_message').isChecked(), false, 'off by default');
    assert.equal((await page.locator('[data-email-preference-none="deadline_reminder"]').innerText()).trim(), p.inAppOnly);
    assert.equal(await page.locator('[data-email-not-set-up]').count(), 0);
    await emailBox('direct_message').focus();
    await page.keyboard.press('Space');
    await page.getByRole('button', { name: p.save }).click();
    await page.getByRole('status').filter({ hasText: p.saved }).waitFor();
    const stored = await apiGet<Preferences>('student', '/me/notification-preferences');
    assert.equal(stored.emailAvailable, true);
    assert.equal(stored.preferences.find((item) => item.type === 'direct_message' && item.channel === 'email')?.enabled, true);
    assert.equal(stored.preferences.find((item) => item.type === 'direct_message' && item.channel === 'in_app')?.enabled, true, 'the in-app choice is separate');
    assert.deepEqual(await leaks(page, 'es'), []);
    await page.context().close();

    const e = emailText('es');
    const admin = await open('admin', 'es', '/admin/integrations');
    await admin.getByRole('heading', { level: 2, name: e.heading }).waitFor();
    await admin.locator('[data-email-status="on"]').waitFor();
    assert.match((await admin.locator('[data-email-status]').innerText()).trim(), new RegExp(`${e.status.on}$`));
    assert.deepEqual(await leaks(admin, 'es'), []);
    await admin.getByRole('button', { name: e.turnOff }).click();
    await admin.locator('[data-email-status="off"]').waitFor();
    await admin.getByText(e.turnedOff).waitFor();
    await admin.context().close();
  });
});
