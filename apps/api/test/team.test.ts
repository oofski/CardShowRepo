import { auditLog, notifications, users } from '@app/db';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';

import { startTestApi, type Person, type TestApi } from './test-api.ts';
import { addAdmin, addAuthTables, addColleague, addSecondStep, DOMAIN } from './team-scene.ts';

let api: TestApi;
const logs: string[] = [];
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'), {
    adminsNeedSecondFactor: true,
    teamEmailDomain: DOMAIN,
    logs,
  });
  await addAuthTables(api);
});
afterAll(() => api.close());
/** Whoever is on the team from another test does not count here. */
beforeEach(async () => {
  await api.asOwner.delete(notifications);
  await api.asOwner.update(users).set({ isAdmin: false });
  await api.asOwner.update(users).set({ adminRevokedAt: null });
});

const join = async (who: Parameters<TestApi['call']>[0]) => {
  const response = await api.call(who, 'POST', '/v1/me/team');
  return response.statusCode === 200
    ? response.json<{ isOnTeam: boolean; needsCode: boolean }>()
    : [response.statusCode, response.json<{ error: { code: string } }>().error.code];
};
const YES = { isOnTeam: true, needsCode: false };
const NO = { isOnTeam: false, needsCode: false };
const AFTER_CODE = { isOnTeam: false, needsCode: true };
const read = async ({ id }: { id: string }) => {
  const [user] = await api.db.select().from(users).where(eq(users.id, id));
  return { isAdmin: user?.isAdmin, isTakenOff: user?.adminRevokedAt !== null };
};
/** Of a new sign-in without the code. */
const weak = (who: Person) => api.auth.tokenFor({ ...who, hasSecondFactor: false });
const historyOf = async ({ id }: { id: string }) =>
  api.db
    .select({ action: auditLog.action, actorId: auditLog.actorId, after: auditLog.after })
    .from(auditLog)
    .where(and(eq(auditLog.entityId, id), eq(auditLog.entity, 'user')))
    .orderBy(auditLog.createdAt);
const newsOf = async (who: Person) => {
  const response = await api.call(who, 'GET', '/v1/notifications');
  return response
    .json<{
      notifications: { kind: string; text: string; title: string | null; opens: object }[];
    }>()
    .notifications.map(({ kind, text, title, opens }) => ({ kind, text, title, opens }));
};
interface Line {
  handle: string;
  displayName: string;
  email: string | null;
  status: string;
  since: string | null;
  takenOffAt: string | null;
  hasSecondStep: boolean;
  isFromMicrosoft: boolean;
  isYou: boolean;
}
const list = async (who: Person) =>
  (await api.call(who, 'GET', '/v1/admin/team')).json<{ team: Line[] }>().team;
const change = async (who: Person, method: 'POST' | 'DELETE', { handle }: { handle: string }) => {
  const response = await api.call(who, method, `/v1/admin/team/${handle}`);
  return response.statusCode === 200
    ? 200
    : `${response.statusCode} ${response.json<{ error: { code: string } }>().error.code}`;
};

