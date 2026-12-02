/**
 * AP-OPS-04: a crash is logged once at CRITICAL (pino `fatal`, with the error and its stack), then the process exits
 * with status 1 so Cloud Run replaces the instance. Nothing is swallowed: Node.js would also stop on these errors; the
 * handlers only make sure the reason reaches Cloud Logging with the right severity first. Pino writes to stdout
 * synchronously, so the line is out before the exit.
 */
type FatalLogger = { fatal: (details: object, message: string) => void };

export function installCrashHandlers(log: FatalLogger, exit: (code: number) => void = (code) => process.exit(code)): void {
  const crash = (kind: string) => (error: unknown) => {
    try {
      log.fatal({ err: error instanceof Error ? error : new Error(String(error)), crash: kind }, `Process crashed: ${kind}; exiting so the instance is replaced`);
    } finally {
      exit(1);
    }
  };
  process.on('unhandledRejection', crash('unhandledRejection'));
  process.on('uncaughtException', crash('uncaughtException'));
}
