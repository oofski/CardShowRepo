import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';

import { createPool, createSchemaCheck, isDatabaseBusy, runMigrations } from '../src/index.ts';
import { createEmptyTestDatabase, createTestDatabase, type TestDatabase } from '../src/testing.ts';

let database: TestDatabase;

beforeAll(async () => {
  database = await createEmptyTestDatabase(inject('databaseServerUrl'));
});
afterAll(async () => {
  await database.drop();
});

it('can be started by several processes at the same time, and again later', async () => {
  await Promise.all(Array.from({ length: 6 }, () => runMigrations(database.owner)));
  await runMigrations(database.owner);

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
  await expect(runMigrations(upgraded.owner)).rejects.toThrow(
    /does not match a pg-boss migration|refused to build/,
  );
  // Also on the next run, which finds the same build.
  await expect(runMigrations(upgraded.owner)).rejects.toThrow('refused to build');
  await upgraded.drop();
});

it('puts nothing in the public schema, which Supabase serves to the internet', async () => {
  await runMigrations(database.owner);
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
  await migrateUpTo(8, old.owner.url);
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
  await runMigrations(old.owner);
  const kept = [
    { item_title: 'A box', low_price_cents: 500, is_seller: false, has_seller: true },
    { item_title: null, low_price_cents: null, is_seller: true, has_seller: null },
  ];
  expect(await read()).toEqual(kept);
  await old.query('delete from app.items');
  expect(await read()).toEqual(kept);
  await old.drop();
});

it('0012 knows who waits for a teaser, and takes the lonely "#" out of the names that are kept', async () => {
  const old = await createEmptyTestDatabase(inject('databaseServerUrl'));
  await migrateUpTo(11, old.owner.url);
  await old.query(`
    with owner as (insert into app.users (id, handle, display_name, age_confirmed, age_confirmed_at)
        values (gen_random_uuid(), 'the_owner', 'O', 18, now()) returning id),
      reader as (insert into app.users (id, handle, display_name, age_confirmed, age_confirmed_at)
        values (gen_random_uuid(), 'the_reader', 'R', 18, now()) returning id),
      seller as (insert into app.seller_accounts (owner_user_id) select id from owner returning id),
      box as (insert into app.sealed_products (sport, brand, year, name, box_type, search_words, source)
        values ('baseball', 'Topps', '2024', 'Chrome', 'hobby_box', '{}', 'test') returning id),
      item as (insert into app.items (id, seller_id, sealed_product_id, visibility)
        select gen_random_uuid(), seller.id, box.id, one from seller, box, unnest(array['live', 'teaser']) one
        returning id, seller_id, visibility),
      name as (select unnest(array['2024 Topps #1 A', '2024 Topps # B']) as name),
      bid as (insert into app.bids
          (buyer_id, sealed_product_id, title, amount_cents, is_anonymous, payment_method_ref, status, ended_at, expires_at)
        select owner.id, box.id, name, 100, true, 'pm', 'accepted', now(), now() from owner, box, name),
      offer as (insert into app.offers
          (item_id, seller_id, buyer_id, made_by, item_title, channel, amount_cents, status, expires_at)
        select item.id, seller_id, owner.id, 'buyer', name, 'booth', 100, 'withdrawn', now() from owner, item, name
        where visibility = 'live'),
      thread as (insert into app.threads (seller_id, buyer_id, about)
        select seller.id, owner.id, name from owner, seller, name),
      notice as (insert into app.notices (user_id, kind, reason, note, about, made_by)
        select owner.id, 'item_removed', 'fake', 'Why', name, owner.id from owner, name)
    insert into app.follows (user_id, item_id, item_seller_id, item_title, low_price_cents)
      select owner.id, item.id, seller_id, '2024 Topps # B', null from owner, item
      union all
      -- Of an item that was for sale before: this person has seen a price.
      select reader.id, item.id, seller_id, '2024 Topps #1 A', 500 from reader, item where visibility = 'teaser'`);
  await runMigrations(old.owner);
  expect(
    await old.query(`select visibility, low_price_cents, known_as_teaser
      from app.follows join app.items on items.id = item_id order by 1, 2`),
  ).toEqual([
    { visibility: 'live', low_price_cents: null, known_as_teaser: false },
    { visibility: 'teaser', low_price_cents: 500, known_as_teaser: false },
    { visibility: 'teaser', low_price_cents: null, known_as_teaser: true },
  ]);
  for (const [table, name] of [
    ['bids', 'title'],
    ['follows', 'item_title'],
    ['notices', 'about'],
    ['offers', 'item_title'],
    ['threads', 'about'],
  ]) {
    const rows = await old.query(`select distinct ${name} as name from app.${table} order by 1`);
    expect([table, ...rows.map((row) => row['name'])]).toEqual([
      table,
      '2024 Topps #1 A',
      '2024 Topps B',
    ]);
  }
  await old.drop();
});

