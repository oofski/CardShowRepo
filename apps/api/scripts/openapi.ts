/**
 * Writes apps/api/openapi.json, the document of the API.
 *
 * --check          writes nothing. Fails when that file is out of date, or when it would break an app that was built
 *                  with apps/api/contract.json, the frozen copy.
 * --since HEAD^    with --check: fails too when the frozen copy has changed since that commit, without a new version.
 *                  Somebody can have changed it by hand, and then it fits every break.
 * --freeze         makes the document of today the frozen copy. Not when it breaks the one before.
 * --accept-breaks  freezes it all the same. Only for a person who knows which apps are installed.
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';

import { businessConfig } from '@app/config';
import { createJobSender, createPool } from '@app/db';
import { createLogger } from '@app/observability';
import { createSupabaseAuth, createSupabaseStorage } from '@app/providers';
import { createFakePayments } from '@app/providers/testing';

import { buildApp } from '../src/app.ts';
import { type ApiDocument, checkContract, checkCopy, refuseFreeze } from '../src/contract.ts';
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

const { values: options } = parseArgs({
  options: {
    check: { type: 'boolean' },
    since: { type: 'string' },
    freeze: { type: 'boolean' },
    'accept-breaks': { type: 'boolean', default: false },
  },
});
const read = (text: string) => JSON.parse(text) as ApiDocument; // written by this script
const frozen = existsSync(frozenFile) ? read(await readFile(frozenFile, 'utf8')) : undefined;
const problems: string[] = [];
if (options.check) {
  if ((await readFile(file, 'utf8')) !== document) {
    problems.push('apps/api/openapi.json is out of date. Run: npm run openapi');
  }
  const breaks = checkContract(frozen, read(document));
  problems.push(...breaks);
  if (frozen === undefined && breaks.length === 0) {
    process.stdout.write('There is no frozen copy of the API yet (npm run openapi:freeze)\n');
  }
  if (options.since !== undefined) {
    const found = checkCopy(frozenIn(options.since), frozen);
    problems.push(...found.map((problem) => `apps/api/contract.json: ${problem}`));
  }
} else {
  await writeFile(file, document);
  if (options.freeze) {
    problems.push(...refuseFreeze(frozen, read(document), options['accept-breaks']));
    if (problems.length === 0) await writeFile(frozenFile, document);
  }
}
if (problems.length > 0) {
  process.stderr.write(`${problems.join('\n')}\n`);
  process.exitCode = 1;
}

/** The frozen copy as it was in a commit. A commit that is not there is an error, and not a commit without the file. */
function frozenIn(commit: string): ApiDocument | undefined {
  const git = (...command: string[]) =>
    execFileSync('git', command, {
      cwd: import.meta.dirname,
      encoding: 'utf8',
      maxBuffer: Infinity,
    });
  const isThere = git('ls-tree', '--name-only', commit, '../contract.json') !== '';
  return isThere ? read(git('show', `${commit}:../contract.json`)) : undefined;
}
