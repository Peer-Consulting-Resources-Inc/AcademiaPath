/**
 * AP-MEET-03: runs the fake Microsoft (fake-microsoft.ts) as a local server for the browser suite (e2e/run.sh). Settings
 * come from the environment: FAKE_MS_PORT, FAKE_MS_CLIENT_ID, FAKE_MS_CLIENT_SECRET, FAKE_MS_TENANT_ID and
 * FAKE_MS_REDIRECT_URIS (comma-separated). Synthetic values only; it listens on 127.0.0.1 and never calls Microsoft.
 */
import { startFakeMicrosoft } from './fake-microsoft.js';

const required = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
};

const fake = await startFakeMicrosoft({
  port: Number(required('FAKE_MS_PORT')),
  clientId: required('FAKE_MS_CLIENT_ID'),
  clientSecret: required('FAKE_MS_CLIENT_SECRET'),
  tenantId: required('FAKE_MS_TENANT_ID'),
  redirectUris: required('FAKE_MS_REDIRECT_URIS').split(','),
});
console.log(`Fake Microsoft listening on ${fake.baseUrl}`);
const stop = () => void fake.close().then(() => process.exit(0));
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
