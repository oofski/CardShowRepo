import { setTimeout } from 'node:timers/promises';

import type { DatabaseConfig } from '@app/config';
import {
  createEmptyTestDatabase,
  createTestDatabase,
  sendTestJob,
  type TestDatabase,
} from '@app/db/testing';
import { createLogger } from '@app/observability';
import { createSupabaseStorage } from '@app/providers';
import { type FakeStorage, startFakeStorage } from '@app/providers/testing';
import { afterAll, beforeAll, expect, inject, it, onTestFinished, vi } from 'vitest';

import { startTestWorker } from '../src/test-world.ts';

// The second worker, for the test world (D73): few connections, few questions, and it never stops the real one.

let database: TestDatabase;
let storage: FakeStorage;
beforeAll(async () => {
  database = await createTestDatabase(inject('databaseServerUrl'));
  storage = await startFakeStorage();
});
afterAll(async () => {
  await database.drop();
  await storage.close();
});

const nameOf = ({ config }: TestDatabase) => new URL(config.url).pathname.slice(1);
const configOf = (of: TestDatabase, more: Partial<DatabaseConfig> = {}): DatabaseConfig => ({
  ...of.config,
  poolMax: 2,
  mustBe: nameOf(of),
  ...more,
});

function start(config: DatabaseConfig) {
  const lines: string[] = [];
  const reportError = vi.fn<(error: unknown, context: object) => void>();
  const worker = startTestWorker({
    database: config,
    logger: createLogger(
      { service: 'worker', level: 'info', rawErrorMessages: false }, // as it is when deployed
      { write: (line) => void lines.push(line) },
    ),
    reportError,
    storage: createSupabaseStorage({
      url: storage.url,
      secretKey: 'sb_secret_test',
      maxBytes: 1e6,
    }),
    appUrl: 'https://app.example.com',
  });
  let stopping: Promise<void> | undefined;
  const stop = () => (stopping ??= worker.stop(1_000));
  onTestFinished(stop);
  return { stop, reportError, lines };
}

const stateOf = async (id: string) =>
  (await database.query('select state from pgboss.job where id = $1', [id]))[0]?.['state'];

it('takes four connections at most, and is told about new jobs in place of asking all the time', async () => {
  const { reportError } = start(configOf(database));
  const pressing = [
    await sendTestJob(database, 'photos.process', { photoId: crypto.randomUUID() }),
    await sendTestJob(database, 'photos.white', { photoId: crypto.randomUUID() }),
    await sendTestJob(database, 'listings.changed', { itemIds: [] }),
  ];
  for (const id of pressing) {
    await expect.poll(() => stateOf(id), { timeout: 12_000 }).toBe('completed');
  }
  const connections = () =>
    database.query(
      `select application_name as name, count(*)::int as n from pg_stat_activity
       where datname = current_database() and pid <> pg_backend_pid() group by 1`,
    );
  // Nobody else is here, and all of them have the name that the RUNBOOK looks for.
  await expect
    .poll(async () => (await connections()).map(({ name }) => name))
    .toEqual(['worker-testing']);
  const [counted] = await connections();
  expect(Number(counted?.['n'])).toBeLessThanOrEqual(4);

  // This one asks every 30 seconds, so it can only be this quick when the database tells it (useListenNotify). Then all of
  // them ask only every 30 seconds.
  await setTimeout(3_000);
  const told = await sendTestJob(database, 'news.clean', {});
  await expect.poll(() => stateOf(told), { timeout: 6_000 }).toBe('completed');
  expect(reportError).not.toHaveBeenCalled();
});

it('reports a job that breaks, as the real one does', async () => {
  const { reportError } = start(configOf(database));
  storage.mode = 'down';
  onTestFinished(() => void (storage.mode = 'ok'));
  const id = await sendTestJob(database, 'photos.process', { photoId: crypto.randomUUID() });
  await expect.poll(() => reportError.mock.calls, { timeout: 12_000 }).not.toEqual([]);
  const [error, context] = reportError.mock.calls[0] ?? [];
  expect(String(error)).toContain('Supabase Storage');
  expect(context).toEqual({ queue: 'photos.process', jobId: id });
});

// R5 and R10.
it.each([
  ['is another one', async () => configOf(database, { mustBe: 'testing' })],
  [
    'is not there',
    async () => {
      const url = new URL(database.config.url);
      url.pathname = '/there_is_none';
      return configOf(database, { url: url.href, mustBe: 'there_is_none' });
    },
  ],
  [
    'is too old',
    async () => {
      const old = await createEmptyTestDatabase(inject('databaseServerUrl'));
      onTestFinished(() => old.drop());
      return configOf(old);
    },
  ],
  ['is away', async () => configOf(database, { url: 'postgres://user@127.0.0.1:1/testing' })],
])(
  'says once that it did not start when its database %s, and throws nothing',
  async (_name, config) => {
    const before = await database.query('select count(*)::int as n from pgboss.schedule');
    const { stop, reportError, lines } = start(await config());
    await expect.poll(() => reportError.mock.calls.length, { timeout: 10_000 }).toBe(1);
    await stop();
    expect(reportError).toHaveBeenCalledOnce();
    expect(lines.join('')).toContain('The test world has no worker');
    expect(lines.filter((line) => line.includes('"level":50')).length).toBeGreaterThan(0);
    expect(await database.query('select count(*)::int as n from pgboss.schedule')).toEqual(before);
  },
);

it('can be stopped while it is still starting', async () => {
  const { stop, reportError } = start(configOf(database));
  await stop();
  await setTimeout(300);
  expect(reportError).not.toHaveBeenCalled();
  expect(
    await database.query(
      `select from pg_stat_activity where datname = current_database() and application_name = 'worker-testing'`,
    ),
  ).toEqual([]);
});
