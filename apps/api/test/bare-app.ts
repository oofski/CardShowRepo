import { Writable } from 'node:stream';

import { createJobSender, createPool } from '@app/db';
import { createLogger } from '@app/observability';
import { createSupabaseAuth, createSupabaseStorage } from '@app/providers';
import { createFakePayments } from '@app/providers/testing';
import { vi } from 'vitest';

import { type AppDependencies, buildApp } from '../src/app.ts';
import type { ReportError } from '../src/errors.ts';
import { LOCAL } from './test-api.ts';

/** Nothing listens there. For tests that need neither a database nor a sign-in. */
const NOWHERE = 'http://127.0.0.1:1';
const database = { url: 'postgres://127.0.0.1:1/none', tls: false, poolMax: 1 } as const;

/** The API without anything around it, and everything that it logs. */
export async function buildBareApp(options: Partial<AppDependencies> = {}) {
  let text = '';
  const destination = new Writable({
    write(chunk: Buffer, _encoding, done) {
      text += chunk.toString();
      done();
    },
  });
  const reportError = vi.fn<ReportError>();
  const app = await buildApp({
    ...LOCAL,
    logger: createLogger({ service: 'api', level: 'trace', rawErrorMessages: false }, destination),
    reportError,
    isDatabaseReady: async () => true,
    serveDocs: true,
    adminsNeedSecondFactor: false,
    pool: createPool(database, { applicationName: 'test', onConnectionError: () => {} }),
    auth: createSupabaseAuth({ url: NOWHERE, publishableKey: '' }),
    payments: createFakePayments().provider,
    storage: createSupabaseStorage({ url: NOWHERE, secretKey: '', maxBytes: 0 }),
    jobs: createJobSender(database, () => {}),
    ...options,
  });
  return { app, reportError, logs: () => text };
}
