// The API or the worker in a process of its own, as main.ts starts them. Only Stripe is a stand-in in another process,
// and the parent learns how it is going.
import { monitorEventLoopDelay } from 'node:perf_hooks';

import { businessConfig, type DatabaseConfig, loadConfig } from '@app/config';
import { createLogger, exitOnFatalError, exitOnSignal } from '@app/observability';
import { createSupabaseStorage } from '@app/providers';

import { startApi } from '../../apps/api/src/start.ts';
import { startWorker } from '../../apps/worker/src/worker.ts';
import { askStripe } from './stand-ins.ts';

export interface Health {
  /** How long the process kept others waiting, in milliseconds. One time of 100 it was longer. */
  loopP99: number;
  memoryMb: number;
  cpuMs: number;
  /** The errors that would have reached a person. */
  reports: string[];
}

const { LOAD_ROLE: role, LOAD_DATABASE: address = '', LOAD_STRIPE_URL: stripe = '' } = process.env;
const settings = loadConfig(process.env);
const config = {
  ...settings,
  // With the options that make it app_service, which no deployed service takes from an address.
  database: { ...settings.database, url: address } satisfies DatabaseConfig,
};
const logger = createLogger({ service: role ?? '', level: 'info', rawErrorMessages: true });
exitOnFatalError(logger);
// The one that started it is gone, however it ended. Nobody else would ever stop this process.
process.once('disconnect', () => process.exit(1));

let reports: string[] = [];
const reportError = (error: unknown) => {
  reports.push(String(error));
  logger.error({ err: error }, 'reported');
};
const loop = monitorEventLoopDelay({ resolution: 10 });
loop.enable();
let cpu = process.cpuUsage();
process.on('message', (message) => {
  if (message === 'begin') {
    loop.reset();
    cpu = process.cpuUsage();
    reports = [];
    return;
  }
  const { user, system } = process.cpuUsage(cpu);
  const health: Health = {
    loopP99: loop.percentile(99) / 1e6,
    memoryMb: process.memoryUsage.rss() / 1e6,
    cpuMs: (user + system) / 1_000,
    reports,
  };
  process.send?.(health);
});

const payments = askStripe(stripe);
const { stop } =
  role === 'api'
    ? await startApi(config, { logger, reportError, payments })
    : await startWorker({
        database: config.database,
        logger,
        reportError,
        payments,
        storage: createSupabaseStorage({
          ...config.storage,
          maxBytes: businessConfig.photos.uploadBytes,
        }),
        graders: [],
        notifiers: [],
      });
exitOnSignal({ logger, deadlineMs: 8_000, stop: () => stop(6_000) });
process.send?.('ready');
