import { pushDevices, users } from '@app/db';
import type { FakeAuthUser } from '@app/providers/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';

import { startTestApi, type TestApi } from './test-api.ts';

let api: TestApi;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'), { adminsNeedSecondFactor: true });
});
afterAll(() => api.close());

type Ask = [method: 'GET' | 'POST' | 'PATCH', url: string, body?: object];
const ask = async (token: string, ...[method, url, body]: Ask) => {
  const headers = { authorization: `Bearer ${token}` };
  const answer = await api.app.inject({ method, url, headers, ...(body && { payload: body }) });
  return answer.statusCode;
};
const signOut = (token: string) => ask(token, 'POST', '/v1/me/sign-out');
const readMe = (token: string) => ask(token, 'GET', '/v1/me');

/** A phone that somebody has signed in on so many minutes ago. Its app renews the token again and again. */
function addPhone(who: FakeAuthUser, minutesAgo = 0) {
  const claims = api.auth.claimsFor(who);
  const now = () => Math.floor(Date.now() / 1_000);
  const amr = [{ method: 'otp', timestamp: now() - minutesAgo * 60 }];
  return (tokenMinutesAgo = 0) =>
    api.auth.sign({ ...claims, amr, iat: now() - tokenMinutesAgo * 60 });
}

it('ends every other phone with its next request, whatever it asks for', async () => {
  const [seller, other] = [await api.addPerson(), await api.addPerson()];
  await api.addSeller(seller);
  const lost = await addPhone(seller, 5 * 24 * 60)(20);
  const mine = await addPhone(seller, 60)(5);
  const asks: Ask[] = [
    ['GET', '/v1/me'],
    ['GET', '/v1/items'],
    ['GET', '/v1/deals?tab=pending'],
    ['PATCH', '/v1/me', { displayName: 'Lost' }],
  ];
  const askAll = () => Promise.all(asks.map((one) => ask(lost, ...one)));
  expect(await askAll()).toEqual([200, 200, 200, 200]);
  expect(await signOut(mine)).toBe(204);
  expect(await askAll()).toEqual([401, 401, 401, 401]);
  expect(await readMe(mine)).toBe(401);
  expect(await ask(lost, 'GET', '/v1/listings')).toBe(200); // what everybody may see
  expect(await readMe(await addPhone(other, 60)())).toBe(200);
});

it('lets in whoever signs in again in the same second, and nobody who was in before', async () => {
  const person = await api.addPerson();
  const before = await addPhone(person)();
  expect(await signOut(await addPhone(person)())).toBe(204);
  const after = await addPhone(person)();
  expect(before.split('.')[1]).not.toBe(after.split('.')[1]);
  expect([await readMe(before), await readMe(after)]).toEqual([401, 200]);
});

it('counts for the sign-in and not for the token: a new token for an old one opens nothing', async () => {
  const person = await api.addPerson();
  const lost = addPhone(person, 60);
  expect(await signOut(await addPhone(person)())).toBe(204);
  // As if the sign-in server had forgotten to end it. In an hour from now nobody asks it any more.
  await api.db
    .update(users)
    .set({ signedOutAt: new Date(Date.now() - 30 * 60_000) })
    .where(eq(users.id, person.id));
  const asked = api.auth.requests['/user'] ?? 0;
  expect(await readMe(await lost())).toBe(401);
  expect(await readMe(await addPhone(person)())).toBe(200);
  expect(api.auth.requests['/user'] ?? 0).toBe(asked);
});

it('says that it did not work when the sign-in server does not answer, and changes nothing', async () => {
  const person = await api.addPerson();
  const [lost, mine] = [await addPhone(person, 60)(), await addPhone(person, 60)()];
  for (const mode of ['down', 'error', 'html', 'wrong key'] as const) {
    api.auth.mode = mode;
    expect([mode, await signOut(mine)]).toEqual([mode, 503]);
    api.auth.mode = 'ok';
  }
  expect([await readMe(lost), await readMe(mine)]).toEqual([200, 200]);
});

it('ends the others too when the sign-in server had done it, and its answer got lost', async () => {
  const person = await api.addPerson();
  const [lost, mine] = [await addPhone(person, 60)(), await addPhone(person, 60)()];
  const headers = { authorization: `Bearer ${mine}` };
  await fetch(`${api.auth.url}/logout?scope=global`, { method: 'POST', headers });
  expect([await readMe(lost), await signOut(mine), await readMe(lost)]).toEqual([200, 204, 401]);
});

it('takes the phones of this person off the list for news', async () => {
  const [person, other] = [await api.addPerson(), await api.addPerson()];
  const add = (userId: string, name: string) =>
    api.db.insert(pushDevices).values({
      userId,
      endpoint: `https://fcm.googleapis.com/${name}`,
      p256dh: 'key',
      auth: 'secret',
    });
  await add(person.id, 'lost');
  await add(person.id, 'mine');
  await add(other.id, 'other');
  expect(await signOut(await addPhone(person)())).toBe(204);
  const left = await api.db.select({ userId: pushDevices.userId }).from(pushDevices);
  expect(left).toEqual([{ userId: other.id }]);
});

it('works before there is an account, and the lost phone cannot make one', async () => {
  const newcomer = api.auth.addUser();
  const [lost, mine] = [await addPhone(newcomer, 60)(), await addPhone(newcomer, 60)()];
  expect(await signOut(mine)).toBe(204);
  const account = { handle: 'of_the_thief', displayName: 'Thief', confirmedAge: 18 };
  expect(await ask(lost, 'POST', '/v1/me', account)).toBe(401);
  expect(await ask(await addPhone(newcomer)(), 'POST', '/v1/me', account)).toBe(201);
});

it('ends an admin too, also where they have not typed the code of the second step', async () => {
  const admin = await api.addPerson({}, { isAdmin: true });
  const lost = await addPhone(admin, 60)();
  const mine = await api.auth.tokenFor(Object.assign(admin, { hasSecondFactor: true }));
  expect([await readMe(lost), await ask(mine, 'GET', '/v1/admin/overview')]).toEqual([200, 200]);
  expect(await signOut(mine)).toBe(204);
  expect([await readMe(lost), await readMe(mine)]).toEqual([401, 401]);
});
