import { closeErrorReporting, reportError, reportFatalError } from './error-reporting.ts';
import type { Logger } from './logger.ts';

/**
 * Log, report, exit with code 1. This covers unhandled rejections too: Node raises them as uncaught
 * exceptions as long as nothing listens for 'unhandledRejection', so never add such a listener.
 */
export function exitOnFatalError(logger: Logger): void {
  let exiting = false;
  process.on('uncaughtException', (error: unknown) => {
    if (exiting) return;
    exiting = true;
    try {
      logger.fatal({ err: error }, 'fatal error');
      reportFatalError(error);
    } finally {
      closeErrorReporting().then(
        () => process.exit(1),
        () => process.exit(1),
      );
    }
  });
}

export interface ShutdownOptions {
  logger: Logger;
  /** Finish the work in progress and close connections. */
  stop: () => Promise<void>;
  /** Exit with code 1 when stop() takes longer. Keep it below the host's kill timeout. */
  deadlineMs: number;
}

/** On SIGTERM or SIGINT: stop, send queued error reports, exit. */
export function exitOnSignal({ logger, stop, deadlineMs }: ShutdownOptions): void {
  let stopping = false;

  const finish = async (exitCode: number): Promise<void> => {
    await closeErrorReporting();
    // Without this, work that ignored the shutdown would keep the process alive.
    process.exit(exitCode);
  };

  const shutDown = async (signal: NodeJS.Signals): Promise<void> => {
    if (stopping) return; // npm and process managers repeat signals
    stopping = true;
    logger.info({ signal }, 'shutting down');
    setTimeout(() => {
      logger.error('shutdown took too long, exiting anyway');
      process.exit(1);
    }, deadlineMs);
    try {
      await stop();
    } catch (error) {
      logger.error({ err: error }, 'shutdown failed');
      reportError(error);
      return finish(1);
    }
    logger.info('shutdown complete');
    return finish(0);
  };

  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.on(signal, () => {
      shutDown(signal).catch(() => process.exit(1));
    });
  }
}
