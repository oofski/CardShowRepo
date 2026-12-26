import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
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

/** As a database was when this migration was the last one. */
async function migrateUpTo(last: number, url: string): Promise<void> {
  const folder = await mkdtemp(join(tmpdir(), 'migrations-'));
  try {
    await cp(fileURLToPath(new URL('../migrations', import.meta.url)), folder, { recursive: true });
    const path = join(folder, 'meta/_journal.json');
    const journal = JSON.parse(await readFile(path, 'utf8')) as { entries: { idx: number }[] };
    const entries = journal.entries.filter(({ idx }) => idx <= last);
    await writeFile(path, JSON.stringify({ ...journal, entries }));
    const db = drizzle(url);
    await migrate(db, { migrationsFolder: folder });
    await db.$client.end();
  } finally {
    await rm(folder, { recursive: true });
  }
}

it('0009 keeps what people follow already, and knows whose the items are', async () => {
  const old = await createEmptyTestDatabase(inject('databaseServerUrl'));
  await migrateUpTo(8, old.config.url);
  await old.query(`
    with owner as (insert into app.users (id, handle, display_name, age_confirmed, age_confirmed_at)
        values (gen_random_uuid(), 'the_owner', 'O', 18, now()) returning id),
      reader as (insert into app.users (id, handle, display_name, age_confirmed, age_confirmed_at)
        values (gen_random_uuid(), 'the_reader', 'R', 18, now()) returning id),
      seller as (insert into app.seller_accounts (owner_user_id) select id from owner returning id),
      box as (insert into app.sealed_products (sport, brand, year, name, box_type, search_words, source)
        values ('baseball', 'Topps', '2024', 'Chrome', 'hobby_box', '{}', 'test') returning id),
      item as (insert into app.items (seller_id, sealed_product_id, visibility)
        select seller.id, box.id, 'live' from seller, box returning id)
    insert into app.follows (user_id, item_id, item_title, low_price_cents, seller_id, told_until)
      select reader.id, item.id, 'A box', 500, null, null from reader, item
      union all select reader.id, null, null, null, seller.id, now() from reader, seller`);
  const read = () =>
    old.query(`select item_title, low_price_cents, item_id is null as is_seller,
        item_seller_id = (select id from app.seller_accounts) as has_seller
      from app.follows order by item_title`);
  await runMigrations(old.config);
  const kept = [
    { item_title: 'A box', low_price_cents: 500, is_seller: false, has_seller: true },
    { item_title: null, low_price_cents: null, is_seller: true, has_seller: null },
  ];
  expect(await read()).toEqual(kept);
  await old.query('delete from app.items');
  expect(await read()).toEqual(kept);
  await old.drop();
});
