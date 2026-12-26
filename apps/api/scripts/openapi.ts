/**
 * Writes apps/api/openapi.json, the document of the API.
 *
 * --check          writes nothing. Fails when that file is out of date, or when it would break an app that was built
 *                  with apps/api/contract.json, the frozen copy.
 * --freeze         makes the document of today the frozen copy. Not when it breaks the one before.
 * --accept-breaks  freezes it all the same. Only for a person who knows which apps are installed.
 */
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';

import { businessConfig } from '@app/config';
import { createJobSender, createPool } from '@app/db';
import { createLogger } from '@app/observability';
import { createSupabaseAuth, createSupabaseStorage } from '@app/providers';
import { createFakePayments } from '@app/providers/testing';

import { buildApp } from '../src/app.ts';
import { type ApiDocument, checkContract, refuseFreeze } from '../src/contract.ts';
import { renderOpenApi } from '../src/openapi.ts';

const file = new URL('../openapi.json', import.meta.url);
const frozenFile = new URL('../contract.json', import.meta.url);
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

const has = (option: string) => process.argv.includes(option);
const read = (text: string) => JSON.parse(text) as ApiDocument; // written by this script
const frozen = existsSync(frozenFile) ? read(await readFile(frozenFile, 'utf8')) : undefined;
const problems: string[] = [];
if (has('--check')) {
  if ((await readFile(file, 'utf8')) !== document) {
    problems.push('apps/api/openapi.json is out of date. Run: npm run openapi');
  }
  const breaks = checkContract(frozen, read(document));
  problems.push(...breaks);
  if (frozen === undefined && breaks.length === 0) {
    process.stdout.write('There is no frozen copy of the API yet (npm run openapi:freeze)\n');
  }
} else {
  await writeFile(file, document);
  if (has('--freeze')) {
    problems.push(...refuseFreeze(frozen, read(document), has('--accept-breaks')));
    if (problems.length === 0) await writeFile(frozenFile, document);
  }
}
if (problems.length > 0) {
  process.stderr.write(`${problems.join('\n')}\n`);
  process.exitCode = 1;
}
