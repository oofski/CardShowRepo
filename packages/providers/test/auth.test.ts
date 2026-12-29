import { createHmac, randomUUID } from 'node:crypto';

import { exportJWK, exportSPKI, generateKeyPair, importJWK } from 'jose';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  type AuthProvider,
  createSupabaseAuth,
  InvalidTokenError,
  ProviderUnavailableError,
} from '../src/index.ts';
import { type FakeAuth, startFakeAuth } from '../src/testing/index.ts';

let server: FakeAuth;
let auth: AuthProvider;
beforeEach(async () => {
  server = await startFakeAuth();
  auth = createSupabaseAuth({ url: server.url, publishableKey: 'sb_publishable_test' });
});
afterEach(async () => {
  vi.useRealTimers();
  await server.close();
});

async function outcome(work: Promise<unknown>): Promise<string> {
  try {
    await work;
    return 'accepted';
  } catch (error) {
    if (error instanceof InvalidTokenError) return 'invalid';
    if (error instanceof ProviderUnavailableError) return 'unavailable';
    return String(error);
  }
}
const now = () => Math.floor(Date.now() / 1000);
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

const claimsWithCode = () => server.claimsFor(server.addUser({ hasSecondFactor: true }));

describe('verifyToken', () => {
  it('returns who signed in, with the plus that Supabase leaves out of a phone number', async () => {
    const user = server.addUser({ email: 'a@example.com', phone: '+12025550100' });
    expect(await auth.verifyToken(await server.tokenFor(user))).toEqual({
      userId: user.id,
      email: 'a@example.com',
      phone: '+12025550100',
      hasSecondFactor: false,
      cameWithMicrosoft: false,
      signedInAt: expect.any(Date) as Date,
      issuedAt: expect.any(Date) as Date,
    });
    const empty = server.addUser({ email: null, phone: null });
    expect(await auth.verifyToken(await server.tokenFor(empty))).toEqual({
      userId: empty.id,
      email: null,
      phone: null,
      hasSecondFactor: false,
      cameWithMicrosoft: false,
      signedInAt: expect.any(Date) as Date,
      issuedAt: expect.any(Date) as Date,
    });
  });

  it('says whether there was a second factor, and takes nothing else for one', async () => {
    const claims = claimsWithCode();
    const check = async (aal: unknown) =>
      (await auth.verifyToken(await server.sign({ ...claims, aal }))).hasSecondFactor;
    expect(await check('aal2')).toBe(true);
    for (const aal of ['aal1', 'aal3', 'AAL2', '', undefined, null, 2, ['aal2']]) {
      expect([aal, await check(aal)]).toEqual([aal, false]);
    }
  });

  it.each([
    { ago: '11 hours and 59 minutes', minutes: 11 * 60 + 59, counts: true },
    { ago: '12 hours and 1 minute', minutes: 12 * 60 + 1, counts: false },
    { ago: '90 days', minutes: 90 * 24 * 60, counts: false },
  ])('a code from $ago ago counts: $counts', async ({ minutes, counts }) => {
    const code = { method: 'totp', timestamp: now() - minutes * 60 };
    // The session was renewed a moment ago, and the password was typed again.
    const amr = [code, { method: 'password', timestamp: now() }];
    const token = await server.sign({ ...claimsWithCode(), amr });
    expect((await auth.verifyToken(token)).hasSecondFactor).toBe(counts);
  });

  it('says whether this sign-in came from Microsoft, and not only another one of the same person', async () => {
    const claims = server.claimsFor(server.addUser({ microsoft: 'pat@dealt.example' }));
    const check = async (changes: Record<string, unknown>) =>
      (await auth.verifyToken(await server.sign({ ...claims, ...changes }))).cameWithMicrosoft;
    const amr = (method: string) => ({ amr: [{ method, timestamp: now() }] });
    expect(await check({})).toBe(true);
    expect(await check({ amr: [...amr('totp').amr, ...amr('oauth').amr] })).toBe(true);
    // Another phone where they came with a code: once the two are one account, its next token names Microsoft too.
    expect(await check(amr('otp'))).toBe(false);
    expect(await check({ amr: undefined })).toBe(false);
    for (const app_metadata of [
      undefined,
      null,
      {},
      { provider: 'azure' },
      { providers: ['google'] },
      { providers: 'azure' },
      { providers: ['Azure', 'azure '] },
    ]) {
      expect([app_metadata, await check({ app_metadata })]).toEqual([app_metadata, false]);
    }
    // They can write this themselves.
    const user_metadata = { providers: ['azure'], provider: 'azure' };
    expect(await check({ app_metadata: { providers: ['email'] }, user_metadata })).toBe(false);
  });

  it('takes the newest code, and nothing that is not one', async () => {
    const check = async (amr: unknown) =>
      (await auth.verifyToken(await server.sign({ ...claimsWithCode(), amr }))).hasSecondFactor;
    const [old, fresh] = [now() - 13 * 3_600, now()].map((timestamp) => ({
      method: 'totp',
      timestamp,
    }));
    expect(await check([old, fresh])).toBe(true);
    expect(await check([fresh, old])).toBe(true);
    for (const amr of [
      undefined,
      null,
      [],
      'totp',
      ['totp'],
      [{ method: 'totp' }],
      [{ method: 'totp', timestamp: 'now' }],
      [{ method: 'password', timestamp: now() }],
      [old],
    ]) {
      expect([amr, await check(amr)]).toEqual([amr, false]);
    }
  });

  it('knows when a phone was signed in, also from a token that was renewed since', async () => {
    const claims = server.claimsFor(server.addUser());
    const [then, iat] = [now() - 3 * 24 * 3_600, now()];
    const read = async (amr: unknown) =>
      auth.verifyToken(await server.sign({ ...claims, iat, amr }));
    const [mail, code] = [
      { method: 'otp', timestamp: then },
      { method: 'totp', timestamp: iat - 60 },
    ];
    for (const amr of [[mail], [mail, code], [code, mail]]) {
      const { signedInAt, issuedAt } = await read(amr);
      expect([signedInAt, issuedAt]).toEqual([then, iat].map((time) => new Date(time * 1_000)));
    }
    expect((await read(undefined)).signedInAt).toEqual(new Date(iat * 1_000));
  });

  it('refuses claims that are missing or not for us', async () => {
    const good = server.claimsFor(server.addUser());
    const without = (name: string) => ({ ...good, [name]: undefined });
    const cases = {
      expired: { ...good, exp: now() - 60 },
      'no expiry': without('exp'),
      'no user': without('sub'),
      'no issuer': without('iss'),
      'no audience': without('aud'),
      'another project': { ...good, iss: 'https://other.supabase.co/auth/v1' },
      'another audience': { ...good, aud: 'other' },
      'a service key': { ...good, role: 'service_role' },
      'the anonymous key': { ...good, role: 'anon' },
      'an anonymous user': { ...good, is_anonymous: true },
      "another company's app": { ...good, client_id: randomUUID() },
      'a user id that is not one': { ...good, sub: `' or 1=1` },
    };
    const outcomes = Object.entries(cases).map(async ([name, claims]) => [
      name,
      await outcome(server.sign(claims).then(auth.verifyToken)),
    ]);
    expect(Object.fromEntries(await Promise.all(outcomes))).toEqual(
      Object.fromEntries(Object.keys(cases).map((name) => [name, 'invalid'])),
    );
  });

  it('refuses forged signatures', async () => {
    const claims = server.claimsFor(server.addUser());
    const [header = '', payload = '', signature = ''] = (await server.sign(claims)).split('.');
    const foreign = await generateKeyPair('ES256', { extractable: true });
    const publicJwk = server.keys[0] ?? {};
    const publicKey = await importJWK(publicJwk, 'ES256');
    if (publicKey instanceof Uint8Array) throw new TypeError('not a key pair');
    const withSecret = (secret: string) => {
      const start = `${encode({ alg: 'HS256', kid: 'key-1' })}.${payload}`;
      return `${start}.${createHmac('sha256', secret).update(start).digest('base64url')}`;
    };
    const cases = {
      'no signature': `${encode({ alg: 'none', kid: 'key-1' })}.${payload}.`,
      'our public key as a shared secret': withSecret(await exportSPKI(publicKey)),
      'our public JWK as a shared secret': withSecret(JSON.stringify(publicJwk)),
      'changed content': `${header}.${encode({ ...claims, sub: randomUUID() })}.${signature}`,
      'another key with our key id': await server.sign(claims, {}, foreign.privateKey),
      'a key in the token itself': await server.sign(
        claims,
        { kid: 'x', jwk: await exportJWK(foreign.publicKey) },
        foreign.privateKey,
      ),
      'an unknown key id': await server.sign(claims, { kid: 'x' }),
      nothing: '',
      text: 'abc',
      dots: '..',
    };
    const outcomes = Object.entries(cases).map(async ([name, token]) => [
      name,
      await outcome(auth.verifyToken(token)),
    ]);
    expect(Object.fromEntries(await Promise.all(outcomes))).toEqual(
      Object.fromEntries(Object.keys(cases).map((name) => [name, 'invalid'])),
    );
  });

  it('refuses an algorithm that we have not chosen, even with a key of the provider', async () => {
    const { publicKey, privateKey } = await generateKeyPair('ES384', { extractable: true });
    server.keys.push({ ...(await exportJWK(publicKey)), kid: 'key-2', alg: 'ES384', use: 'sig' });
    const claims = server.claimsFor(server.addUser());
    const token = await server.sign(claims, { alg: 'ES384', kid: 'key-2' }, privateKey);
    expect(await outcome(auth.verifyToken(token))).toBe('invalid');
  });

  it.each(['down', 'error', 'html'] as const)(
    'does not blame the caller when the provider is %s, and recovers at once',
    async (mode) => {
      const token = await server.tokenFor(server.addUser());
      server.mode = mode;
      expect(await outcome(auth.verifyToken(token))).toBe('unavailable');
      server.mode = 'ok';
      expect(await outcome(auth.verifyToken(token))).toBe('accepted');
    },
  );

  it('asks a provider that does not answer once in ten seconds, also without any keys', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const token = await server.tokenFor(server.addUser());
    const check = () => outcome(auth.verifyToken(token));
    server.mode = 'silent';
    expect(await Promise.all([check(), check()])).toEqual(['unavailable', 'unavailable']);
    const start = performance.now();
    vi.setSystemTime(Date.now() + 9_000);
    expect(await check()).toBe('unavailable');
    expect(performance.now() - start).toBeLessThan(1_000); // and not three seconds each
    server.mode = 'ok';
    vi.setSystemTime(Date.now() + 1_000);
    expect(await check()).toBe('accepted');
    expect(server.requests).toEqual({ '/.well-known/jwks.json': 2 });
  });

  it('keeps the keys for 10 minutes, so a short outage goes unnoticed and a revoked key stops', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const user = server.addUser();
    expect(await outcome(auth.verifyToken(await server.tokenFor(user)))).toBe('accepted');
    server.mode = 'down';
    vi.setSystemTime(Date.now() + 9 * 60_000);
    expect(await outcome(auth.verifyToken(await server.tokenFor(user)))).toBe('accepted');
    server.mode = 'ok';
    server.keys = server.keys.map((key) => ({ ...key, kid: 'key-2' }));
    vi.setSystemTime(Date.now() + 2 * 60_000);
    expect(await outcome(auth.verifyToken(await server.tokenFor(user)))).toBe('invalid');
  });
});

