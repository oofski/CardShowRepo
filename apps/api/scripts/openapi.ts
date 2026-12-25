/** Writes apps/api/openapi.json. With --check, fails if the committed file is out of date instead. */
import { readFile, writeFile } from 'node:fs/promises';

import { createLogger } from '@app/observability';

import { buildApp } from '../src/app.ts';
import { renderOpenApi } from '../src/openapi.ts';

const file = new URL('../openapi.json', import.meta.url);
const app = await buildApp({
  logger: createLogger({ service: 'openapi', level: 'silent', rawErrorMessages: true }),
  reportError: () => {},
  isDatabaseReady: async () => true,
  serveDocs: false,
});
const document = await renderOpenApi(app);
await app.close();

if (!process.argv.includes('--check')) {
  await writeFile(file, document);
} else if ((await readFile(file, 'utf8')) !== document) {
  process.stderr.write('apps/api/openapi.json is out of date. Run: npm run openapi\n');
  process.exitCode = 1;
}
