import { readFile } from 'node:fs/promises';

import { auditLog, reports, users } from '@app/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';

import { ROUTES } from '../apps/api/test/permission-routes.ts';
import { createScene, prepare, removeAll } from '../apps/api/test/permission-table.ts';
import { type Person, startTestApi, type TestApi } from '../apps/api/test/test-api.ts';
import { codeOf, times } from '../apps/api/test/test-deals.ts';
import { findReports } from '../apps/worker/src/reports.ts';
import { type QuickWorker, startQuickWorker } from './quick-worker.ts';

// Somebody has taken over the account of an admin, and uses the real routes. A person has to hear of it.

let api: TestApi;
let worker: QuickWorker;
let admin: Person;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'), { withTestWorld: true });
  worker = await startQuickWorker(api);
});
beforeEach(async () => {
  await removeAll(api);
  api.reportError.mockClear();
  admin = await api.addPerson({}, { isAdmin: true });
});
afterAll(async () => {
  await worker.stop();
  await api.close();
});

const WORDS = { reason: 'scam', note: 'You have sold fakes' };
const suspend = (who: Person, by = admin) =>
  api.call(by, 'PATCH', `/v1/admin/users/${who.handle}`, { status: 'suspended', ...WORDS });
/** Somebody has reported them, and that ends with a suspension. */
const suspendByCase = async (about: Person) => {
  const reporter = await api.addPerson();
  const [report] = await api.db
    .insert(reports)
    .values({
      reporterId: reporter.id,
      subject: 'person',
      subjectId: about.id,
      reportedUserId: about.id,
      reason: 'scam',
    })
    .returning({ id: reports.id });
  const body = { reportIds: [report?.id], decision: 'suspend', ...WORDS };
  return api.call(admin, 'POST', `/v1/admin/reports/${report?.id}/decision`, body);
};
/** The job of the hour, and never at the hour of its daily alarm. */
const watch = () =>
  findReports(
    { pool: worker.pool, reportError: api.reportError },
    new Date('2026-12-26T03:17:00Z'),
  );
const codes = () =>
  api.reportError.mock.calls.map(([error]) => (error as { code?: string }).code ?? String(error));

it('when one admin suspends the other one, there is one alarm at once, without a name', async () => {
  const other = await api.addPerson({}, { isAdmin: true, displayName: 'Hidden Admin' });
  expect(codeOf(await suspend(other))).toBe('200');
  expect(codeOf(await suspend(other))).toBe('200'); // they are locked out already
  expect(codes()).toEqual(['admin_suspended']);
  const [error, context] = api.reportError.mock.calls[0] ?? [];
  expect(error).toMatchObject({ name: 'AdminAlarm' });
  expect(Object.keys(context ?? {})).toEqual(['requestId']);
  const all = JSON.stringify([error, context]) + String(error);
  for (const secret of [other.id, other.handle, admin.id, admin.handle, 'Hidden', WORDS.note]) {
    expect(all).not.toContain(secret);
  }
});

it('the same when the admin was reported, and none for anyone else', async () => {
  const [other, person] = [await api.addPerson({}, { isAdmin: true }), await api.addPerson()];
  expect(codeOf(await suspendByCase(person))).toBe('200');
  expect(codeOf(await suspend(await api.addPerson()))).toBe('200');
  expect(codes()).toEqual([]);
  expect(codeOf(await suspendByCase(other))).toBe('200');
  expect(codeOf(await suspendByCase(other))).toBe('200');
  expect(codes()).toEqual(['admin_suspended']);
});

it('no alarm for a suspension that was refused', async () => {
  const other = await api.addPerson({}, { isAdmin: true });
  await api.db.update(users).set({ status: 'suspended' }).where(eq(users.id, admin.id));
  expect(codeOf(await suspend(other))).toBe('403 account_suspended');
  expect(codes()).toEqual([]);
});

it.each([
  ['by hand', (who: Person) => suspend(who)],
  ['with a case', suspendByCase],
])('no alarm for a suspension that was not saved: %s', async (_, lockOut) => {
  const other = await api.addPerson({}, { isAdmin: true });
  // Everything works until the very last moment, when the database says no.
  await api.database.query(`
    create function app.say_no() returns trigger language plpgsql as $$ begin raise 'no'; end $$;
    create constraint trigger say_no after update on app.users
      deferrable initially deferred for each row execute function app.say_no()`);
  try {
    expect((await lockOut(other)).statusCode).toBe(500);
  } finally {
    await api.database.query('drop function app.say_no cascade');
  }
  expect(codes()).not.toContain('admin_suspended');
  const [row] = await api.db.select().from(users).where(eq(users.id, other.id));
  expect(row?.status).toBe('active');
});