describe('the keys while Supabase is away', () => {
  const MINUTE = 60_000;
  const KEYS = '/.well-known/jwks.json';
  const pass = (ms: number) => vi.setSystemTime(Date.now() + ms);
  let token: () => Promise<string>;
  const check = async () => outcome(auth.verifyToken(await token()));
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const user = server.addUser();
    token = () => server.tokenFor(user);
    await auth.verifyToken(await token()); // so it has the keys
  });

  it.each(['down', 'error', 'html'] as const)(
    'count for an hour when it is %s, and then nobody gets in until it is back',
    async (mode) => {
      server.mode = mode;
      pass(11 * MINUTE);
      const people = await Promise.all(Array.from({ length: 20 }, check));
      expect(people).toEqual(people.map(() => 'accepted'));
      pass(48 * MINUTE);
      expect(await check()).toBe('accepted');
      pass(MINUTE);
      expect(await check()).toBe('unavailable');
      server.mode = 'ok';
      expect(await check()).toBe('accepted');
    },
  );

  it('are asked for once in ten seconds, however many people come', async () => {
    server.mode = 'down';
    pass(11 * MINUTE);
    server.requests = {};
    for (let second = 0; second < 60; second += 1) {
      const people = await Promise.all(Array.from({ length: 5 }, check));
      expect(people).toEqual(people.map(() => 'accepted'));
      pass(1_000);
    }
    expect(server.requests[KEYS]).toBe(6);
  });

  it('do not make people wait for a server that does not answer', async () => {
    server.mode = 'silent';
    pass(11 * MINUTE);
    const first = check(); // finds out, for three seconds
    await expect.poll(() => server.requests[KEYS]).toBe(2);
    const start = performance.now();
    expect(await Promise.all([check(), check()])).toEqual(['accepted', 'accepted']);
    expect(performance.now() - start).toBeLessThan(500);
    expect(await first).toBe('accepted');
  });

  it('are the new ones as soon as it is back, and a revoked one stops', async () => {
    server.mode = 'down';
    pass(30 * MINUTE);
    expect(await check()).toBe('accepted');
    server.mode = 'ok';
    server.keys = server.keys.map((key) => ({ ...key, kid: 'key-2' }));
    pass(9_000);
    expect(await check()).toBe('accepted');
    pass(2_000);
    expect(await check()).toBe('invalid');
  });

  it('are not asked for again with each made-up key id', async () => {
    const claims = server.claimsFor(server.addUser());
    const tryMadeUp = async (id: string) =>
      outcome(auth.verifyToken(await server.sign(claims, { kid: id })));
    server.requests = {};
    for (let i = 0; i < 50; i += 1) expect(await tryMadeUp(`fresh ${i}`)).toBe('invalid');
    expect(server.requests[KEYS] ?? 0).toBe(0);
    pass(MINUTE);
    for (let i = 0; i < 50; i += 1) expect(await tryMadeUp(`later ${i}`)).toBe('invalid');
    expect(server.requests[KEYS]).toBe(1);

    // Nobody knows now whether the id is new or made up, so nobody is told to sign in again.
    server.mode = 'down';
    server.requests = {};
    pass(MINUTE);
    for (let i = 0; i < 50; i += 1) expect(await tryMadeUp(`away ${i}`)).toBe('unavailable');
    expect(server.requests[KEYS]).toBe(1);
    expect(await check()).toBe('accepted');

    server.requests = {};
    pass(11 * MINUTE); // the known ones are old as well
    expect(await tryMadeUp('old')).toBe('unavailable');
    expect(server.requests[KEYS]).toBe(1);
  });

  it('take in a new one at once, when a token has it', async () => {
    const { publicKey, privateKey } = await generateKeyPair('ES256', { extractable: true });
    server.keys.push({ ...(await exportJWK(publicKey)), kid: 'key-2', alg: 'ES256', use: 'sig' });
    const claims = server.claimsFor(server.addUser());
    const renewed = await server.sign(claims, { kid: 'key-2' }, privateKey);
    pass(31_000);
    expect(await outcome(auth.verifyToken(renewed))).toBe('accepted');
  });
});

