import { businessConfig } from '@app/config';
import { auditLog, notices, users } from '@app/db';
import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';

import { type Person, startTestApi, type TestApi } from './test-api.ts';

let api: TestApi;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
});
beforeEach(() => {
  api.reportError.mockClear();
});
afterEach(() => {
  api.auth.mode = 'ok';
});
afterAll(() => api.close());

const { minimumAge } = businessConfig;
let count = 0;
const signUp = (values: Record<string, unknown> = {}) => {
  count += 1;
  return { handle: `person_${count}`, displayName: 'Pat Lee', confirmedAge: minimumAge, ...values };
};
const errorOf = (response: Awaited<ReturnType<TestApi['call']>>) => [
  response.statusCode,
  response.json<{ error: { code: string } }>().error.code,
];
const statusesOf = (responses: { statusCode: number }[]) =>
  responses.map((response) => response.statusCode).sort((a, b) => a - b);
const auditOf = (userId: string) =>
  api.db
    .select({ actorId: auditLog.actorId, action: auditLog.action, after: auditLog.after })
    .from(auditLog)
    .where(eq(auditLog.entityId, userId))
    .orderBy(auditLog.createdAt);

describe('creating an account', () => {
  it('stores the confirmed age and the confirmed contacts', async () => {
    const user = api.auth.addUser({ email: 'pat@example.com', phone: '+12025550101' });
    const response = await api.call(user, 'POST', '/v1/me', signUp({ handle: 'pat_lee' }));
    expect(response.statusCode).toBe(201);
    expect(response.json()).toEqual({
      id: user.id,
      handle: 'pat_lee',
      displayName: 'Pat Lee',
      email: 'pat@example.com',
      phone: '+12025550101',
      verificationLevel: 1,
      isAdmin: false,
      hasSecondFactor: false,
      sellers: [],
      collection: null,
      termsAgreed: null,
      createdAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT.*Z$/) as string,
    });
    const [row] = await api.db.select().from(users).where(eq(users.id, user.id));
    expect(row?.ageConfirmed).toBe(minimumAge);
    expect(Date.now() - (row?.ageConfirmedAt.getTime() ?? 0)).toBeLessThan(60_000);
    expect(await auditOf(user.id)).toEqual([
      { actorId: user.id, action: 'user.created', after: { ageConfirmed: minimumAge } },
      { actorId: null, action: 'user.level_changed', after: { verificationLevel: 1 } },
    ]);
    expect(JSON.stringify(await api.db.select().from(auditLog))).not.toContain('pat@example.com');
  });

  it.each([
    ['no age', { confirmedAge: undefined }],
    ['a lower age', { confirmedAge: minimumAge - 1 }],
    ['a tick without the age', { confirmedAge: true }],
    ['the age as text', { confirmedAge: String(minimumAge) }],
    ['no handle', { handle: undefined }],
    ['a handle with capitals', { handle: 'PatLee' }],
    ['a short handle', { handle: 'ab' }],
    ['a handle that looks official', { handle: 'support' }],
    ['a blank name', { displayName: '   ' }],
    ['a long name', { displayName: 'x'.repeat(51) }],
    ['a name with a character that the database refuses', { displayName: 'a\u0000b' }],
    ['a name that turns the text around', { displayName: '\u202Eeel taP' }],
  ])('refuses %s', async (_name, values) => {
    const user = api.auth.addUser();
    const response = await api.call(user, 'POST', '/v1/me', signUp(values));
    expect(errorOf(response)).toEqual([400, 'invalid_request']);
    expect(errorOf(await api.call(user, 'GET', '/v1/me'))).toEqual([403, 'account_required']);
  });

  it('ignores a level, a role or an email address that the client sends', async () => {
    const user = api.auth.addUser({ phone: null });
    const body = signUp({ isAdmin: true, verificationLevel: 3, email: 'boss@example.com' });
    const response = await api.call(user, 'POST', '/v1/me', body);
    expect(response.json()).toMatchObject({
      isAdmin: false,
      verificationLevel: 0,
      email: user.email,
    });
  });

  it('gives a handle to one person only, also at the same moment', async () => {
    const body = signUp({ handle: 'wanted' });
    const responses = await Promise.all(
      Array.from({ length: 5 }, () => api.call(api.auth.addUser(), 'POST', '/v1/me', body)),
    );
    expect(statusesOf(responses)).toEqual([201, 409, 409, 409, 409]);
  });

  it('creates one account when the request is repeated', async () => {
    const user = api.auth.addUser();
    const responses = await Promise.all(
      Array.from({ length: 3 }, () => api.call(user, 'POST', '/v1/me', signUp())),
    );
    expect(statusesOf(responses)).toEqual([201, 409, 409]);
  });
});

