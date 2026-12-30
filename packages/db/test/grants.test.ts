import { randomUUID } from 'node:crypto';

import { Client, type Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { applyGrants } from '../src/grants.ts';
import { createPool, findDatabaseProblems, runMigrations } from '../src/index.ts';
import { createTestDatabase, type TestDatabase } from '../src/testing.ts';

const ignore = { applicationName: 'test', onConnectionError: () => {} };

let database: TestDatabase;
let app: Pool;
beforeAll(async () => {
  database = await createTestDatabase(inject('databaseServerUrl'));
  // As at Supabase, where the owner of our tables may read the passwords too.
  await database.query(`create schema auth; create table auth.users (encrypted_password text)`);
  // The public roles of Supabase. Roles belong to the whole server, so another test may have made them.
  await database.query(`
    do $$ declare r text; begin
      foreach r in array array['anon', 'authenticated'] loop
        begin
          execute format('create role %I nologin', r);
        exception when duplicate_object or unique_violation then null; end;
      end loop;
    end $$`);
  app = createPool(database.config, ignore);
});
afterAll(async () => {
  await app.end();
  await database.drop();
});

const addUser = `insert into app.users (id, handle, display_name, age_confirmed, age_confirmed_at, is_admin)
  values (gen_random_uuid(), $1, 'A', 18, now(), $2)`;
const newHandle = () => `u_${randomUUID().slice(0, 8)}`;
const NOT_ALLOWED = { code: '42501' };

describe('app_service', () => {
  it.each([
    ['read a password', 'select * from auth.users'],
    ['change the history', `update app.audit_log set action = 'nothing'`],
    ['erase the history', 'delete from app.audit_log'],
    ['erase all of the history', 'truncate app.audit_log'],
    ['create a table', 'create table app.mine (id int)'],
    ['create a table in another schema', 'create table public.mine (id int)'],
    ['create a schema', 'create schema mine'],
    ['drop a table', 'drop table app.listings'],
    ['change a table', 'alter table app.users add column mine int'],
    ['take the guard of the admins away', 'drop trigger users_refuse_new_admin on app.users'],
    ['switch it off', 'alter table app.users disable trigger users_refuse_new_admin'],
    ['switch it off for itself', 'set session_replication_role = replica'],
    [
      'replace its function',
      'create or replace function app.refuse_new_admin() returns trigger language plpgsql as $$ begin return new; end $$',
    ],
    ['say that a migration has run', 'delete from drizzle.__drizzle_migrations'],
    ['create a role', 'create role mine'],
    ['run a program', `copy (select 1) to program 'true'`],
  ])('may not %s', async (_what, statement) => {
    await expect(app.query(statement)).rejects.toMatchObject(NOT_ALLOWED);
  });

  it('may not make an admin of just anybody, only take that right away and suspend one', async () => {
    const [person, admin] = [newHandle(), newHandle()];
    await expect(app.query(addUser, [person, true])).rejects.toMatchObject(NOT_ALLOWED);
    await app.query(addUser, [person, false]);
    const promote = 'update app.users set is_admin = true where handle = $1';
    await expect(app.query(promote, [person])).rejects.toMatchObject(NOT_ALLOWED);

    await database.query(addUser, [admin, true]); // a person at the database
    const change = (set: string) =>
      app.query(`update app.users set ${set} where handle = $1`, [admin]);
    await change(`status = 'suspended', is_admin = true`); // drizzle can name a column that stays
    await change('is_admin = false');
    // An admin can let somebody in again whom they have taken off, but nobody who is locked out (team.test.ts).
    await expect(change('is_admin = true')).rejects.toMatchObject(NOT_ALLOWED);
  });

  it('may add to the history and read it', async () => {
    const id = randomUUID();
    await app.query(
      `insert into app.audit_log (action, entity, entity_id) values ('test', 'item', $1)`,
      [id],
    );
    const { rowCount } = await app.query('select from app.audit_log where entity_id = $1', [id]);
    expect(rowCount).toBe(1);
    await app.query('grant delete on app.audit_log to app_service'); // only a warning, and no right
    await expect(app.query('delete from app.audit_log')).rejects.toMatchObject(NOT_ALLOWED);
  });

  it('may read, add, change and delete in every other table, also in those of the queues', async () => {
    const { rows } = await app.query<{ name: string; rights: boolean }>(`
      select format('%I.%I', schemaname, tablename) as name,
        has_table_privilege(format('%I.%I', schemaname, tablename), 'select')
        and has_table_privilege(format('%I.%I', schemaname, tablename), 'insert')
        and has_table_privilege(format('%I.%I', schemaname, tablename), 'update')
        and has_table_privilege(format('%I.%I', schemaname, tablename), 'delete') as rights
      from pg_tables where schemaname in ('app', 'pgboss')`);
    expect(rows.length).toBeGreaterThan(40);
    expect(rows.filter(({ rights }) => !rights)).toEqual([
      { name: 'app.audit_log', rights: false },
    ]);
  });
});

/** Who may do what, for everything in our schemas. Postgres leaves the field empty until somebody changes it. */
const allRights = () =>
  database.query(`
    select nspname as name, coalesce(nspacl, acldefault('n', nspowner))::text as rights from pg_namespace
      where nspname in ('app', 'pgboss', 'drizzle')
    union all select oid::regclass::text,
      coalesce(relacl, acldefault(case relkind when 'S' then 's' else 'r' end::"char", relowner))::text from pg_class
      where relnamespace in ('app'::regnamespace, 'pgboss'::regnamespace, 'drizzle'::regnamespace)
    order by 1`);

describe('each migration', () => {
  it('changes nothing the second time', async () => {
    const before = await allRights();
    await runMigrations(database.owner);
    expect(await allRights()).toEqual(before);
  });

  it('gives the app its rights on a table that is new', async () => {
    await database.query('create table app.later (id int); create table pgboss.later (id int)');
    await expect(app.query('select from app.later')).rejects.toMatchObject(NOT_ALLOWED);
    await runMigrations(database.owner);
    for (const table of ['app.later', 'pgboss.later']) {
      await app.query(`insert into ${table} values (1)`);
      await app.query(`update ${table} set id = 2`);
      expect((await app.query(`delete from ${table} returning id`)).rows).toEqual([{ id: 2 }]);
    }
    await database.query('drop table app.later, pgboss.later');
  });

  it('protects the history again after somebody has opened it', async () => {
    await database.query('grant all on app.audit_log to app_service');
    await runMigrations(database.owner);
    await expect(app.query('delete from app.audit_log')).rejects.toMatchObject(NOT_ALLOWED);
  });

  it('takes everything from the public key', async () => {
    const all = 'in schema app, pgboss, drizzle to anon, authenticated';
    await database.query(`
      grant all on schema app, pgboss, drizzle to anon, authenticated;
      grant all on all tables ${all};
      grant all on all sequences ${all}`);
    const open = async () =>
      (await allRights()).filter(({ rights }) => /anon|authenticated/.test(String(rights)));
    expect(await open()).toContainEqual(
      expect.objectContaining({ name: 'drizzle.__drizzle_migrations_id_seq' }),
    );
    await runMigrations(database.owner);
    expect(await open()).toEqual([]);
  });

  it('never opens the history on the way, while the app before it is running', async () => {
    const client = new Client({ connectionString: database.owner.url });
    await client.connect();
    let isOver = false;
    const migrating = (async () => {
      for (let i = 0; i < 100; i += 1) await applyGrants(client);
    })().finally(() => (isOver = true));
    while (!isOver) {
      const tries = Array.from({ length: 4 }, () => app.query('delete from app.audit_log'));
      const outcomes = (await Promise.allSettled(tries)).map(({ status }) => status);
      expect(outcomes).not.toContain('fulfilled');
    }
    await migrating;
    await client.end();
  });

  it('can run in many databases of one server at the same moment', async () => {
    const make = () => createTestDatabase(inject('databaseServerUrl'));
    const all = await Promise.all(Array.from({ length: 8 }, make));
    for (const one of all) {
      const pool = createPool(one.config, ignore);
      expect((await pool.query('select from app.users')).rowCount).toBe(0);
      await pool.end();
      await one.drop();
    }
  });
});

describe('findDatabaseProblems', () => {
  it('finds nothing as app_service', async () => {
    expect(await findDatabaseProblems(app)).toEqual([]);
  });

  it('says what the owner could do', async () => {
    const pool = createPool(database.owner, ignore);
    expect(await findDatabaseProblems(pool)).toEqual([
      'the app owns its tables',
      'the app can change its history',
    ]);
    await pool.end();
  });

  it.each(['anon', 'authenticated'])(
    'says when %s can read, until the next migration',
    async (role) => {
      await database.query(`grant select on app.users to ${role}`);
      expect(await findDatabaseProblems(app)).toEqual([]); // the schema is still closed
      await database.query(`grant usage on schema app to ${role}`);
      expect(await findDatabaseProblems(app)).toEqual(['the public key can read our tables']);
      await runMigrations(database.owner);
      expect(await findDatabaseProblems(app)).toEqual([]);
    },
  );

  it('says it for a single column too', async () => {
    await database.query(
      `grant usage on schema app to anon; grant select (email) on app.users to anon`,
    );
    expect(await findDatabaseProblems(app)).toEqual(['the public key can read our tables']);
    await runMigrations(database.owner);
    expect(await findDatabaseProblems(app)).toEqual([]);
  });
});

it('works the same for somebody who really signs in, and cannot become the owner', async () => {
  // A person gives app_service a password on a server of ours. Here somebody else gets one, who is app_service from
  // the first moment on, because every database on this server shares the one role.
  const [name, password] = [`test_${randomUUID().slice(0, 8)}`, randomUUID()];
  await database.query(`create role ${name} login password '${password}' in role app_service;
    alter role ${name} set role = app_service`);
  const url = new URL(database.owner.url);
  url.username = name;
  url.password = password;
  const client = new Client({ connectionString: url.href });
  await client.connect();
  try {
    const { rows } = await client.query('select current_user, session_user');
    expect(rows).toEqual([{ current_user: 'app_service', session_user: name }]);
    await client.query('select from app.users');
    for (const statement of [
      'set role postgres',
      'select from auth.users',
      'delete from app.audit_log',
    ]) {
      await expect(client.query(statement)).rejects.toMatchObject(NOT_ALLOWED);
    }
  } finally {
    await client.end();
    await database.query(`drop role ${name}`);
  }
});
