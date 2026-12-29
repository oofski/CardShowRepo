import { businessConfig } from '@app/config';
import { auditLog, users } from '@app/db';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';

import { renderOpenApi } from '../src/openapi.ts';
import { ROUTES } from './permission-routes.ts';
import {
  type Caller,
  createScene,
  outcomeOf,
  prepare,
  type Role,
  ROLES,
} from './permission-table.ts';
import { DAY, startTestApi, type TestApi } from './test-api.ts';

let api: TestApi;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'), { adminsNeedSecondFactor: true });
});
/** Tomorrow is March 2 in UTC, and an hour later it would be March 3. */
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-03-01T23:30:00Z') });
});
afterAll(() => {
  vi.useRealTimers();
  return api.close();
});

let count = 0;
const signUp = (termsAgreed?: unknown) => {
  count += 1;
  const person = { handle: `reader_${count}`, displayName: 'Pat Lee' };
  return { ...person, confirmedAge: businessConfig.minimumAge, termsAgreed };
};
const agree = (who: Caller, version: unknown) => api.call(who, 'POST', '/v1/me/terms', { version });
const termsOf = async (userId: string) => {
  const { termsAgreed, termsAgreedAt } = users;
  const wanted = api.db.select({ termsAgreed, termsAgreedAt }).from(users);
  return (await wanted.where(eq(users.id, userId)))[0];
};
const isYes = eq(auditLog.action, 'user.terms_agreed');
const historyOf = (userId: string) =>
  api.db
    .select({ actorId: auditLog.actorId, before: auditLog.before, after: auditLog.after })
    .from(auditLog)
    .where(and(eq(auditLog.entityId, userId), isYes))
    .orderBy(auditLog.createdAt);

/** Tomorrow counts, because the day has begun somewhere, or the clock of a phone is ahead. */
const NO_DAYS: [what: string, version: unknown][] = [
  ['the day after tomorrow', '2027-03-03'],
  ['a day that does not exist', '2027-02-29'],
  ['a time', '2027-03-01T12:00:00Z'],
  ['a day in another form', '3/1/2027'],
  ['a day with a space', '2027-03-01 '],
  ['a word', 'latest'],
  ['an empty text', ''],
  ['a tick', true],
  ['nothing', null],
];

describe('a new account', () => {
  it('has the version that the person has agreed to, and when', async () => {
    const user = api.auth.addUser();
    const created = await api.call(user, 'POST', '/v1/me', signUp('2027-03-01'));
    expect([created.statusCode, created.json()]).toMatchObject([
      201,
      { termsAgreed: '2027-03-01' },
    ]);
    const kept = await termsOf(user.id);
    expect(kept?.termsAgreed).toBe('2027-03-01');
    const [{ now } = { now: 0 }] = await api.database.query('select now()');
    expect(Number(now) - Number(kept?.termsAgreedAt)).toBeLessThan(60_000);
    const [entry] = await api.db.select().from(auditLog).where(eq(auditLog.entityId, user.id));
    expect(entry).toMatchObject({
      actorId: user.id,
      action: 'user.created',
      after: { ageConfirmed: businessConfig.minimumAge, termsAgreed: '2027-03-01' },
    });
    expect(await historyOf(user.id)).toEqual([]);
  });

  it('is possible without one, as with an app that knows nothing of terms', async () => {
    const user = api.auth.addUser();
    const created = await api.call(user, 'POST', '/v1/me', signUp());
    expect([created.statusCode, created.json()]).toMatchObject([201, { termsAgreed: null }]);
    expect(await termsOf(user.id)).toEqual({ termsAgreed: null, termsAgreedAt: null });
  });

  it.each(NO_DAYS)('is not made with %s', async (_, version) => {
    const user = api.auth.addUser();
    const refused = await api.call(user, 'POST', '/v1/me', signUp(version));
    expect(outcomeOf(refused)).toBe('400 invalid_request');
    expect(refused.json()).toMatchObject({ error: { details: [{ path: '/termsAgreed' }] } });
    expect(await termsOf(user.id)).toBeUndefined();
  });
});

