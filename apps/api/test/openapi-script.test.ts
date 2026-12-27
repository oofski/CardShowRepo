import { spawnSync } from 'node:child_process';
import { appendFile, cp, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, it, onTestFinished } from 'vitest';

import type { ApiDocument } from '../src/contract.ts';

// The script that CI runs, on a copy of the API whose frozen copy the tests can change.

const root = fileURLToPath(new URL('../../..', import.meta.url));

async function copyApi() {
  const folder = await mkdtemp(join(tmpdir(), 'contract-'));
  onTestFinished(() => rm(folder, { recursive: true }));
  await symlink(join(root, 'node_modules'), join(folder, 'node_modules'));
  const api = join(folder, 'apps/api');
  for (const part of ['package.json', 'openapi.json', 'scripts', 'src']) {
    await cp(join(root, 'apps/api', part), join(api, part), { recursive: true });
  }
  const text = await readFile(join(api, 'openapi.json'), 'utf8');
  return {
    openapi: join(api, 'openapi.json'),
    contract: join(api, 'contract.json'),
    text,
    /** The document as it is, with a change. */
    changed: (change: (document: ApiDocument) => void) => {
      const document = JSON.parse(text) as ApiDocument;
      change(document);
      return JSON.stringify(document);
    },
    check: (...options: string[]) => {
      const script = join(api, 'scripts/openapi.ts');
      const { status, stderr } = spawnSync(process.execPath, [script, '--check', ...options], {
        encoding: 'utf8',
        env: { PATH: process.env['PATH'] }, // some packages say more on the machine of a developer
      });
      return { status, stderr };
    },
    commit: () => {
      const me = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com'];
      for (const command of [
        ['init', '--quiet'],
        ['add', 'apps'],
        [...me, 'commit', '--quiet', '--message', 'A change'],
      ]) {
        const { status, stderr } = spawnSync('git', command, { cwd: folder, encoding: 'utf8' });
        if (status !== 0) throw new Error(stderr);
      }
    },
  };
}
const GOOD = { status: 0, stderr: '' };

it('stops CI when the API would break an app, or its document is out of date', async () => {
  const { openapi, contract, text, changed, check } = await copyApi();
  await writeFile(contract, text);
  expect(check()).toEqual(GOOD);
  const isGone = changed(({ paths }) => (paths['/v1/gone'] = { get: { responses: {} } }));
  await writeFile(contract, isGone);
  expect(check()).toEqual({ status: 1, stderr: 'GET /v1/gone: is gone\n' });

  await writeFile(contract, text);
  await appendFile(openapi, '\n');
  const says = 'apps/api/openapi.json is out of date. Run: npm run openapi\n';
  expect(check()).toEqual({ status: 1, stderr: says });
});

it('stops CI when somebody has changed the frozen copy by hand', async () => {
  const { contract, text, changed, check, commit } = await copyApi();
  commit(); // without one
  await writeFile(contract, text);
  commit();
  expect(check('--since', 'HEAD^')).toEqual(GOOD);
  const newer = changed(({ info }) => (info.version = '99.0.0'));
  await writeFile(contract, newer);
  commit();
  expect(check('--since', 'HEAD^')).toEqual(GOOD);

  await writeFile(contract, text);
  commit();
  expect(check()).toEqual(GOOD); // it fits, and only the version tells
  const says = 'apps/api/contract.json: Give it a new version in apps/api/src/app.ts first\n';
  expect(check('--since', 'HEAD^')).toEqual({ status: 1, stderr: says });
  // CI has fetched too little. That is not the same as a branch without a frozen copy.
  expect(check('--since', 'HEAD~9').status).toBe(1);
});
