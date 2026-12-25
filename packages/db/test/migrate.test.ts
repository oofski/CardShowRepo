import { afterAll, beforeAll, expect, inject, it } from 'vitest';

import { runMigrations } from '../src/index.ts';
import { createEmptyTestDatabase, type TestDatabase } from '../src/testing.ts';

let database: TestDatabase;

beforeAll(async () => {
  database = await createEmptyTestDatabase(inject('databaseServerUrl'));
});
afterAll(async () => {
  await database.drop();
});

it('can be started by several processes at the same time, and again later', async () => {
  await Promise.all(Array.from({ length: 6 }, () => runMigrations(database.config)));
  await runMigrations(database.config);

  const applied = await database.query('select hash from drizzle.__drizzle_migrations');
  expect(new Set(applied.map((row) => row['hash'])).size).toBe(applied.length);
  expect(applied.length).toBeGreaterThan(0);
  expect(await database.query('select name from pgboss.queue')).toContainEqual({
    name: 'system.heartbeat',
  });
});

it('puts nothing in the public schema, which Supabase serves to the internet', async () => {
  const schemas = await database.query(
    `select distinct table_schema from information_schema.tables
     where table_schema not in ('pg_catalog', 'information_schema') order by 1`,
  );
  expect(schemas.map((row) => row['table_schema'])).toEqual(['drizzle', 'pgboss']);
});
