/**
 * AP-OPS-04: child process for the crash-handler tests. Installs the API's crash handlers on a logger with the API's
 * production log options, then fails the way the argument says: `rejection` (an unhandled promise rejection) or
 * `exception` (an uncaught exception). The parent asserts the CRITICAL log line on stdout and the non-zero exit code.
 */
import Fastify from 'fastify';
import { installCrashHandlers } from '../../src/http/crash.js';
import { loggerOptions } from '../../src/http/observability.js';

const app = Fastify({ logger: loggerOptions({ level: 'info' }) });
installCrashHandlers(app.log);

if (process.argv[2] === 'rejection') {
  void Promise.reject(new Error('boom-rejection'));
} else {
  setTimeout(() => {
    throw new Error('boom-exception');
  }, 0);
}