describe('checkSession', () => {
  it('accepts a session that goes on, and refuses one that is over although its token is good', async () => {
    const user = server.addUser();
    const token = await server.tokenFor(user);
    expect(await outcome(auth.checkSession(token))).toBe('accepted');
    server.removeUser(user);
    expect(await outcome(auth.verifyToken(token))).toBe('accepted');
    expect(await outcome(auth.checkSession(token))).toBe('invalid');
  });

  it.each(['down', 'error', 'html', 'wrong key'] as const)(
    'does not say that it is over when Supabase says %s',
    async (mode) => {
      const token = await server.tokenFor(server.addUser());
      server.mode = mode;
      expect(await outcome(auth.checkSession(token))).toBe('unavailable');
    },
  );
});

describe('endSessions', () => {
  it('ends every sign-in of this person, and nobody else is signed out', async () => {
    const [user, other] = [server.addUser(), server.addUser()];
    const tokens = await Promise.all([user, user, other].map(server.tokenFor));
    const [mine = ''] = tokens;
    await auth.endSessions(mine);
    const outcomes = tokens.map((token) => outcome(auth.checkSession(token)));
    expect(await Promise.all(outcomes)).toEqual(['invalid', 'invalid', 'accepted']);
    // The answer got lost, and the app asks once more.
    expect(await outcome(auth.endSessions(mine))).toBe('accepted');
  });

  it('wants a new token when this one is too old: then nothing has ended', async () => {
    const claims = server.claimsFor(server.addUser());
    const old = await server.sign({ ...claims, exp: now() - 5 });
    expect(await outcome(auth.verifyToken(old))).toBe('accepted'); // our clocks can differ
    expect(await outcome(auth.endSessions(old))).toBe('invalid');
    expect(await outcome(auth.checkSession(await server.sign(claims)))).toBe('accepted');
  });

  it.each(['down', 'error', 'html', 'wrong key'] as const)(
    'fails when Supabase says %s',
    async (mode) => {
      const token = await server.tokenFor(server.addUser());
      server.mode = mode;
      expect(await outcome(auth.endSessions(token))).toBe('unavailable');
    },
  );
});

