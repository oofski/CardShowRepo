import { createECDH, randomBytes } from 'node:crypto';

import { businessConfig } from '@app/config';
import { pushDevices } from '@app/db';
import { asc, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';

import { type Person, startTestApi, type TestApi } from './test-api.ts';

const { devicesPerPerson } = businessConfig.notifications;

let api: TestApi;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
});
beforeEach(async () => {
  await api.db.delete(pushDevices);
  await api.database.query('delete from pgboss.job');
});
afterAll(() => api.close());

/** What the browser of a phone gives to the app. */
function makePhone(
  endpoint = `https://fcm.googleapis.com/fcm/send/${randomBytes(9).toString('hex')}`,
) {
  const keys = createECDH('prime256v1');
  keys.generateKeys();
  const auth = randomBytes(16).toString('base64url');
  return { endpoint, p256dh: keys.getPublicKey('base64url'), auth };
}
const send = async (who: Person, phone: Record<string, unknown>) => {
  const answer = await api.call(who, 'POST', '/v1/me/devices', phone);
  return { status: answer.statusCode, id: answer.json<{ id: string }>().id };
};
const remove = async (who: Person, id: string) =>
  (await api.call(who, 'DELETE', `/v1/me/devices/${id}`)).statusCode;
const phonesOf = (who: Person) =>
  api.db
    .select()
    .from(pushDevices)
    .where(eq(pushDevices.userId, who.id))
    .orderBy(asc(pushDevices.createdAt));
/** Lets nobody save a phone before all of these requests are waiting for something. */
async function together<T>(requests: (() => Promise<T>)[]): Promise<T[]> {
  const waiting = `select distinct pid from pg_locks join pg_stat_activity using (pid)
    where not granted and datname = current_database()`;
  let answers: Promise<T[]> = Promise.resolve([]);
  await api.asOwner.transaction(async (tx) => {
    await tx.execute(sql`lock table app.push_devices in share row exclusive mode`);
    answers = Promise.all(requests.map((request) => request()));
    await expect.poll(() => api.database.query(waiting)).toHaveLength(requests.length);
  });
  return answers;
}
const greeted = async () =>
  (await api.database.query(`select data from pgboss.job where name = 'push.hello'`)).map(
    ({ data }) => data,
  );