describe('who comes with an address of ours', () => {
  it('is on the team, and the history says how', async () => {
    const [admin, pat] = [
      await addAdmin(api),
      await addColleague(api, {}, { displayName: 'Pat Rivera' }),
    ];
    expect(await join(pat)).toEqual(YES);
    expect(await read(pat)).toEqual({ isAdmin: true, isTakenOff: false });
    expect(await historyOf(pat)).toEqual([
      {
        action: 'user.admin_granted',
        actorId: pat.id,
        after: { isAdmin: true, how: 'work_email' },
      },
    ]);
    expect(await newsOf(admin)).toEqual([
      {
        kind: 'notice',
        text: 'Pat Rivera is on your team now',
        title: null,
        opens: { what: 'notice', id: null },
      },
    ]);
    // Not to the one it is about, and only in the app.
    expect(await api.db.$count(notifications)).toBe(1);
    expect(await api.db.$count(notifications, eq(notifications.kind, 'team_joined'))).toBe(1);
    expect((await api.db.select().from(notifications))[0]?.sendAt).toBeNull();
    // Once is enough.
    expect(await join(pat)).toEqual(YES);
    expect(await historyOf(pat)).toHaveLength(1);
    expect(logs.join('')).not.toContain(pat.email);
  });

  it('has to type the code of their app first, and nobody hears of them before', async () => {
    const [admin, pat] = [await addAdmin(api), await addColleague(api, { hasSecondFactor: false })];
    const ask = async () => (await api.call(pat, 'GET', '/v1/admin/overview')).statusCode;
    expect(await join(pat)).toEqual(AFTER_CODE);
    expect(await read(pat)).toEqual({ isAdmin: false, isTakenOff: false });
    expect([await historyOf(pat), await newsOf(admin)]).toEqual([[], []]);
    expect(await ask()).toBe(403);
    pat.hasSecondFactor = true;
    expect(await join(pat)).toEqual(YES);
    expect(await ask()).toBe(200);
    // And from then on at each sign-in, as every admin.
    pat.hasSecondFactor = false;
    expect(await join(pat)).toEqual({ isOnTeam: true, needsCode: true });
    expect(await ask()).toBe(403);
  });

  it('is safe from somebody who had the address before, and still gets into the account with a phone number', async () => {
    const pat = await addColleague(api, { hasSecondFactor: false });
    /** A sign-in with a code by text message, and perhaps with a code of an app of their own after that. */
    const byPhone = async (...more: string[]) => ({
      ...pat,
      token: await api.auth.sign({
        ...api.auth.claimsFor(pat),
        aal: more.length > 0 ? 'aal2' : 'aal1',
        amr: ['otp', ...more].map((method) => ({
          method,
          timestamp: Math.floor(Date.now() / 1_000),
        })),
      }),
    });
    const ask = async (who: Person) =>
      (await api.call(who, 'POST', '/v1/admin/people/search', {})).statusCode;
    // The owner has begun, and the other one is quicker with the second step. Neither gets any rights with it.
    expect(await join(pat)).toEqual(AFTER_CODE);
    const thief = await byPhone('totp');
    expect(await join(thief)).toEqual(NO);
    expect(await ask(thief)).toBe(403);
    expect(await read(pat)).toEqual({ isAdmin: false, isTakenOff: false });
    // The owner is quicker. The other one can sign in again, and has no code.
    pat.hasSecondFactor = true;
    expect(await join(pat)).toEqual(YES);
    expect(await ask(thief)).toBe(401);
    expect(await ask(await byPhone())).toBe(403);
  });

  it('is granted once, however many requests come at the same moment', async () => {
    const [admin, pat] = [await addAdmin(api), await addColleague(api)];
    const tokens = await Promise.all(
      Array.from({ length: 6 }, async () => ({ ...pat, token: await api.auth.tokenFor(pat) })),
    );
    // One phone that asks twice. Each new sign-in would end the others.
    const [phone = pat] = tokens;
    const answers = await Promise.all(Array.from({ length: 6 }, () => join(phone)));
    expect(answers).toEqual(Array.from({ length: 6 }, () => YES));
    expect(await historyOf(pat)).toHaveLength(1);
    expect(await newsOf(admin)).toHaveLength(1);
  });

  it('is alone in the account from then on', async () => {
    const pat = await addColleague(api);
    const [old, own] = [
      { ...pat, token: await api.auth.tokenFor(pat) },
      { ...pat, token: await api.auth.tokenFor({ ...pat, hasSecondFactor: true }) },
    ];
    expect(await join(own)).toMatchObject({ isOnTeam: true });
    const ask = async (who: Person) =>
      (await api.call(who, 'GET', '/v1/admin/overview')).statusCode;
    expect(await ask(own)).toBe(200);
    const strong = await api.auth.sign({
      ...(JSON.parse(Buffer.from(old.token.split('.')[1] ?? '', 'base64url').toString()) as object),
      aal: 'aal2',
      amr: [{ method: 'totp', timestamp: Math.floor(Date.now() / 1_000) }],
    });
    expect(await ask({ ...old, token: strong })).toBe(401);
  });

  it.each<[string, Parameters<typeof addColleague>[1], Parameters<typeof addColleague>[2]?]>([
    ['another domain', { email: 'pat@example.com' }],
    ['a domain below ours', { email: `pat@mail.${DOMAIN}` }],
    ['a domain that begins with ours', { email: `pat@${DOMAIN}.evil.com` }],
    ['our domain in front of the @', { email: `${DOMAIN}@evil.com` }],
    ['a code by mail and never Microsoft', { microsoft: null }],
    ['another address at Microsoft', { microsoft: 'pat@example.com' }],
    ['an address that Microsoft says nothing about', { vouched: undefined }],
    ['an address that Microsoft does not stand up for', { vouched: false }],
    ['an address that is not confirmed', { emailConfirmed: false }],
    ['no address', { email: null, microsoft: `pat@${DOMAIN}` }],
  ])('does not get the rights with %s', async (_what, auth, account) => {
    const admin = await addAdmin(api);
    const eve = await addColleague(api, auth, account);
    expect(await join(eve)).toEqual(NO);
    // And does not hear that a code would help.
    expect(await join({ ...eve, token: await weak(eve) })).toEqual(NO);
    expect(await read(eve)).toEqual({ isAdmin: false, isTakenOff: false });
    expect(await historyOf(eve)).toEqual([]);
    expect(await newsOf(admin)).toEqual([]);
  });

  it('does not get them on a phone that was signed in with a code before the two became one account', async () => {
    const pat = await addColleague(api);
    const claims = {
      ...api.auth.claimsFor(pat),
      amr: ['otp', 'totp'].map((method) => ({ method, timestamp: Math.floor(Date.now() / 1_000) })),
    };
    expect(await join({ ...pat, token: await api.auth.sign(claims) })).toEqual(NO);
    expect(await join(pat)).toEqual(YES);
  });

  it('gets none when somebody is locked out, or has no account yet', async () => {
    const eve = await addColleague(api, {}, { status: 'suspended' });
    expect(await join(eve)).toEqual([403, 'account_suspended']);
    expect(await join(api.auth.addUser({ microsoft: `new@${DOMAIN}` }))).toEqual([
      403,
      'account_required',
    ]);
    expect(await read(eve)).toEqual({ isAdmin: false, isTakenOff: false });
  });

  it('asks again later when Supabase does not answer, and gives nothing meanwhile', async () => {
    const pat = await addColleague(api);
    const phone = { ...pat, token: await api.auth.tokenFor(pat) };
    await api.call(phone, 'GET', '/v1/me'); // so that it knows the keys
    api.auth.mode = 'error';
    try {
      expect(await join(phone)).toEqual([503, 'unavailable']);
    } finally {
      api.auth.mode = 'ok';
    }
    expect(await read(pat)).toEqual({ isAdmin: false, isTakenOff: false });
    expect(await join(phone)).toEqual(YES);
  });

  it('gets nothing where no domain is set, and whoever was made an admin by hand stays one', async () => {
    const other = await startTestApi(inject('databaseServerUrl'), { adminsNeedSecondFactor: true });
    try {
      await addAuthTables(other);
      const [pat, admin] = [await addColleague(other), await addAdmin(other)];
      const ask = async (who: Person) =>
        (await other.call(who, 'POST', '/v1/me/team')).json<object>();
      expect(await ask(pat)).toEqual(NO);
      expect(await ask(admin)).toEqual({ isOnTeam: true, needsCode: false });
    } finally {
      await other.close();
    }
  });
});

