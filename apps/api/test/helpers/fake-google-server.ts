/**
 * AP-MEET-02: runs the fake Google (fake-google.ts) as a local server for the browser suite (e2e/run.sh). Settings come
 * from the environment: FAKE_GOOGLE_PORT, FAKE_GOOGLE_CLIENT_ID, FAKE_GOOGLE_CLIENT_SECRET and FAKE_GOOGLE_REDIRECT_URIS
 * (comma-separated). Synthetic values only; it listens on 127.0.0.1 and never calls Google.
 */
import { startFakeGoogle } from './fake-google.js';

const required = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
};

const fake = await startFakeGoogle({
  port: Number(required('FAKE_GOOGLE_PORT')),
  clientId: required('FAKE_GOOGLE_CLIENT_ID'),
  clientSecret: required('FAKE_GOOGLE_CLIENT_SECRET'),
  redirectUris: required('FAKE_GOOGLE_REDIRECT_URIS').split(','),
});
console.log(`Fake Google listening on ${fake.baseUrl}`);
const stop = () => void fake.close().then(() => process.exit(0));
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
