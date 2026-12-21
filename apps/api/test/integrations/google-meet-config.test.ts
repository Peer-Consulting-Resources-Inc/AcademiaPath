/**
 * AP-MEET-02: the Google Meet settings and the token box, without a database. Google Meet is configured only with all
 * three of GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET and MEET_TOKEN_KEY; a value that is set but malformed
 * stops the API at startup (never printed); MEET_ACCESS_TYPE is OPEN, TRUSTED (default) or RESTRICTED; the fake Google
 * address is for tests only and refused in production. Tokens are sealed with AES-256-GCM under a key derived from
 * MEET_TOKEN_KEY, bound to their purpose, and cannot be read or altered without the key.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { loadConfig } from '../../src/config.js';
import { deriveTokenKey, openToken, sealToken } from '../../src/integrations/google-meet/token-box.js';
import { CLIENT_ID, newClientSecret, newTokenKey } from '../helpers/google-meet.js';

const SECRET = newClientSecret();
const KEY = newTokenKey();
const BASE = { NODE_ENV: 'test', APP_ORIGINS: 'http://localhost:3000' };
const ALL = { ...BASE, GOOGLE_OAUTH_CLIENT_ID: CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET: SECRET, MEET_TOKEN_KEY: KEY };
const PRODUCTION = { NODE_ENV: 'production', APP_ORIGINS: 'https://web.example', DOCUMENT_STORAGE_DIR: '/tmp/ap-meet-config-test' };

describe('Google Meet settings (AP-MEET-02)', () => {
  it('is configured only with all three settings, and then uses Google\'s own endpoints', () => {
    assert.equal(loadConfig(BASE).googleMeet, null);
    for (const missing of ['GOOGLE_OAUTH_CLIENT_ID', 'GOOGLE_OAUTH_CLIENT_SECRET', 'MEET_TOKEN_KEY'] as const) {
      const config = loadConfig({ ...ALL, [missing]: '' });
      assert.equal(config.googleMeet, null, `without ${missing}`);
      assert.deepEqual(config.googleMeetMissing, [missing]);
    }
    assert.deepEqual(loadConfig(BASE).googleMeetMissing, [], 'none set: simply off, nothing to report');
    const meet = loadConfig({ ...PRODUCTION, GOOGLE_OAUTH_CLIENT_ID: CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET: SECRET, MEET_TOKEN_KEY: KEY }).googleMeet;
    assert.ok(meet);
    assert.equal(meet.clientId, CLIENT_ID);
    assert.equal(meet.accessType, 'TRUSTED');
    assert.deepEqual(meet.endpoints, {
      authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
      token: 'https://oauth2.googleapis.com/token',
      revoke: 'https://oauth2.googleapis.com/revoke',
      meet: 'https://meet.googleapis.com/v2',
      gmail: 'https://gmail.googleapis.com/gmail/v1',
    });
    assert.equal(meet.tokenKey.length, 32);
    assert.equal(meet.timeoutMs, 6000, 'four Google requests at most still answer within the web proxy\'s 30 s');
  });

  it('refuses malformed values at startup without printing them', () => {
    const cases: Array<[Record<string, string>, RegExp]> = [
      [{ MEET_TOKEN_KEY: KEY.slice(0, 62) }, /MEET_TOKEN_KEY must be at least 64 hexadecimal characters/],
      [{ MEET_TOKEN_KEY: `${KEY}z` }, /MEET_TOKEN_KEY/],
      [{ MEET_TOKEN_KEY: `${KEY}a` }, /MEET_TOKEN_KEY/],
      [{ GOOGLE_OAUTH_CLIENT_ID: 'not-a-client-id' }, /GOOGLE_OAUTH_CLIENT_ID must be a Google OAuth client id/],
      [{ GOOGLE_OAUTH_CLIENT_SECRET: 'has space in it' }, /GOOGLE_OAUTH_CLIENT_SECRET/],
      [{ MEET_ACCESS_TYPE: 'PUBLIC' }, /MEET_ACCESS_TYPE must be OPEN, TRUSTED or RESTRICTED/],
    ];
    for (const [change, message] of cases) {
      assert.throws(
        () => loadConfig({ ...ALL, ...change }),
        (error: Error) => message.test(error.message) && Object.values(change).every((value) => !error.message.includes(value)),
        JSON.stringify(Object.keys(change)),
      );
    }
    for (const accessType of ['OPEN', 'TRUSTED', 'RESTRICTED']) assert.equal(loadConfig({ ...ALL, MEET_ACCESS_TYPE: accessType }).googleMeet!.accessType, accessType);
    assert.equal(loadConfig({ ...ALL, MEET_TOKEN_KEY: KEY.toUpperCase() + KEY }).googleMeet!.tokenKey.length, 32, 'longer keys are fine');
  });

  it('the fake Google address is for tests only: refused in production', () => {
    const fake = loadConfig({ ...ALL, GOOGLE_FAKE_BASE_URL: 'http://127.0.0.1:4555' }).googleMeet!;
    assert.deepEqual(fake.endpoints, {
      authorize: 'http://127.0.0.1:4555/o/oauth2/v2/auth',
      token: 'http://127.0.0.1:4555/token',
      revoke: 'http://127.0.0.1:4555/revoke',
      meet: 'http://127.0.0.1:4555/v2',
      gmail: 'http://127.0.0.1:4555/gmail/v1',
    });
    assert.throws(() => loadConfig({ ...ALL, GOOGLE_FAKE_BASE_URL: 'https://evil.example' }), /GOOGLE_FAKE_BASE_URL must be a loopback/);
    assert.throws(() => loadConfig({ ...PRODUCTION, GOOGLE_FAKE_BASE_URL: 'http://127.0.0.1:4555' }), /GOOGLE_FAKE_BASE_URL cannot be set in production/);
  });
});

describe('token box (AP-MEET-02)', () => {
  const key = deriveTokenKey(KEY);
  it('seals with AES-256-GCM: a fresh IV each time, readable only with the same key and purpose, tamper-evident', () => {
    const token = '1//synthetic-refresh-token';
    const sealed = sealToken(key, 'refresh_token', token);
    assert.match(sealed, /^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]+$/);
    assert.ok(!sealed.includes(token) && !sealed.includes(Buffer.from(token).toString('base64url')));
    assert.notEqual(sealToken(key, 'refresh_token', token), sealed, 'a new IV every time');
    assert.equal(openToken(key, 'refresh_token', sealed), token);
    assert.throws(() => openToken(deriveTokenKey(newTokenKey()), 'refresh_token', sealed));
    assert.throws(() => openToken(key, 'access_token', sealed));
    const [version, iv, tag, data] = sealed.split('.');
    const flipped = Buffer.from(data!, 'base64url');
    flipped[0] = flipped[0]! ^ 1;
    assert.throws(() => openToken(key, 'refresh_token', [version, iv, tag, flipped.toString('base64url')].join('.')));
    assert.throws(() => openToken(key, 'refresh_token', 'v2.a.b.c'));
    assert.throws(() => openToken(key, 'refresh_token', 'garbage'));
  });
});