describe('whoever is taken off the team', () => {
  it('loses the rights with the next request, and does not get them back by signing in again', async () => {
    const [admin, pat] = [await addAdmin(api), await addColleague(api, { hasSecondFactor: true })];
    await join(pat);
    const phone = { ...pat, token: await api.auth.tokenFor(pat) };
    expect((await api.call(phone, 'GET', '/v1/admin/team')).statusCode).toBe(200);
    expect(await change(admin, 'DELETE', pat)).toBe(200);
    expect((await api.call(phone, 'GET', '/v1/admin/team')).statusCode).toBe(403);
    expect(await read(pat)).toEqual({ isAdmin: false, isTakenOff: true });
    expect(await join(pat)).toEqual(NO);
    expect(await read(pat)).toEqual({ isAdmin: false, isTakenOff: true });
    // The same again changes nothing.
    expect(await change(admin, 'DELETE', pat)).toBe(200);
    expect((await historyOf(pat)).slice(1)).toEqual([
      { action: 'user.admin_revoked', actorId: admin.id, after: { isAdmin: false } },
    ]);
  });

  it('reads no names of the team any more', async () => {
    const [admin, former] = [await addAdmin(api), await addAdmin(api)];
    await join(await addColleague(api, {}, { displayName: 'Pat Rivera' }));
    expect(await newsOf(former)).toHaveLength(1);
    await change(admin, 'DELETE', former);
    expect(await newsOf(former)).toEqual([]);
    const { unread } = (await api.call(former, 'GET', '/v1/notifications/count')).json<{
      unread: number;
    }>();
    expect(unread).toBe(0);
  });

  it('makes an alarm for us, because it can be a thief who does it', async () => {
    const [admin, other] = [await addAdmin(api), await addAdmin(api)];
    api.reportError.mockClear();
    await change(admin, 'DELETE', other);
    expect(api.reportError.mock.calls.map(([error]) => error)).toEqual([
      expect.objectContaining({ name: 'AdminAlarm', code: 'admin_taken_off' }),
    ]);
    await change(admin, 'DELETE', other);
    expect(api.reportError).toHaveBeenCalledTimes(1);
  });

  it('comes back when an admin lets them in again, and the others hear of it', async () => {
    const [admin, other, pat] = [
      await addAdmin(api),
      await addAdmin(api),
      await addColleague(api, {}, { displayName: 'Pat Rivera' }),
    ];
    await join(pat);
    await change(admin, 'DELETE', pat);
    await api.asOwner.delete(notifications);
    expect(await change(admin, 'POST', pat)).toBe(200);
    expect(await change(admin, 'POST', pat)).toBe(200);
    expect(await read(pat)).toEqual({ isAdmin: true, isTakenOff: false });
    expect((await historyOf(pat)).slice(2)).toEqual([
      {
        action: 'user.admin_granted',
        actorId: admin.id,
        after: { isAdmin: true, how: 'let_in_again' },
      },
    ]);
    expect([await newsOf(other), await newsOf(admin)]).toEqual([
      [expect.objectContaining({ text: 'Pat Rivera is on your team now' })],
      [],
    ]);
  });

  it('is never the one who asks for it, and never the last one whose second step works', async () => {
    const admin = await addAdmin(api);
    expect(await change(admin, 'DELETE', admin)).toBe('409 own_account');
    // The authenticator app of the one who asks was taken away after they had typed its code.
    const weak = await api.addPerson({ hasSecondFactor: true }, { isAdmin: true });
    expect(await change(weak, 'DELETE', admin)).toBe('409 last_admin');
    // One who is locked out does not count.
    const locked = await addAdmin(api, { status: 'suspended' });
    expect(await change(weak, 'DELETE', admin)).toBe('409 last_admin');
    expect(await change(admin, 'DELETE', locked)).toBe(200);
    expect(await change(admin, 'DELETE', weak)).toBe(200);
    expect(await read(admin)).toEqual({ isAdmin: true, isTakenOff: false });
  });

  it('leaves one of two who take each other off at the same moment', async () => {
    for (let round = 0; round < 5; round += 1) {
      const [one, two] = [await addAdmin(api), await addAdmin(api)];
      const answers = await Promise.all([change(one, 'DELETE', two), change(two, 'DELETE', one)]);
      expect(new Set(answers)).toEqual(new Set([200, '403 forbidden']));
      expect([await read(one), await read(two)].filter(({ isAdmin }) => isAdmin)).toHaveLength(1);
      await api.asOwner.update(users).set({ isAdmin: false });
    }
  });

  it('has to have been on it', async () => {
    const [admin, stranger, locked] = [
      await addAdmin(api),
      await addColleague(api),
      await addAdmin(api),
    ];
    for (const method of ['POST', 'DELETE'] as const) {
      expect(await change(admin, method, stranger)).toBe('404 not_found');
      expect(await change(admin, method, { handle: 'nobody_here' })).toBe('404 not_found');
    }
    await change(admin, 'DELETE', locked);
    await api.asOwner.update(users).set({ status: 'suspended' }).where(eq(users.id, locked.id));
    expect(await change(admin, 'POST', locked)).toBe('409 is_locked');
    expect(await read(locked)).toEqual({ isAdmin: false, isTakenOff: true });
  });
});

