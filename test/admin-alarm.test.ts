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
  api = await startTestApi(inject('databaseServerUrl'));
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
  const [other, person, reporter] = [
    await api.addPerson({}, { isAdmin: true }),
    await api.addPerson(),
    await api.addPerson(),
  ];
  const decide = async (about: Person) => {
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
    return codeOf(await api.call(admin, 'POST', `/v1/admin/reports/${report?.id}/decision`, body));
  };
  expect(await decide(person)).toBe('200');
  expect(codeOf(await suspend(await api.addPerson()))).toBe('200');
  expect(codes()).toEqual([]);
  expect(await decide(other)).toBe('200');
  expect(await decide(other)).toBe('200');
  expect(codes()).toEqual(['admin_suspended']);
});

it('no alarm for a suspension that was refused or not saved', async () => {
  const other = await api.addPerson({}, { isAdmin: true });
  await api.db.update(users).set({ status: 'suspended' }).where(eq(users.id, admin.id));
  expect(codeOf(await suspend(other))).toBe('403 account_suspended');
  expect(codes()).toEqual([]);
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
    expect(codes()).toEqual(method === 'GET' ? [] : ['adminActions.61']);
  });
});
