import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { createDatabase } from './db/client.js';
import { checkPdfReader } from './documents/pdf-reader.js';
import { installCrashHandlers } from './http/crash.js';

const host = process.env.API_HOST ?? '127.0.0.1';
const port = Number(process.env.API_PORT ?? process.env.PORT ?? 4000);

if (!Number.isInteger(port) || port <= 0 || port > 65535) {
  throw new Error(`Invalid API_PORT: ${process.env.API_PORT ?? process.env.PORT}`);
}

const config = loadConfig();
// AP-REBUILD-01B: a production image always contains the PDF reader (the Docker build checks that it works).
if (config.isProduction && !config.documents.pdfReader) throw new Error('The PDF reader is not installed: run apps/api/pdf-reader/install.sh, or set PDF_READER_DIR');
const { db, pool } = createDatabase();

const app = buildApp({
  config,
  database: db,
  logger: { level: process.env.LOG_LEVEL ?? 'info' },
});
app.addHook('onClose', async () => {
  await pool.end();
});
// AP-OPS-04: an unhandled rejection or uncaught exception is logged at CRITICAL, then the process exits (status 1)
// so Cloud Run replaces the instance.
installCrashHandlers(app.log);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    app.log.info(`Received ${signal}, shutting down`);
    app.close().then(
      () => process.exit(0),
      () => process.exit(1),
    );
  });
}

// AP-REBUILD-01B: whether the PDF reader works here, and which of its guards the kernel provides. Only logged: everything
// else works without it.
if (config.documents.pdfReader) {
  const check = await checkPdfReader(config.documents.pdfReader);
  if (!check.ok) app.log.error({ pdfReader: { ready: false } }, 'The PDF reader does not start: module PDFs cannot be read');
  else if (Object.values(check.guards).includes('python')) app.log.warn({ pdfReader: { ready: true, guards: check.guards } }, 'The PDF reader is ready, but the kernel does not provide all of its guards');
  else app.log.info({ pdfReader: { ready: true, guards: check.guards } }, 'The PDF reader is ready');
}

try {
  await app.listen({ host, port });
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