describe('a yes to new terms', () => {
  it('is kept once for each version, and never goes back', async () => {
    const person = await api.addPerson();
    const says = async (version: string) => {
      const answer = await agree(person, version);
      expect(answer.statusCode).toBe(200);
      const me = (await api.call(person, 'GET', '/v1/me')).json<{ termsAgreed: string | null }>();
      expect(answer.json()).toEqual(me);
      return me.termsAgreed;
    };
    expect(await says('2027-01-01')).toBe('2027-01-01');
    const first = await termsOf(person.id);
    expect(first?.termsAgreedAt).toBeInstanceOf(Date);
    // A phone sends it again when it got no answer, and one with an older app does not know the newest version.
    expect(await says('2027-01-01')).toBe('2027-01-01');
    expect(await says('2026-05-01')).toBe('2027-01-01');
    expect(await termsOf(person.id)).toEqual(first);
    expect(await says('2027-03-02')).toBe('2027-03-02');
    expect(Number((await termsOf(person.id))?.termsAgreedAt)).toBeGreaterThan(
      Number(first?.termsAgreedAt),
    );
    expect(await historyOf(person.id)).toEqual([
      { actorId: person.id, before: { termsAgreed: null }, after: { termsAgreed: '2027-01-01' } },
      {
        actorId: person.id,
        before: { termsAgreed: '2027-01-01' },
        after: { termsAgreed: '2027-03-02' },
      },
    ]);
  });

  it.each(NO_DAYS)('is refused for %s', async (_, version) => {
    const person = await api.addPerson({}, { termsAgreed: '2026-05-01' });
    const refused = await agree(person, version);
    expect(outcomeOf(refused)).toBe('400 invalid_request');
    expect(refused.json()).toMatchObject({ error: { details: [{ path: '/version' }] } });
    expect((await termsOf(person.id))?.termsAgreed).toBe('2026-05-01');
    expect(await historyOf(person.id)).toEqual([]);
  });

  it('has one entry in the history, also when it comes many times at once', async () => {
    const person = await api.addPerson();
    const answers = await Promise.all(
      Array.from({ length: 12 }, () => agree(person, '2027-03-01')),
    );
    expect(answers.map(({ statusCode }) => statusCode)).toEqual(Array(12).fill(200));
    expect(await historyOf(person.id)).toHaveLength(1);
  });

  it('is the newest one when different ones come at once, and no step in the history is missing', async () => {
    const person = await api.addPerson();
    const versions = ['2026-01-01', '2026-02-01', '2026-03-01', '2026-04-01', '2026-05-01'];
    const sent = [...versions, ...versions.toReversed()].map((version) => agree(person, version));
    for (const { statusCode } of await Promise.all(sent)) expect(statusCode).toBe(200);
    expect((await termsOf(person.id))?.termsAgreed).toBe('2026-05-01');
    const history = await historyOf(person.id);
    const after = history.map((entry) => String(entry.after?.['termsAgreed']));
    expect(after.at(-1)).toBe('2026-05-01');
    expect(after).toEqual(versions.filter((version) => after.includes(version)));
    expect(history.map((entry) => entry.before?.['termsAgreed'])).toEqual([
      null,
      ...after.slice(0, -1),
    ]);
  });
});

describe('who has agreed to what', () => {
  beforeEach(() => void vi.useRealTimers());

  it('is only in the answers about oneself', async () => {
    const { paths, components } = JSON.parse(await renderOpenApi(api.app)) as {
      paths: Record<string, Record<string, { requestBody?: unknown; responses: unknown }>>;
      components: { schemas: Record<string, object> };
    };
    const has = (part: unknown) => /termsAgreed|terms_agreed/.test(JSON.stringify(part ?? null));
    const { Me, ...others } = components.schemas;
    expect([has(Me), Object.keys(others).filter((name) => has(others[name]))]).toEqual([true, []]);
    const found = Object.entries(paths).flatMap(([path, operations]) =>
      Object.entries(operations).flatMap(([method, { requestBody, responses }]) => {
        const isMe = JSON.stringify(responses).includes('#/components/schemas/Me"');
        const hasIt = isMe || has(requestBody) || has(responses);
        return hasIt ? `${method} ${path}` : [];
      }),
    );
    expect(found).toEqual(['post /v1/me', 'get /v1/me', 'patch /v1/me', 'post /v1/me/terms']);
  });

  const readers: Role[] = ['anonymous', 'buyer', 'staff', 'owner', 'organizer', 'admin'];
  it.each(readers)('is in no other answer: %s', async (role) => {
    const agreed = { termsAgreed: '1987-06-05', termsAgreedAt: new Date('1986-05-04T03:02:01Z') };
    const read: string[] = [];
    const told: string[] = [];
    for (const [operation, route] of Object.entries(ROUTES)) {
      const scene = await createScene(api);
      const caller = await ROLES[role](scene);
      const { method, url, body } = await prepare(scene, operation, route, caller);
      await api.db.update(users).set(agreed);
      const answer = await api.call(caller, method, url, body);
      if (answer.statusCode < 300) read.push(operation);
      const text = answer.body + JSON.stringify(answer.headers);
      if (/1987-06-0|1986-05-0|terms_?agreed/i.test(text)) told.push(operation);
    }
    expect(read.length).toBeGreaterThan(role === 'anonymous' ? 10 : 30);
    expect(told).toEqual(
      role === 'anonymous' ? [] : ['GET /v1/me', 'PATCH /v1/me', 'POST /v1/me/terms'],
    );
  });

  it('keeps an old person as they were until they say yes', async () => {
    const person = await api.addPerson({}, { createdAt: new Date(Date.now() - 100 * DAY) });
    const me = await api.call(person, 'GET', '/v1/me');
    expect(me.json()).toMatchObject({ termsAgreed: null });
    expect((await api.call(person, 'POST', '/v1/seller')).statusCode).toBe(201);
  });
});