describe('contact details and the verification level', () => {
  it('reaches level 1 once the phone is confirmed, and falls back when it is removed', async () => {
    const user = api.auth.addUser({ phone: null, phoneConfirmed: false });
    await api.call(user, 'POST', '/v1/me', signUp());

    user.phone = '+12025550102';
    const unconfirmed = await api.call(user, 'GET', '/v1/me');
    expect(unconfirmed.json()).toMatchObject({ phone: null, verificationLevel: 0 });

    user.phoneConfirmed = true;
    const confirmed = await api.call(user, 'GET', '/v1/me');
    expect(confirmed.json()).toMatchObject({ phone: '+12025550102', verificationLevel: 1 });

    user.phone = null;
    const removed = await api.call(user, 'GET', '/v1/me');
    expect(removed.json()).toMatchObject({ phone: null, verificationLevel: 0 });
  });

  it('asks Supabase only when the token shows a change', async () => {
    const person = await api.addPerson();
    const before = api.auth.requests['/user'] ?? 0;
    await api.call(person, 'GET', '/v1/me');
    expect(api.auth.requests['/user'] ?? 0).toBe(before);
    person.email = 'changed@example.com';
    const response = await api.call(person, 'GET', '/v1/me');
    expect(response.json()).toMatchObject({ email: 'changed@example.com', verificationLevel: 1 });
    expect(api.auth.requests['/user']).toBe(before + 1);
  });

  it('keeps level 3 for someone who confirms a new phone number', async () => {
    const person = await api.addPerson({}, { trustedAt: new Date(), verificationLevel: 3 });
    await api.addSeller(person, { payoutsEnabled: true });
    person.phone = '+12025550103';
    const response = await api.call(person, 'GET', '/v1/me');
    expect(response.json()).toMatchObject({ phone: '+12025550103', verificationLevel: 3 });
  });
});

describe('signing in', () => {
  const get = (authorization?: string) =>
    api.app.inject({
      url: '/v1/me',
      headers: authorization === undefined ? {} : { authorization },
    });

  it.each([undefined, '', 'Bearer', 'Bearer ', 'Basic YTpi', 'Bearer a.b.c'])(
    'answers 401 to %j',
    async (authorization) => {
      const response = await get(authorization);
      expect(errorOf(response)).toEqual([401, 'sign_in_required']);
      expect(response.headers['www-authenticate']).toBe('Bearer');
    },
  );

  it('answers 401 before it looks at the body', async () => {
    const response = await api.app.inject({
      method: 'POST',
      url: '/v1/me',
      headers: { 'content-type': 'application/json' },
      payload: '{ broken',
    });
    expect(response.statusCode).toBe(401);
  });

  it('answers 401 to someone whom Supabase has deleted', async () => {
    const user = api.auth.addUser();
    api.auth.removeUser(user);
    const response = await api.call(user, 'POST', '/v1/me', signUp());
    expect(errorOf(response)).toEqual([401, 'sign_in_required']);
  });

  it('answers 503 when Supabase does not answer, and reports it', async () => {
    const user = api.auth.addUser();
    await api.call(user, 'GET', '/v1/me'); // the keys are known now
    api.auth.mode = 'down';
    const response = await api.call(user, 'POST', '/v1/me', signUp());
    expect(errorOf(response)).toEqual([503, 'unavailable']);
    expect(response.headers['retry-after']).toBe('5');
    expect(api.reportError).toHaveBeenCalledOnce();
  });
});

/** What a person reads when they are suspended. */
const SUSPEND = { status: 'suspended', reason: 'scam', note: 'You have sold fakes' };