describe('fetchConfirmedContacts', () => {
  it('leaves out what is not confirmed, whatever the user wrote about themselves', async () => {
    const user = server.addUser({ email: 'a@example.com', phone: '+12025550100' });
    const token = await server.tokenFor(user);
    const date = new Date('2026-01-02T03:04:05.678Z');
    expect(await auth.fetchConfirmedContacts(token)).toEqual({
      email: 'a@example.com',
      emailConfirmedAt: date,
      phone: '+12025550100',
      phoneConfirmedAt: date,
    });
    user.phoneConfirmed = false;
    user.emailConfirmed = false;
    expect(await auth.fetchConfirmedContacts(token)).toEqual({
      email: null,
      emailConfirmedAt: null,
      phone: null,
      phoneConfirmedAt: null,
    });
  });

  it('refuses a user who was deleted, although their token is still valid', async () => {
    const user = server.addUser();
    const token = await server.tokenFor(user);
    server.removeUser(user);
    expect(await outcome(auth.verifyToken(token))).toBe('accepted');
    expect(await outcome(auth.fetchConfirmedContacts(token))).toBe('invalid');
  });

  it.each(['error', 'wrong key'] as const)(
    'does not blame the caller when Supabase says %s',
    async (mode) => {
      const token = await server.tokenFor(server.addUser());
      server.mode = mode;
      expect(await outcome(auth.fetchConfirmedContacts(token))).toBe('unavailable');
    },
  );
});

