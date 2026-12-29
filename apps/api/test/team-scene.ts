import { randomUUID } from 'node:crypto';

import type { users } from '@app/db';
import type { FakeAuthUser } from '@app/providers/testing';

import type { Person, TestApi } from './test-api.ts';

/** Never a real one. */
export const DOMAIN = 'dealt.example';

/** What the database reads of Supabase Auth, whose tables are next to ours there (migration 0021). */
export const addAuthTables = (api: TestApi) =>
  api.database.query(`
    create schema auth;
    create table auth.identities (user_id uuid, provider text, identity_data jsonb);
    create table auth.mfa_factors (user_id uuid, factor_type text, status text)`);

export const addSecondStep = (api: TestApi, { id }: { id: string }) =>
  api.database.query(`insert into auth.mfa_factors values ($1, 'totp', 'verified')`, [id]);

/** Somebody with an account who has just signed in with Microsoft, and has typed the code of their app. */
export async function addColleague(
  api: TestApi,
  auth: Partial<FakeAuthUser> = {},
  account: Partial<typeof users.$inferInsert> = {},
): Promise<Person> {
  const email = auth.email === undefined ? `${randomUUID().slice(0, 8)}@${DOMAIN}` : auth.email;
  const person = await api.addPerson(
    { microsoft: email, hasSecondFactor: true, ...auth, email },
    account,
  );
  if (person.microsoft !== null) {
    await api.database.query('insert into auth.identities values ($1, $2, $3)', [
      person.id,
      'azure',
      { email: person.microsoft, custom_claims: { xms_edov: person.vouched } },
    ]);
  }
  return person;
}

/** An admin whose second step is set up and typed. */
export async function addAdmin(
  api: TestApi,
  account: Partial<typeof users.$inferInsert> = {},
): Promise<Person> {
  const admin = await api.addPerson({ hasSecondFactor: true }, { ...account, isAdmin: true });
  await addSecondStep(api, admin);
  return admin;
}
