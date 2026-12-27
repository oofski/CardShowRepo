import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';

import { expect, inject, it, onTestFinished } from 'vitest';

import { startTestApi } from '../apps/api/test/test-api.ts';
import { startServer } from './load/database.ts';
import { findPort } from './load/services.ts';

// Whoever stops the load test half way must not find it in their next measurement.

/** Starts it, and stops it as soon as there is something to clean up. */
async function stopHalfWay(
  step: string,
  settings: Record<string, string>,
  hasBegun: () => Promise<boolean>,
): Promise<void> {
  const env = { ...process.env, ...settings };
  const driver = `${import.meta.dirname}/load/run.ts`;
  const run = spawn(process.execPath, [driver, step], { env, stdio: 'ignore' });
  onTestFinished(() => void run.kill());
  const ended = once(run, 'exit');
  await expect.poll(hasBegun, { timeout: 20_000, interval: 200 }).toBe(true);
  run.kill('SIGINT');
  await sleep(100);
  run.kill('SIGINT'); // npm repeats it
  await ended;
}

it('leaves no database and no logs behind when it is stopped', async () => {
  const server = await startServer([], ['postgres']);
  onTestFinished(server.stop);
  const folder = await mkdtemp(join(tmpdir(), 'stopped-load-'));
  onTestFinished(() => rm(folder, { recursive: true }));
  const count = `select count(*) from pg_database where datname like 'test_%'`;
  const countDatabases = async () => Number(await server.exec('psql', '-Atc', count));
  await stopHalfWay(
    'quick',
    { TEST_DATABASE_URL: server.url, TMPDIR: folder },
    async () => (await countDatabases()) === 1,
  );
  expect(await countDatabases()).toBe(0);
  expect(await readdir(folder)).toEqual([]);
}, 60_000);

it('leaves no server behind when it is stopped', async () => {
  const name = `${process.env['LOAD_NAME'] ?? 'card-show-load'}-${process.pid}`;
  const filter = ['ps', '--all', '--quiet', `--filter=name=${name}`];
  const findServer = async () => (await promisify(execFile)('docker', filter)).stdout.trim();
  await stopHalfWay('pilot', { LOAD_NAME: name }, async () => (await findServer()) !== '');
  // Docker answers a moment before it is gone.
  await expect.poll(findServer, { timeout: 5_000 }).toBe('');
}, 60_000);

it('leaves no service behind when it is killed', async () => {
  const api = await startTestApi(inject('databaseServerUrl'));
  onTestFinished(() => api.close());
  const port = await findPort();
  const surroundings = {
    database: api.database,
    authUrl: api.auth.url,
    storageUrl: api.storage.url,
    stripeUrl: 'http://127.0.0.1:1',
  };
  const code = `
    import { startService } from ${JSON.stringify(new URL('load/services.ts', import.meta.url))};
    await startService('api', ${JSON.stringify(surroundings)}, { port: ${port} });
    process.send('ready');`;
  // Not our output, which a service that stays would keep open for good.
  const parent = spawn(process.execPath, ['--eval', code], {
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  await once(parent, 'message');
  const answers = () =>
    fetch(`http://127.0.0.1:${port}/health`).then(
      ({ ok }) => ok,
      () => false,
    );
  expect(await answers()).toBe(true);
  parent.kill('SIGKILL');
  await expect.poll(answers, { timeout: 10_000 }).toBe(false);
});