describe('admins', () => {
  it('lock a user out at once, and let them in again', async () => {
    const [admin, person] = [await api.addPerson({}, { isAdmin: true }), await api.addPerson()];
    const url = `/v1/admin/users/${person.handle}`;
    expect((await api.call(person, 'GET', '/v1/me')).statusCode).toBe(200);
    const suspended = await api.call(admin, 'PATCH', url, SUSPEND);
    expect(suspended.json()).toMatchObject({ status: 'suspended' });
    expect(errorOf(await api.call(person, 'GET', '/v1/me'))).toEqual([403, 'account_suspended']);
    await api.call(admin, 'PATCH', url, { status: 'active' });
    expect((await api.call(person, 'GET', '/v1/me')).statusCode).toBe(200);
    expect(await auditOf(person.id)).toEqual([
      { actorId: admin.id, action: 'user.status_changed', after: { status: 'suspended' } },
      { actorId: admin.id, action: 'user.status_changed', after: { status: 'active' } },
    ]);
  });

  it('who suspend a seller also end the plan that the seller pays for', async () => {
    const [admin, owner] = [await api.addPerson({}, { isAdmin: true }), await api.addPerson()];
    const [sellerId, buyer] = [await api.addSeller(owner), await api.addPerson()];
    const change = (person: Person, status: string) => {
      const body = status === 'suspended' ? SUSPEND : { status };
      return api.call(admin, 'PATCH', `/v1/admin/users/${person.handle}`, body);
    };
    const jobs = async () => {
      const query = `select data from pgboss.job where name = 'sellers.sync'`;
      return (await api.database.query(query)).map((job) => job['data']);
    };
    await change(owner, 'suspended');
    expect(await jobs()).toEqual([{ sellerId, what: 'plan' }]);
    // Not again, not when they come back, and not for someone who sells nothing.
    await change(owner, 'suspended');
    await change(owner, 'active');
    await change(buyer, 'suspended');
    expect(await jobs()).toHaveLength(1);
  });

  it('grant and withdraw level 3, but only on top of level 2', async () => {
    const [admin, person] = [await api.addPerson({}, { isAdmin: true }), await api.addPerson()];
    const url = `/v1/admin/users/${person.handle}`;
    const early = await api.call(admin, 'PATCH', url, { trusted: true });
    expect(errorOf(early)).toEqual([409, 'level_too_low']);

    await api.addSeller(person, { payoutsEnabled: true });
    await api.db.update(users).set({ verificationLevel: 2 }).where(eq(users.id, person.id));
    const granted = await api.call(admin, 'PATCH', url, { trusted: true });
    expect(granted.json()).toMatchObject({ trusted: true, verificationLevel: 3 });
    const withdrawn = await api.call(admin, 'PATCH', url, { trusted: false });
    expect(withdrawn.json()).toMatchObject({ trusted: false, verificationLevel: 2 });
    const decisions = (await auditOf(person.id)).filter(
      (row) => row.action !== 'user.level_changed',
    );
    expect(decisions).toEqual([
      { actorId: admin.id, action: 'user.trust_changed', after: { trusted: true } },
      { actorId: admin.id, action: 'user.trust_changed', after: { trusted: false } },
    ]);
  });

  it('cannot lock each other out at the same moment: one is always left, 50 times', async () => {
    const admins = [
      await api.addPerson({}, { isAdmin: true }),
      await api.addPerson({}, { isAdmin: true }),
    ] as const;
    const suspendAs = (admin: Person, other: Person) =>
      api.call(admin, 'PATCH', `/v1/admin/users/${other.handle}`, SUSPEND);
    const areTheTwo = inArray(users.id, [admins[0].id, admins[1].id]);
    const answers = new Set<string>();
    for (let round = 0; round < 50; round += 1) {
      const responses = await Promise.all([
        suspendAs(admins[0], admins[1]),
        suspendAs(admins[1], admins[0]),
      ]);
      const outcomes = responses.map((response) =>
        response.statusCode === 200 ? '200' : errorOf(response).join(' '),
      );
      for (const outcome of outcomes) answers.add(outcome);
      expect(outcomes.filter((outcome) => outcome === '200')).toHaveLength(1);
      expect(await api.db.$count(users, and(areTheTwo, eq(users.status, 'active')))).toBe(1);
      await api.db.delete(notices).where(inArray(notices.userId, [admins[0].id, admins[1].id]));
      await api.db.update(users).set({ status: 'active' }).where(areTheTwo);
    }
    // The first when both were let in, and then waited for each other.
    expect(answers).toContain('403 forbidden');
    const reported = api.reportError.mock.calls.map(([error]) => (error as { code?: string }).code);
    expect(reported).toEqual(Array.from({ length: 50 }, () => 'admin_suspended'));
  });

  it('get an answer for a handle that cannot exist', async () => {
    const admin = await api.addPerson({}, { isAdmin: true });
    for (const handle of ['%00', 'a%00b', 'Capitals', 'x']) {
      const response = await api.call(admin, 'GET', `/v1/admin/users/${handle}`);
      expect(errorOf(response)).toEqual([400, 'invalid_request']);
    }
  });

  it('cannot change their own account', async () => {
    const admin = await api.addPerson({}, { isAdmin: true });
    const url = `/v1/admin/users/${admin.handle}`;
    const response = await api.call(admin, 'PATCH', url, { trusted: true });
    expect(errorOf(response)).toEqual([409, 'own_account']);
  });

  it('see how to reach somebody and whether that is confirmed, and can change nothing else', async () => {
    const [admin, person] = [await api.addPerson({}, { isAdmin: true }), await api.addPerson()];
    const url = `/v1/admin/users/${person.handle}`;
    const read = async () => (await api.call(admin, 'GET', url)).json<object>();
    const { email, phone } = person;
    expect(await read()).toMatchObject({
      email,
      emailConfirmed: true,
      phone,
      phoneConfirmed: true,
    });
    const isThem = eq(users.id, person.id);
    await api.db.update(users).set({ phone: null, phoneConfirmedAt: null }).where(isThem);
    await api.db.update(users).set({ emailConfirmedAt: null }).where(isThem);
    const unsure = { email, emailConfirmed: false, phone: null, phoneConfirmed: false };
    expect(await read()).toMatchObject(unsure);
    for (const change of [{}, { isAdmin: true }, { verificationLevel: 3 }]) {
      expect((await api.call(admin, 'PATCH', url, change)).statusCode).toBe(400);
    }
  });
});