it('0023 knows what an item cost at first, but only where nobody has had news of another price', async () => {
  const old = await createEmptyTestDatabase(inject('databaseServerUrl'));
  await migrateUpTo(22, old.owner.url);
  await old.query(`
    with owner as (insert into app.users (id, handle, display_name, age_confirmed, age_confirmed_at)
        values (gen_random_uuid(), 'the_owner', 'O', 18, now()) returning id),
      seller as (insert into app.seller_accounts (owner_user_id) select id from owner returning id)
    insert into app.follows (user_id, item_id, item_seller_id, item_title, low_price_cents, updated_at)
      select owner.id, gen_random_uuid(), seller.id, title, cents, now() + later from owner, seller, (values
        ('as it was', 500, interval '0'), ('Ask me', null, interval '0'), ('cheaper since', 400, interval '1 day')
      ) one (title, cents, later);
    insert into app.follows (user_id, seller_id, told_until)
      select u.id, a.id, now() from app.users u, app.seller_accounts a`);
  await runMigrations(old.owner);
  expect(
    await old.query('select item_title, first_price_cents from app.follows order by item_title'),
  ).toEqual([
    { item_title: 'as it was', first_price_cents: 500 },
    { item_title: 'Ask me', first_price_cents: null },
    { item_title: 'cheaper since', first_price_cents: null },
    { item_title: null, first_price_cents: null },
  ]);
  await old.drop();
});

it('0021 remembers who was taken off the team before', async () => {
  const old = await createEmptyTestDatabase(inject('databaseServerUrl'));
  await migrateUpTo(20, old.owner.url);
  await old.query(`
    insert into app.users (id, handle, display_name, age_confirmed, age_confirmed_at, is_admin)
      select gen_random_uuid(), handle, 'A', 18, now(), handle in ('an_admin', 'back_again')
      from unnest(array['an_admin', 'back_again', 'taken_off', 'nobody_special']) handle;
    insert into app.audit_log (action, entity, entity_id, created_at)
      select 'user.admin_revoked', 'user', id, day::timestamptz from app.users, unnest(array['2026-12-01', '2026-12-05']) day
      where handle in ('back_again', 'taken_off')`);
  await runMigrations(old.owner);
  expect(
    await old.query('select handle, admin_revoked_at as at from app.users order by handle'),
  ).toEqual([
    { handle: 'an_admin', at: null },
    { handle: 'back_again', at: null },
    { handle: 'nobody_special', at: null },
    { handle: 'taken_off', at: new Date('2026-12-05T00:00:00Z') },
  ]);
  await old.drop();
});

describe('createSchemaCheck', () => {
  let young: TestDatabase;
  let pool: Pool;
  beforeAll(async () => {
    young = await createEmptyTestDatabase(inject('databaseServerUrl'));
    pool = createPool(young.config, { applicationName: 'test', onConnectionError: () => {} });
  });
  afterAll(async () => {
    await pool.end();
    await young.drop();
  });

  it('is false until every migration is there, and then true without asking again', async () => {
    const isThere = createSchemaCheck(pool);
    expect(await isThere()).toBe(false);
    await migrateUpTo(8, young.owner.url);
    expect(await isThere()).toBe(false); // nor has the app its rights yet
    await young.query('grant usage on schema drizzle to app_service');
    await young.query('grant select on drizzle.__drizzle_migrations to app_service');
    expect(await isThere()).toBe(false);
    await runMigrations(young.owner);
    expect(await isThere()).toBe(true);
    const asked = vi.spyOn(pool, 'query');
    expect(await isThere()).toBe(true);
    expect(asked).not.toHaveBeenCalled();
    asked.mockRestore();
  });

  it('is true for the version before too, so that it can come back', async () => {
    await young.query(`update drizzle.__drizzle_migrations set created_at = created_at + 1
      where created_at = (select max(created_at) from drizzle.__drizzle_migrations)`);
    expect(await createSchemaCheck(pool)()).toBe(true);
  });

  it('is false for tables that came back from a backup without their rights', async () => {
    await young.query('revoke all on schema drizzle from app_service');
    expect(await createSchemaCheck(pool)()).toBe(false);
    await runMigrations(young.owner);
    expect(await createSchemaCheck(pool)()).toBe(true);
  });

  it('says nothing about the tables when the database is away', async () => {
    const config = { url: 'postgres://user@127.0.0.1:1/app', tls: false, poolMax: 1 } as const;
    const nobody = createPool(config, { applicationName: 'test', onConnectionError: () => {} });
    const failure: unknown = await createSchemaCheck(nobody)().catch((error: unknown) => error);
    expect(isDatabaseBusy(failure)).toBe(true);
    await nobody.end();
  });
});