describe('the list of the team', () => {
  it('says who is on it, since when, and whose second step is set up', async () => {
    const admin = await addAdmin(api, { displayName: 'Alex Kim' });
    const pat = await addColleague(api, {}, { displayName: 'Pat Rivera' });
    const former = await addAdmin(api, { displayName: 'Morgan Diaz' });
    await addColleague(api, {}, { displayName: 'Not on it' });
    await join(pat);
    await change(admin, 'DELETE', former);
    const line = {
      status: 'active',
      takenOffAt: null,
      hasSecondStep: true,
      isFromMicrosoft: false,
      isYou: false,
    };
    const time = expect.stringMatching(/^\d{4}-/) as string;
    expect(await list(admin)).toEqual([
      // Made an admin by hand, without a line in the history.
      {
        ...line,
        handle: admin.handle,
        displayName: 'Alex Kim',
        email: admin.email,
        since: null,
        isYou: true,
      },
      {
        ...line,
        handle: pat.handle,
        displayName: 'Pat Rivera',
        email: pat.email,
        since: time,
        hasSecondStep: false,
        isFromMicrosoft: true,
      },
      {
        ...line,
        handle: former.handle,
        displayName: 'Morgan Diaz',
        email: former.email,
        since: null,
        takenOffAt: time,
      },
    ]);
    await addSecondStep(api, pat);
    expect((await list(admin)).map(({ hasSecondStep }) => hasSecondStep)).toEqual([
      true,
      true,
      true,
    ]);
  });
});
