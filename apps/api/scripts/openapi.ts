/** Writes apps/api/openapi.json. With --check, fails if the committed file is out of date instead. */
import { readFile, writeFile } from 'node:fs/promises';

import { businessConfig } from '@app/config';
import { createJobSender, createPool } from '@app/db';
import { createLogger } from '@app/observability';
import { createSupabaseAuth, createSupabaseStorage } from '@app/providers';
import { createFakePayments } from '@app/providers/testing';

import { buildApp } from '../src/app.ts';
import { renderOpenApi } from '../src/openapi.ts';

const file = new URL('../openapi.json', import.meta.url);
// Nothing connects to these: the document only needs the routes.
const nowhere = 'http://127.0.0.1:1';
const database = { url: 'postgres://127.0.0.1:1/none', tls: false, poolMax: 1 } as const;
const pool = createPool(database, { applicationName: 'openapi', onConnectionError: () => {} });
const app = await buildApp({
  logger: createLogger({ service: 'openapi', level: 'silent', rawErrorMessages: true }),
  reportError: () => {},
  isDatabaseReady: async () => true,
  serveDocs: false,
  pool,
  auth: createSupabaseAuth({ url: nowhere, publishableKey: '' }),
  payments: createFakePayments().provider,
  storage: createSupabaseStorage({ url: nowhere, secretKey: '', maxBytes: 0 }),
  jobs: createJobSender(database, () => {}),
  adminsNeedSecondFactor: true,
  limits: businessConfig.limits,
  clientAddress: { from: 'socket' },
  isLocal: true,
  appOrigin: nowhere,
});
const document = await renderOpenApi(app);
await app.close();
await pool.end();

if (!process.argv.includes('--check')) {
  await writeFile(file, document);
} else if ((await readFile(file, 'utf8')) !== document) {
  process.stderr.write('apps/api/openapi.json is out of date. Run: npm run openapi\n');
  process.exitCode = 1;
}
