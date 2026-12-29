import type { Pool } from 'pg';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';

import { createPool, giveTestShow } from '../src/index.ts';
import { createTestDatabase, type TestDatabase } from '../src/testing.ts';

let database: TestDatabase;
let pool: Pool;
beforeAll(async () => {
  database = await createTestDatabase(inject('databaseServerUrl'));
  pool = createPool(database.config, { applicationName: 'test', onConnectionError: () => {} });
});
afterAll(async () => {
  await pool.end();
  await database.drop();
});

const DAY = 86_400_000;
const read = async () =>
  (
    await pool.query<{ starts_at: Date; ends_at: Date; days: { opensAt: string }[] }>(
      `select starts_at, ends_at, days from app.shows where name = 'Test Show' order by starts_at`,
    )
  ).rows;

it('makes one show that is on now and for two weeks, and the next one when it is nearly over', async () => {
  // In Chicago it is still the evening before.
  const now = new Date('2026-12-29T03:00:00Z');
  expect(await giveTestShow(pool, now)).toBe('given');
  const [show] = await read();
  expect(show?.starts_at).toEqual(new Date('2026-12-28T06:00:00Z'));
  expect(show?.ends_at).toEqual(new Date('2027-01-11T05:59:00Z'));
  expect(show?.days).toHaveLength(14);

  expect(await giveTestShow(pool, now)).toBe('kept');
  expect(await giveTestShow(pool, new Date(now.getTime() + 12 * DAY))).toBe('kept');
  expect(await read()).toHaveLength(1);

  expect(await giveTestShow(pool, new Date(now.getTime() + 13 * DAY))).toBe('given');
  expect(await read()).toHaveLength(2);

  const { rows } = await pool.query(
    `select actor_id, action from app.audit_log where entity = 'show'`,
  );
  expect(rows).toEqual(Array(2).fill({ actor_id: null, action: 'show.created' }));
});

it('makes a new one when an admin has cancelled it, also when the clocks change', async () => {
  await pool.query('update app.shows set cancelled_at = now()');
  expect(await giveTestShow(pool, new Date('2027-03-10T12:00:00Z'))).toBe('given');
  await pool.query('update app.shows set cancelled_at = now()');
  expect(await giveTestShow(pool, new Date('2027-11-01T12:00:00Z'))).toBe('given');
});