describe('fetchMicrosoftContacts', () => {
  const ask = async (values: Parameters<FakeAuth['addUser']>[0]) =>
    auth.fetchMicrosoftContacts(await server.tokenFor(server.addUser(values)));

  // As a yes, a 1 or a text: Supabase hands on what Microsoft has written.
  it.each([true, 1, 'true', '1'])(
    'gives the confirmed address that Microsoft has named too, and stands up for with %j',
    async (vouched) => {
      const user = { email: 'pat@dealt.example', microsoft: 'Pat@Dealt.Example', vouched };
      expect(await ask({ ...user, phone: '+15555550123' })).toEqual({
        email: 'pat@dealt.example',
        emailConfirmedAt: expect.any(Date) as Date,
        phone: '+15555550123',
        phoneConfirmedAt: expect.any(Date) as Date,
      });
    },
  );

  it.each([undefined, null, false, 0, 'false', '0', '', 'yes', [true], {}])(
    'gives nothing when Microsoft says %j about the domain of the address',
    async (vouched) => {
      const user = { email: 'pat@dealt.example', microsoft: 'pat@dealt.example', vouched };
      expect(await ask(user)).toBeUndefined();
    },
  );

  it.each([
    ['never came from there', { microsoft: null }],
    ['has another address there', { microsoft: 'pat@example.com' }],
    ['has no address any more', { email: null }],
    ['has not confirmed the address', { emailConfirmed: false }],
  ])('gives nothing for somebody who %s', async (_who, values) => {
    const user = { email: 'pat@dealt.example', microsoft: 'pat@dealt.example', ...values };
    expect(await ask(user)).toBeUndefined();
  });

  it('refuses a sign-in that is over', async () => {
    const user = server.addUser({ microsoft: 'pat@dealt.example' });
    const token = await server.tokenFor(user);
    server.removeUser(user);
    expect(await outcome(auth.fetchMicrosoftContacts(token))).toBe('invalid');
  });
});

describe('endOtherSessions', () => {
  it('ends every sign-in of this person but this one', async () => {
    const [user, other] = [server.addUser(), server.addUser()];
    const [mine, lost, theirs] = [
      await server.tokenFor(user),
      await server.tokenFor(user),
      await server.tokenFor(other),
    ];
    await auth.endOtherSessions(mine);
    expect(await outcome(auth.checkSession(mine))).toBe('accepted');
    expect(await outcome(auth.checkSession(lost))).toBe('invalid');
    expect(await outcome(auth.checkSession(theirs))).toBe('accepted');
  });
});

describe('findProblems', () => {
  it('finds nothing in a good setup', async () => {
    expect(await auth.findProblems()).toEqual([]);
  });

  it('finds what would lock everyone out or skip a confirmation', async () => {
    server.keys = [];
    const external = { anonymous_users: true };
    server.settings = { mailer_autoconfirm: true, phone_autoconfirm: true, external };
    expect(await auth.findProblems()).toHaveLength(4);
  });
});
