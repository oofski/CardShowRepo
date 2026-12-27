import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { cp } from 'node:fs/promises';
import { setTimeout } from 'node:timers/promises';

import { createTestDatabase } from '@app/db/testing';

import { findPort } from '../load/services.ts';

const ROOT = `${import.meta.dirname}/../..`;
const BUILD = `${ROOT}/apps/web/.next`;
const local = (name: string, port: string) => process.env[name] ?? `http://127.0.0.1:${port}`;

/** Everything that the tests need, on a database of their own. `npm run build --workspace @app/web` comes first. */
export default async function setUp(): Promise<() => Promise<void>> {
  const started = Date.now();
  const database = await createTestDatabase(
    process.env['TEST_DATABASE_URL'] ?? 'postgres://postgres:postgres@127.0.0.1:54329/postgres',
  );
  const [apiPort, webPort] = [await findPort(), await findPort()];
  const services = {
    AUTH_URL: local('AUTH_URL', '54330'),
    STORAGE_URL: local('STORAGE_URL', '54332'),
  };
  const appUrl = `http://127.0.0.1:${webPort}`;
  const children: ChildProcess[] = [];
  const start = (file: string, env: Record<string, string>) => {
    const child = spawn(process.execPath, [file], {
      cwd: ROOT,
      stdio: ['ignore', 'ignore', 'inherit'],
      env: { PATH: process.env['PATH'], ...services, ...env },
    });
    children.push(child);
  };
  const ours = {
    APP_ENV: 'local',
    LOG_LEVEL: 'warn',
    DATABASE_URL: database.owner.url,
    API_PORT: `${apiPort}`,
    APP_URL: appUrl,
  };
  start('apps/api/src/main.ts', ours);
  start('apps/worker/src/main.ts', ours);
  // The files that a host gets with the image.
  const web = `${BUILD}/standalone/apps/web`;
  await cp(`${BUILD}/static`, `${web}/.next/static`, { recursive: true });
  await cp(`${ROOT}/apps/web/public`, `${web}/public`, { recursive: true });
  start(`${web}/server.js`, {
    NODE_ENV: 'production',
    HOSTNAME: '127.0.0.1',
    PORT: `${webPort}`,
    API_URL: `http://127.0.0.1:${apiPort}`,
  });
  for (const url of [`http://127.0.0.1:${apiPort}/ready`, `${appUrl}/health`]) {
    for (
      let tries = 0;
      !(await fetch(url).then(
        (answer) => answer.ok,
        () => false,
      ));
      tries += 1
    ) {
      if (tries > 200) throw new Error(`${url} does not answer`);
      await setTimeout(100);
    }
  }
  process.env['E2E_URL'] = appUrl;
  process.stdout.write(`everything runs after ${Date.now() - started} ms\n`);
  return async () => {
    await Promise.all(
      children.map(async (child) => {
        const ended = once(child, 'exit');
        child.kill('SIGTERM');
        await ended;
      }),
    );
    await database.drop();
  };
}
