import { randomUUID } from 'node:crypto';

import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { createPool } from '../src/index.ts';
import { createTestDatabase, type TestDatabase } from '../src/testing.ts';

// What the database itself lets the app do with the rights of an admin, whatever its code says.

const ignore = { applicationName: 'test', onConnectionError: () => {} };
const NOT_ALLOWED = { code: '42501' };

let database: TestDatabase;
let app: Pool;
beforeAll(async () => {
  database = await createTestDatabase(inject('databaseServerUrl'));
  app = createPool(database.config, ignore);
});
afterAll(async () => {
  await app.end();
  await database.drop();
});

const EMAIL = 'pat@dealt.example';
async function addUser(values: { email?: string; isAdmin?: boolean; status?: string } = {}) {
  const id = randomUUID();
  await database.query(
    `insert into app.users (id, handle, display_name, age_confirmed, age_confirmed_at, email, is_admin, status)
      values ($1, $2, 'A', 18, now(), $3, $4, $5)`,
    [
      id,
      `u_${id.slice(0, 8)}`,
      values.email ?? EMAIL,
      values.isAdmin ?? false,
      values.status ?? 'active',
    ],
  );
  return id;
}
const promote = (id: string) =>
  app.query('update app.users set is_admin = true where id = $1', [id]);
const read = async (id: string) => {
  const [row] = await database.query(
    'select is_admin as "isAdmin", admin_revoked_at as "revokedAt" from app.users where id = $1',
    [id],
  );
  return row;
};

it('gives nobody the rights where Supabase Auth has no tables', async () => {
  await expect(promote(await addUser())).rejects.toMatchObject(NOT_ALLOWED);
  expect(
    (await app.query('select app.has_second_step($1) as has', [await addUser()])).rows,
  ).toEqual([{ has: false }]);
});

it('goes on when Supabase has changed its tables, and then gives nobody the rights', async () => {
  await database.query(`create schema auth; create table auth.identities (user_id uuid);
    create table auth.mfa_factors (user_id uuid)`);
  const [id, admin] = [await addUser(), await addUser({ isAdmin: true })];
  await expect(promote(id)).rejects.toMatchObject(NOT_ALLOWED);
  const { rows } = await app.query('select app.has_second_step($1) as has', [admin]);
  expect(rows).toEqual([{ has: false }]);
  await app.query('update app.users set is_admin = false where id = $1', [admin]); // somebody can still be taken off
  await database.query('drop schema auth cascade');
});

