import { afterAll, beforeAll, expect, inject, it } from 'vitest';

import { runMigrations } from '../src/index.ts';
import { createEmptyTestDatabase, createTestDatabase, type TestDatabase } from '../src/testing.ts';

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

it('waits for the index builds that a pg-boss upgrade leaves for later, and fails with them', async () => {
  const upgraded = await createTestDatabase(inject('databaseServerUrl'));
  // pg-boss refuses commands that are not its own, which is a build that fails.
  await upgraded.query(
    `insert into pgboss.bam (name, version, status, table_name, command)
     select 'test', version, 'pending', 'job', 'select 1' from pgboss.version`,
  );
  await upgraded.query('update pgboss.version set bam_on = null'); // else it waits 10 seconds first
  await expect(runMigrations(upgraded.config)).rejects.toThrow(
    /does not match a pg-boss migration|refused to build/,
  );
  // Also on the next run, which finds the same build.
  await expect(runMigrations(upgraded.config)).rejects.toThrow('refused to build');
  await upgraded.drop();
});

it('puts nothing in the public schema, which Supabase serves to the internet', async () => {
  await runMigrations(database.config);
  const schemas = await database.query(
    `select distinct table_schema from information_schema.tables
     where table_schema not in ('pg_catalog', 'information_schema') order by 1`,
  );
  expect(schemas.map((row) => row['table_schema'])).toEqual(['app', 'drizzle', 'pgboss']);
});