it('the sixth suspension in an hour is one more alarm', async () => {
  const people = await times(5, () => api.addPerson());
  for (const person of people) expect(codeOf(await suspend(person))).toBe('200');
  await watch();
  expect(codes()).toEqual([]);
  const other = await api.addPerson({}, { isAdmin: true });
  await suspend(other);
  await watch();
  expect(codes()).toEqual(['admin_suspended', 'suspensions.6']);
});

it('a person at the database locks the thief out and lets the other admin in with the SQL of the RUNBOOK', async () => {
  const [other, seller] = [await api.addPerson({}, { isAdmin: true }), await api.addPerson()];
  for (const person of [other, seller]) expect(codeOf(await suspend(person))).toBe('200');
  // These two tables belong to Supabase. That it signs people out then was tried on the real server.
  await api.database.query(`create schema auth;
    create table auth.sessions as select id as user_id from app.users;
    create table auth.mfa_factors as select id as user_id from app.users`);
  const runbook = await readFile(new URL('../docs/RUNBOOK.md', import.meta.url), 'utf8');
  const [, page = ''] = runbook.split('\n## An admin account was taken over\n');
  const [look = '', lockOut = '', letIn = ''] = [
    ...(page.split('\n## ')[0] ?? '').matchAll(/```sql\n(.*?)```/gs),
  ].map(([, sql = '']) =>
    sql.replaceAll('<admin id>', admin.id).replaceAll('<other admin id>', other.id),
  );
  const seen = await api.database.query(look);
  expect(new Set(seen.map((row) => row['admin']))).toEqual(new Set([admin.handle]));
  const isSuspension = (row: Record<string, unknown>) => row['action'] === 'user.status_changed';
  expect(seen.filter(isSuspension).map((row) => row['about'])).toEqual([
    seller.handle,
    other.handle,
  ]);

  await api.database.query(lockOut);
  expect((await api.database.query(look)).length).toBe(seen.length); // it is needed again afterwards
  expect(codeOf(await suspend(await api.addPerson()))).toBe('403 account_suspended');
  for (const table of ['sessions', 'mfa_factors']) {
    const left = await api.database.query(`select user_id from auth.${table}`);
    expect(left).toHaveLength(2);
    expect(left).not.toContainEqual({ user_id: admin.id });
  }
  await api.database.query(letIn);
  const url = `/v1/admin/users/${seller.handle}`;
  expect(codeOf(await api.call(other, 'PATCH', url, { status: 'active' }))).toBe('200');
  expect((await api.call(other, 'GET', '/v1/me/notices')).json()).toMatchObject({
    notices: [{ kind: 'suspended', outcome: { kept: false } }],
  });
  // Nothing of it is gone from the history, and what the person did is in there too.
  const actions = (await api.db.select().from(auditLog)).map(({ action, actorId }) =>
    actorId === null ? `${action} at the database` : action,
  );
  expect(actions).toEqual(
    expect.arrayContaining([
      'user.status_changed',
      'user.admin_revoked at the database',
      'user.status_changed at the database',
    ]),
  );
});

describe('what counts as one thing that an admin did', () => {
  const adminRoutes = Object.entries(ROUTES).filter(([operation]) =>
    operation.includes(' /v1/admin/'),
  );

  it.each(adminRoutes)('%s', async (operation, route) => {
    const at = (minutes: number) => new Date(Date.now() - minutes * 30_000);
    const earlier = { actorId: admin.id, action: 'report.decided', entity: 'report' };
    await api.db.insert(auditLog).values(
      Array.from({ length: 60 }, (_, index) => ({
        ...earlier,
        entityId: admin.id,
        createdAt: at(index + 2),
        updatedAt: at(index + 2),
      })),
    );
    const { method, url, body } = await prepare(await createScene(api), operation, route, admin);
    expect((await api.call(admin, method, url, body)).statusCode).toBeLessThan(300);
    await watch();
    // A search only looks too. It is a POST, so that what somebody searches stands in no address (D70).
    // And whoever starts to test does nothing to anybody real (D73).
    const isLook =
      method === 'GET' || operation.endsWith('/search') || operation === 'POST /v1/admin/testing';
    const atOnce = operation.startsWith('DELETE /v1/admin/team/') ? ['admin_taken_off'] : [];
    expect(codes()).toEqual(isLook ? [] : [...atOnce, 'adminActions.61']);
  });
});