describe('next to Supabase Auth', () => {
  beforeAll(() =>
    // As they are there, with what we read of them.
    database.query(`
      create schema auth;
      create type auth.factor_status as enum ('unverified', 'verified');
      create type auth.factor_type as enum ('totp', 'webauthn', 'phone');
      create table auth.identities (user_id uuid not null, provider text not null, identity_data jsonb not null);
      create table auth.mfa_factors (user_id uuid not null, factor_type auth.factor_type not null,
        status auth.factor_status not null)`),
  );
  /** What Microsoft says about the domain of the address. */
  const VOUCHED = { custom_claims: { xms_edov: true } };
  const addIdentity = (id: string, provider = 'azure', email = EMAIL, said: object = VOUCHED) =>
    database.query('insert into auth.identities values ($1, $2, $3)', [
      id,
      provider,
      { email, ...said },
    ]);

  it.each([true, 1, 'true', '1'])(
    'gives them to somebody whom Microsoft has named with the same address, and stands up for it with %j',
    async (vouched) => {
      const id = await addUser();
      const said = { custom_claims: { xms_edov: vouched } };
      await addIdentity(id, 'azure', 'Pat@Dealt.Example', said);
      await promote(id);
      expect(await read(id)).toEqual({ isAdmin: true, revokedAt: null });
    },
  );

  it.each([
    {},
    { custom_claims: null },
    { custom_claims: 'xms_edov' },
    { custom_claims: { tid: 'a-directory' } }, // where step 4 of the RUNBOOK is missing
    { xms_edov: true },
    ...[null, false, 0, 'false', '0', '', [true], {}].map((xms_edov) => ({
      custom_claims: { xms_edov },
    })),
  ])('does not give them when Microsoft does not stand up for the address: %j', async (said) => {
    const id = await addUser();
    await addIdentity(id, 'azure', EMAIL, said);
    await expect(promote(id)).rejects.toMatchObject(NOT_ALLOWED);
  });

  it.each([
    ['nobody', () => addUser()],
    [
      'somebody who came with a code',
      async () => {
        const id = await addUser();
        await addIdentity(id, 'email');
        return id;
      },
    ],
    [
      'somebody whom Microsoft knows by another address',
      async () => {
        const id = await addUser();
        await addIdentity(id, 'azure', 'pat@example.com');
        return id;
      },
    ],
    [
      'somebody without an address',
      async () => {
        const id = await addUser();
        await addIdentity(id);
        await database.query('update app.users set email = null where id = $1', [id]);
        return id;
      },
    ],
    [
      'somebody who is locked out',
      async () => {
        const id = await addUser({ status: 'suspended' });
        await addIdentity(id);
        return id;
      },
    ],
  ])('does not give them to %s', async (_who, add) => {
    const id = await add();
    await expect(promote(id)).rejects.toMatchObject(NOT_ALLOWED);
    expect(await read(id)).toEqual({ isAdmin: false, revokedAt: null });
  });

  it('does not let the app add somebody who has them from the start', async () => {
    const id = randomUUID();
    await addIdentity(id);
    await expect(
      app.query(
        `insert into app.users (id, handle, display_name, age_confirmed, age_confirmed_at, email, is_admin)
          values ($1, $2, 'A', 18, now(), $3, true)`,
        [id, `u_${id.slice(0, 8)}`, EMAIL],
      ),
    ).rejects.toMatchObject(NOT_ALLOWED);
  });

  it('keeps when they ended, whoever has ended them, and forgets it when they are back', async () => {
    for (const by of [app, { query: database.query }]) {
      const id = await addUser({ isAdmin: true });
      await by.query('update app.users set is_admin = false where id = $1', [id]);
      expect(await read(id)).toEqual({ isAdmin: false, revokedAt: expect.any(Date) as Date });
      await by.query('update app.users set is_admin = true where id = $1', [id]);
      expect(await read(id)).toEqual({ isAdmin: true, revokedAt: null });
    }
  });

  it('does not let the app say that somebody had them, or that they never ended', async () => {
    const [stranger, former] = [await addUser(), await addUser({ isAdmin: true })];
    await expect(
      app.query('update app.users set admin_revoked_at = now() where id = $1', [stranger]),
    ).rejects.toMatchObject(NOT_ALLOWED);
    await app.query('update app.users set is_admin = false where id = $1', [former]);
    await expect(
      app.query('update app.users set admin_revoked_at = null where id = $1', [former]),
    ).rejects.toMatchObject(NOT_ALLOWED);
    await app.query(`update app.users set display_name = 'B' where id = $1`, [former]); // everything else goes on
    await expect(
      app.query(`insert into app.users (id, handle, display_name, age_confirmed, age_confirmed_at, admin_revoked_at)
        values (gen_random_uuid(), 'was_never_one', 'A', 18, now(), now())`),
    ).rejects.toMatchObject(NOT_ALLOWED);
    // A person at the database may.
    await database.query('update app.users set admin_revoked_at = null where id = $1', [former]);
  });

  it('knows whose second step is set up, and tells the app nothing else of it', async () => {
    const [ready, half, other] = [randomUUID(), randomUUID(), randomUUID()];
    await database.query(
      `insert into auth.mfa_factors values ($1, 'totp', 'verified'), ($1, 'totp', 'unverified'),
        ($2, 'totp', 'unverified'), ($3, 'webauthn', 'verified')`,
      [ready, half, other],
    );
    const { rows } = await app.query<{ has: boolean }>(
      'select app.has_second_step(id) as has from unnest($1::uuid[]) id',
      [[ready, half, other, randomUUID()]],
    );
    expect(rows.map(({ has }) => has)).toEqual([true, false, false, false]);
    for (const table of ['identities', 'mfa_factors']) {
      await expect(app.query(`select from auth.${table}`)).rejects.toMatchObject(NOT_ALLOWED);
    }
  });

  it('is not led to tables of the same name that somebody else has made', async () => {
    const id = await addUser();
    const client = await app.connect();
    try {
      await client.query(
        'create temp table identities (user_id uuid, provider text, identity_data jsonb)',
      );
      await client.query('insert into identities values ($1, $2, $3)', [
        id,
        'azure',
        { email: EMAIL, ...VOUCHED },
      ]);
      await client.query('set search_path = pg_temp, app');
      await expect(
        client.query('update app.users set is_admin = true where id = $1', [id]),
      ).rejects.toMatchObject(NOT_ALLOWED);
    } finally {
      client.release(true);
    }
  });
});