describe('POST /v1/me/devices', () => {
  it('greets a new phone, and only remembers that a known one is still there', async () => {
    const anna = await api.addPerson();
    const phone = makePhone();
    const { status, id } = await send(anna, phone);
    expect(status).toBe(201);
    expect(await greeted()).toEqual([{ deviceId: id }]);

    await api.db.update(pushDevices).set({ updatedAt: new Date(0) });
    const renewed = { ...makePhone(phone.endpoint) };
    expect(await send(anna, renewed)).toEqual({ status: 200, id });
    const [saved] = await phonesOf(anna);
    expect(saved).toMatchObject({ id, ...renewed });
    expect(Date.now() - (saved?.updatedAt.getTime() ?? 0)).toBeLessThan(60_000);
    expect(await greeted()).toHaveLength(1);
  });

  it('gives a phone to whoever has signed in on it last', async () => {
    const [anna, ben] = [await api.addPerson(), await api.addPerson()];
    const phone = makePhone();
    const { id } = await send(anna, phone);
    expect(await send(ben, phone)).toEqual({ status: 201, id });
    expect([await phonesOf(anna), await phonesOf(ben)]).toMatchObject([[], [{ id }]]);
    expect(await greeted()).toHaveLength(2);
    // The app of Anna still knows the id.
    expect(await remove(anna, id)).toBe(404);
    expect(await phonesOf(ben)).toHaveLength(1);
    expect(await remove(ben, id)).toBe(204);
    expect(await remove(ben, id)).toBe(404);
  });

  it('greets once when the same phone is sent several times at the same moment', async () => {
    const anna = await api.addPerson();
    const phone = makePhone();
    const answers = await together(Array.from({ length: 4 }, () => () => send(anna, phone)));
    expect(answers.filter(({ status }) => status === 201)).toHaveLength(1);
    expect(answers.filter(({ status }) => status === 200)).toHaveLength(3);
    expect(await greeted()).toHaveLength(1);
  });

  it('keeps so many for each person, and forgets the one that was silent for longest', async () => {
    const [anna, ben] = [await api.addPerson(), await api.addPerson()];
    await send(ben, makePhone());
    const phones = Array.from({ length: devicesPerPerson }, () => makePhone());
    const ids: string[] = [];
    for (const phone of phones) ids.push((await send(anna, phone)).id);
    // All except the third have been there since.
    await api.db.update(pushDevices).set({ updatedAt: sql`now() - interval '1 day'` });
    for (const [index, phone] of phones.entries()) if (index !== 2) await send(anna, phone);
    // Also when two come at once.
    const [one, two] = [makePhone(), makePhone()];
    const more = await together([() => send(anna, one), () => send(anna, two)]);
    const left = (await phonesOf(anna)).map((one) => one.id);
    expect(left).toHaveLength(devicesPerPerson);
    expect(left).toEqual(expect.arrayContaining(more.map(({ id }) => id)));
    expect(left).not.toContain(ids[2]);
    expect(await phonesOf(ben)).toHaveLength(1);
  });

  it.each([
    'https://169.254.169.254/latest/meta-data',
    'https://127.0.0.1/',
    'http://fcm.googleapis.com/fcm/send/1',
    'https://fcm.googleapis.com:8443/fcm/send/1',
    'https://fcm.googleapis.com@127.0.0.1/',
    'https://me@fcm.googleapis.com/fcm/send/1',
    'https://fcm.googleapis.com.evil.example/fcm/send/1',
    'https://fcm.googleapis.com./fcm/send/1',
    'https://evilpush.apple.com/1',
    'https://storage.googleapis.com/1',
    'https://fcm.googleapis.com/fcm/send/1#2',
  ])('does not take %s as the address of a phone', async (endpoint) => {
    const anna = await api.addPerson();
    const answer = await api.call(anna, 'POST', '/v1/me/devices', makePhone(endpoint));
    expect(answer.statusCode).toBe(400);
    expect(answer.json()).toMatchObject({
      error: { details: [{ path: '/endpoint', issue: 'unknown_service' }] },
    });
    expect(answer.body).not.toContain('evil');
    expect(await api.db.$count(pushDevices)).toBe(0);
  });

  it.each([
    'https://fcm.googleapis.com/fcm/send/1',
    'https://updates.push.services.mozilla.com/wpush/v2/1',
    'https://web.push.apple.com/QGu1',
    'https://wns2-by3p.notify.windows.com/w/?token=1',
  ])('takes %s', async (endpoint) => {
    expect((await send(await api.addPerson(), makePhone(endpoint))).status).toBe(201);
  });

  it('sees that an address is the same in capitals', async () => {
    const anna = await api.addPerson();
    const { id } = await send(anna, makePhone('https://fcm.googleapis.com/a'));
    expect(await send(anna, makePhone('HTTPS://FCM.googleapis.com/a'))).toEqual({
      status: 200,
      id,
    });
  });

  it('refuses what cannot be an address or a key', async () => {
    const anna = await api.addPerson();
    const phone = makePhone();
    for (const wrong of [
      { endpoint: 'phone' },
      { endpoint: `${phone.endpoint}${'x'.repeat(1_000)}` },
      { endpoint: `${phone.endpoint}${'é'.repeat(200)}` }, // each is longer once it is written as an address
      { p256dh: phone.p256dh.slice(1) },
      { auth: `${phone.auth}=` },
      { userId: anna.id },
    ]) {
      const answer = await api.call(anna, 'POST', '/v1/me/devices', { ...phone, ...wrong });
      expect([wrong, answer.statusCode]).toEqual([wrong, 400]);
    }
    expect(await api.db.$count(pushDevices)).toBe(0);
  });
});
