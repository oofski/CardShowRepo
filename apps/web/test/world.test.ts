import { globSync, readFileSync } from 'node:fs';

import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { Auth } from '../src/auth/session.ts';
import { forgetAnswers } from '../src/forget-answers.ts';
import { type Side, sideOf } from '../src/side.ts';
import type { Testing } from '../src/world.ts';
import { pretendBrowser } from './browser.ts';

// Testing mode on the phone (D73): who somebody is, where their requests go, and what they find on this phone.

const OWN = '11111111-1111-4111-8111-111111111111';
const BUYER = '22222222-2222-4222-8222-222222222222';
const SELLER = '33333333-3333-4333-8333-333333333333';
const API = 'https://api.example.com';
const HOUR = 60 * 60_000;
const FAR = Number.MAX_SAFE_INTEGER;

const sessionOf = (userId: string, more = {}) =>
  JSON.stringify({
    accessToken: 'own-token',
    refreshToken: 'own-refresh',
    renewAt: FAR,
    endsAt: FAR,
    userId,
    ...more,
  });
const recordOf = (more: Partial<Testing> = {}): string =>
  JSON.stringify({
    by: OWN,
    side: 'buyer',
    buyer: BUYER,
    seller: SELLER,
    buyerEmail: 'buyer-222222@example.com',
    since: Date.now(),
    ...more,
  });

/** What stays on the phone from one page to the next. */
let kept: Record<string, string> = {};
/** The same for one tab. */
let tab: Record<string, string> = {};
/** The addresses that the page has gone on to. */
let went: string[] = [];
/** Every request, as "GET <address>", and what comes back. */
let sent: string[] = [];
let answers: Response[] = [];
beforeEach(() => {
  tab = pretendBrowser();
  vi.stubGlobal('sessionStorage', tab);
  kept = pretendBrowser({ session: sessionOf(OWN) });
  [went, sent, answers] = [[], [], []];
  vi.stubGlobal('fetch', async (url: URL | string, { method, headers }: RequestInit) => {
    const token = new Headers(headers).get('authorization');
    sent.push(`${method} ${String(url)}${token === null ? '' : ` as ${token}`}`);
    return answers.shift() ?? Response.json({});
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** A new page of the app. Nothing is in its memory, and what the page before has kept is still on the phone. */
async function openPage(address = '/cards') {
  const { pathname, search, hash } = new URL(address, 'https://app.example.com');
  vi.stubGlobal('location', { pathname, search, hash, replace: (to: string) => went.push(to) });
  vi.stubGlobal('history', { state: null });
  vi.resetModules();
  const [world, session, { createCall }, own, steps, passed, person, start] = await Promise.all([
    import('../src/world.ts'),
    import('../src/auth/session.ts'),
    import('../src/api/call.ts'),
    import('../src/kept.ts'),
    import('../src/auth/steps.ts'),
    import('../src/capture/passed-on.ts'),
    import('../src/person.tsx'),
    import('../src/start-testing.ts'),
  ]);
  const { tidy } = await import('../src/tidy.ts');
  world.testing(); // <App> asks for it before anything else
  const auth = session.createAuth({ url: 'https://auth.example.com', key: '' });
  const call = createCall({ apiUrl: API, token: auth.token });
  const startTesting = (next: Testing) => start.startTesting(next, world.write);
  /** What each page does before it shows anything. false: it goes on to another one. */
  const settle = () => tidy(session.signedInId());
  return { world, session, own, steps, passed, person, auth, call, settle, startTesting };
}
const refusal = (status: number, code: string, details?: object[]) =>
  Response.json({ error: { code, message: 'Words', requestId: 'r', details } }, { status });

test('without a record everything is as it was', async () => {
  const { world, session, auth, call, own, settle } = await openPage();
  expect(world.testing()).toBeUndefined();
  await expect(settle()).resolves.toBe(true);
  await call('GET /v1/me');
  expect(sent).toEqual([`GET ${API}/v1/me as Bearer own-token`]);
  expect(session.signedInId()).toBe(OWN);
  expect(auth.read()?.userId).toBe(OWN);
  own.writeOwn('draft', 'hello');
  expect(kept[`u:${OWN}:draft`]).toBe('"hello"');
  expect(went).toEqual([]);
});

test('each request says in its address who somebody is, with their own sign-in', async () => {
  for (const [side, person] of [
    ['buyer', BUYER],
    ['seller', SELLER],
  ] as const) {
    kept['testing'] = recordOf({ side });
    const { auth, call, session, settle } = await openPage();
    await expect(settle()).resolves.toBe(true);
    expect(session.signedInId()).toBe(person);
    expect(auth.read()).toMatchObject({ userId: person, accessToken: 'own-token' });
    sent = [];
    await call('GET /v1/items/{itemId}', { path: { itemId: 'v1' } });
    await call('GET /v1/listings', { query: { q: '/v1/cards', limit: 24 } });
    await call('POST /v1/threads', { body: { itemId: 'i', body: 'Hello' } });
    expect(sent).toEqual([
      `GET ${API}/v1/testing/${person}/items/v1 as Bearer own-token`,
      `GET ${API}/v1/testing/${person}/listings?q=%2Fv1%2Fcards&limit=24 as Bearer own-token`,
      `POST ${API}/v1/testing/${person}/threads as Bearer own-token`,
    ]);
  }
});

test('so does the second try, and in between only the own sign-in is renewed', async () => {
  kept['testing'] = recordOf();
  const { auth, call } = await openPage();
  answers = [
    refusal(401, 'sign_in_required'),
    Response.json({
      access_token: 'next-token',
      refresh_token: 'next-refresh',
      expires_in: 3_600,
      user: { id: OWN },
    }),
    Response.json({ id: BUYER }),
  ];
  await expect(call('GET /v1/me')).resolves.toEqual({ id: BUYER });
  expect(sent).toEqual([
    `GET ${API}/v1/testing/${BUYER}/me as Bearer own-token`,
    'POST https://auth.example.com/token?grant_type=refresh_token',
    `GET ${API}/v1/testing/${BUYER}/me as Bearer next-token`,
  ]);
  // The record is still that of the admin, and to the app it is still the test buyer.
  expect(JSON.parse(kept['session'] ?? '')).toMatchObject({
    userId: OWN,
    accessToken: 'next-token',
  });
  expect(auth.read()).toMatchObject({ userId: BUYER, accessToken: 'next-token' });
  expect(went).toEqual([]);
});

test('a refusal has the plain name of the route, for its text', async () => {
  kept['testing'] = recordOf();
  const { call } = await openPage();
  answers = [refusal(409, 'offer_open')];
  const route = 'POST /v1/items/{itemId}/offers';
  await expect(
    call(route, { path: { itemId: 'i' }, body: { amountCents: 1, channel: 'booth' } }),
  ).rejects.toMatchObject({ route, code: 'offer_open' });
  expect(went).toEqual([]);
});

test('with the own token nothing changes the sign-in of the admin', async () => {
  kept['testing'] = recordOf();
  const { auth } = await openPage();
  const before = { ...kept };
  const to = { email: 'a@example.com' };
  const tokens = { access_token: 'x', refresh_token: 'x', expires_in: 9, user: { id: BUYER } };
  for (const work of [
    () => auth.sendCode(to),
    () => auth.confirmCode(to, '12345678'),
    () => auth.addContact(to),
    () => auth.confirmContact(to, '12345678'),
    () => auth.endSession(),
    () => auth.ask('GET', '/user'),
    async () => auth.take(tokens),
  ]) {
    await expect(work()).rejects.toThrow('testing');
  }
  expect(sent).toEqual([]);
  expect(kept).toEqual(before);
});

test('to forget somebody ends the testing, and never the own sign-in', async () => {
  kept['testing'] = recordOf();
  const { auth } = await openPage();
  const { session } = kept;
  auth.forget();
  expect(kept).toEqual({ session });
  expect(went).toEqual(['/admin']);
});

test('the own sign-in has ended elsewhere: nobody is there any more', async () => {
  kept['testing'] = recordOf();
  const { auth, call, session, world } = await openPage();
  answers = [refusal(401, 'sign_in_required', [{ path: '/authorization', issue: 'signed_out' }])];
  await expect(call('GET /v1/me')).rejects.toMatchObject({ code: 'sign_in_required' });
  expect(kept['session']).toBeUndefined();
  expect(auth.read()).toBeUndefined();
  expect(session.signedInId()).toBeUndefined();
  // What this page still asks goes to the world that it shows, and never to the real one.
  await call('GET /v1/listings');
  expect(sent.at(-1)).toBe(`GET ${API}/v1/testing/${BUYER}/listings`);
  expect(world.testing()).toMatchObject({ buyer: BUYER });

  const next = await openPage();
  expect(next.world.testing()).toBeUndefined();
  await expect(next.settle()).resolves.toBe(false);
  expect(kept['testing']).toBeUndefined();
  expect(went).toEqual(['/admin?testing=over']);
});

test('somebody else has signed in on this phone: they hear nothing of it', async () => {
  kept['testing'] = recordOf();
  const { auth } = await openPage();
  kept['session'] = sessionOf('kim');
  expect(auth.read()).toBeUndefined();

  const next = await openPage();
  expect(next.auth.read()?.userId).toBe('kim');
  await expect(next.settle()).resolves.toBe(true);
  expect(kept['testing']).toBeUndefined();
  expect(went).toEqual([]);
});

test('it ends 12 hours after it began, when the app is opened then', async () => {
  vi.useFakeTimers();
  kept['testing'] = recordOf();
  vi.advanceTimersByTime(12 * HOUR - 1);
  const { world } = await openPage();
  expect(world.testing()).toBeDefined();
  vi.advanceTimersByTime(1);
  expect(world.testing()).toBeDefined(); // the page that is open stays what it is

  const next = await openPage('/items/i?from=list');
  expect(next.world.testing()).toBeUndefined();
  await expect(next.settle()).resolves.toBe(false);
  expect(went).toEqual(['/admin?testing=over']);
  expect(kept['testing']).toBeUndefined();

  // A clock that was put right by a second is no reason.
  kept['testing'] = recordOf({ since: Date.now() + 1_000 });
  expect((await openPage()).world.testing()).toBeDefined();
});

test('a record that makes no sense is no testing, and holds up nobody', async () => {
  for (const text of ['', '{', 'null', '7', '{}', '[]', JSON.stringify({ by: OWN })]) {
    kept['testing'] = text;
    went = [];
    const { world, call, settle } = await openPage();
    expect({ text, now: world.testing() }).toEqual({ text, now: undefined });
    await settle();
    expect(kept['testing']).toBeUndefined();
    sent = [];
    await call('GET /v1/me');
    expect(sent).toEqual([`GET ${API}/v1/me as Bearer own-token`]);
  }
});

test.each([
  ['any request', 'GET /v1/listings', () => refusal(403, 'testing_over')],
  ['the question who somebody is', 'GET /v1/me', () => refusal(404, 'not_found')],
] as const)('the server says at %s that it is over', async (_what, route, answer) => {
  kept['testing'] = recordOf();
  const { call } = await openPage();
  answers = [answer(), answer()];
  await expect(call(route)).rejects.toMatchObject({ route });
  await expect(call(route)).rejects.toMatchObject({ route });
  expect(kept['testing']).toBeUndefined();
  expect(went[0]).toBe('/admin?testing=over');
});

test('something that is not there does not end it, and as oneself nothing of this happens', async () => {
  kept['testing'] = recordOf();
  const { call } = await openPage();
  answers = [refusal(404, 'not_found'), refusal(403, 'not_allowed')];
  await expect(call('GET /v1/listings')).rejects.toMatchObject({ code: 'not_found' });
  await expect(call('GET /v1/me')).rejects.toMatchObject({ code: 'not_allowed' });
  expect(kept['testing']).toBeDefined();

  delete kept['testing'];
  const own = await openPage();
  answers = [refusal(404, 'not_found'), refusal(403, 'testing_over')];
  await expect(own.call('GET /v1/me')).rejects.toMatchObject({ code: 'not_found' });
  await expect(own.call('GET /v1/listings')).rejects.toMatchObject({ code: 'testing_over' });
  expect(went).toEqual([]);
});

test('a late answer of an old page does not end what another tab has begun', async () => {
  kept['testing'] = recordOf();
  const { call, world } = await openPage();
  expect(world.hasMoved()).toBe(false);
  const next = recordOf({ side: 'seller' });
  kept['testing'] = next;
  expect(world.hasMoved()).toBe(true);
  answers = [refusal(403, 'testing_over')];
  await expect(call('GET /v1/listings')).rejects.toMatchObject({ code: 'testing_over' });
  expect(sent.at(-1)).toContain(`/v1/testing/${BUYER}/listings`); // where that page belongs
  expect(kept['testing']).toBe(next);
  expect(went).toEqual([]);
});

test('starting, switching and stopping open a new page, and other tabs notice each of them', async () => {
  const [mine, other] = [await openPage(), await openPage('/inventory')];
  for (const { settle } of [mine, other]) await settle();
  const record = JSON.parse(recordOf()) as Testing;
  mine.startTesting(record);
  expect(went).toEqual(['/cards']);
  expect(JSON.parse(kept['testing'] ?? '')).toEqual(record);
  expect([mine.world.hasMoved(), other.world.hasMoved()]).toEqual([false, true]);
  // Until the new page is there, the old one stays what it was.
  expect(mine.auth.read()?.userId).toBe(OWN);

  const next = await openPage();
  next.startTesting({ ...record, side: 'seller' });
  expect(went.at(-1)).toBe('/inventory');
  expect(next.auth.read()?.userId).toBe(BUYER);

  const last = await openPage('/inventory');
  expect(last.auth.read()?.userId).toBe(SELLER);
  last.world.stopTesting('/items/i');
  expect(went.at(-1)).toBe('/items/i');
  expect(kept['testing']).toBeUndefined();
  last.world.stopTesting();
  expect(went.at(-1)).toBe('/admin');
});

test('real news that was tapped while the app was closed opens as oneself', async () => {
  kept['testing'] = recordOf();
  const { world, auth, settle } = await openPage('/news?id=n#own');
  expect(world.testing()).toBeUndefined();
  expect(auth.read()?.userId).toBe(OWN);
  await expect(settle()).resolves.toBe(true);
  expect(kept['testing']).toBeUndefined();
  expect(went).toEqual([]);
});

const things = (page: Awaited<ReturnType<typeof openPage>>, word: string) => {
  const { own, steps, passed } = page;
  own.writeOwn('draft', word);
  own.writeMe({ handle: word });
  own.writeCopied({ sellerId: word });
  own.writeSettings({ appName: word });
  steps.saveSignIn({ next: `/items/${word}` });
  passed.passOn({ grader: 'PSA', certNumber: '41852963' });
};

test('each world has a room of its own on the phone, and neither finds the other one', async () => {
  things(await openPage(), 'mine');
  kept['phone:show'] = '"dallas"';
  kept['phone:ahead'] = '5';
  const before = { kept: { ...kept }, tab: { ...tab } };

  kept['testing'] = recordOf();
  const { own, steps, passed, world } = await openPage();
  expect(own.readOwn('draft')).toBeUndefined();
  expect(own.readMe()).toBeUndefined();
  expect(own.readCopied()).toBeUndefined();
  expect(own.readSettings()).toBeUndefined();
  expect(steps.readSignIn()).toBeUndefined();
  expect(passed.peek()).toBeUndefined();
  expect(world.inRoom('copy')).toBe('testing-copy');

  things({ ...(await openPage()) }, 'theirs');
  const added = Object.keys({ ...kept, ...tab }).filter(
    (key) => !(key in before.kept) && !(key in before.tab) && key !== 'testing',
  );
  expect(added.toSorted()).toEqual(
    [
      `testing-u:${BUYER}:copy`,
      `testing-u:${BUYER}:draft`,
      `testing-u:${BUYER}:me`,
      'testing-passed-on',
      'testing-settings',
      'testing-signin',
    ].toSorted(),
  );
  // What cleans in there leaves the own things alone, to the last letter.
  const inside = await openPage();
  forgetAnswers();
  inside.own.forgetOthers(SELLER);
  expect(Object.keys(kept).filter((key) => key.startsWith('testing-u:'))).toEqual([]);
  expect(kept['testing-settings']).toBeUndefined();
  expect(kept).toMatchObject(before.kept);
  expect(tab).toMatchObject(before.tab);

  // And the other way round.
  things(await openPage(), 'theirs');
  delete kept['testing'];
  const again = await openPage();
  expect(again.own.readOwn('draft')).toBe('mine');
  forgetAnswers();
  again.own.forgetOthers('kim');
  expect(kept[`testing-u:${BUYER}:draft`]).toBe('"theirs"');
  expect(kept['testing-settings']).toBeDefined();
});

test('a test buyer who gets a shop stays on the buying side until they choose', async () => {
  const record = JSON.parse(recordOf()) as Testing;
  (await openPage()).startTesting(record);
  const { own, person } = await openPage();
  const sideWith = (hasShop: boolean) => sideOf(hasShop, own.readOwn<Side>('side'));
  expect([sideWith(false), sideWith(true)]).toEqual(['buyer', 'buyer']);
  person.chooseSide('seller', true);
  expect(sideWith(true)).toBe('seller');
  person.chooseSide('buyer', true);
  expect(sideWith(true)).toBe('buyer');

  // Whoever comes back from the other one is on the bar what they are on the pages.
  person.chooseSide('seller', true);
  (await openPage()).startTesting({ ...record, side: 'seller' });
  expect(sideOf(true, (await openPage()).own.readOwn<Side>('side'))).toBe('seller');
  (await openPage()).startTesting(record);
  expect(sideOf(true, (await openPage()).own.readOwn<Side>('side'))).toBe('buyer');
  // And nothing of that is about the admin.
  expect(kept[`u:${OWN}:side`]).toBeUndefined();
});

test('the bar makes a page wait that somebody wants to leave, and nothing else does', async () => {
  kept['testing'] = recordOf();
  const { world, startTesting } = await openPage();
  let open = () => {};
  world.setLeave((next) => {
    open = next;
  });
  world.stopTesting('/items/i');
  expect(went).toEqual([]);
  expect(kept['testing']).toBeDefined();
  open();
  expect(went).toEqual(['/items/i']);
  expect(kept['testing']).toBeUndefined();
  startTesting(JSON.parse(recordOf()) as Testing);
  world.endTesting();
  expect(went).toEqual(['/items/i', '/cards', '/admin?testing=over']);
});

test('a page asks before it follows another tab, but not when somebody has signed out', async () => {
  const { world } = await openPage('/inventory');
  const { watchPerson } = await import('../src/tidy.ts');
  let userId: string | undefined = OWN;
  let hear = () => {};
  const auth = {
    read: () => (userId === undefined ? undefined : { userId }),
    subscribe: (listener: () => void) => {
      hear = listener;
      return () => {};
    },
  } as Auth;
  const asked: (() => void)[] = [];
  watchPerson(auth, (beginAnew) => asked.push(beginAnew));
  hear(); // somebody comes back to this tab, and nothing has changed
  expect(asked).toHaveLength(0);
  kept['testing'] = recordOf();
  expect(world.hasMoved()).toBe(true);
  hear();
  expect([asked.length, went]).toEqual([1, []]);
  asked[0]?.();
  expect(went).toEqual(['/cards']);
  userId = undefined;
  hear();
  expect([asked.length, went]).toEqual([1, ['/cards', '/cards']]);
});

test('with something that is not saved nobody leaves without a question, and there is only one', async () => {
  const { mayFollow, mayGo } = await import('../src/start-testing.ts');
  const answers: ((isSure: boolean) => void)[] = [];
  const texts: (string | undefined)[] = [];
  const ask = ({ text }: { text?: string }) => {
    texts.push(text);
    return new Promise<boolean>((resolve) => answers.push(resolve));
  };
  await expect(mayGo({ ask, hasUnsaved: () => false })).resolves.toBe(true);
  expect(texts).toEqual([]);
  const unsaved = { ask, hasUnsaved: () => true };
  const first = mayFollow(unsaved);
  await expect(mayFollow(unsaved)).resolves.toBe(false); // each time that they come back to the tab
  answers[0]?.(false);
  await expect(first).resolves.toBe(false);
  const next = mayGo(unsaved);
  answers[1]?.(true);
  await expect(next).resolves.toBe(true);
  expect(texts).toEqual([
    'Testing has begun or ended in another tab. Save it first, or go on without it.',
    'Save it first, or go on without it.',
  ]);
});

/** These are about the phone, the app or the admin, and nothing of a test person is in them. */
const WITHOUT_A_ROOM: Record<string, string[]> = {
  'app/error.tsx': ["'testing'", 'TRIED'], // it was loaded again in this tab
  'src/api/clock.ts': ['KEY'], // by how much the clock is wrong
  'src/app.tsx': ['TRIED'],
  'src/auth/microsoft.ts': ['KEY'], // the door for our team, which is closed while testing
  'src/auth/session.ts': ['KEY', 'ROOM'], // the sign-in of the admin, and a try whether there is room for it
  'src/forget-answers.ts': ["'testing'", 'key'], // looks at one room only, see above
  'src/kept.ts': ['key'], // made by ofPerson() and ofPhone()
  'src/offline/room.ts': ['key', 'name'],
  'src/offline/start.tsx': ['MARK'], // which version was loaded again
  'src/start-testing.ts': ['`testing-u:${next[next.side]}:side`'],
  'src/world.ts': ["'session'", 'KEY'],
};

// A new thing that somebody keeps on the phone has to be in a room too, or a test person finds it.
test('every name on the phone goes through inRoom(), or is known to need no room', () => {
  const root = new URL('../', import.meta.url);
  const isKept =
    /(?:localStorage|sessionStorage|storage|store\(\))\.(?:get|set|remove)Item\(((?:`[^`]*`|[^,()])+(?:\(\))?)|new BroadcastChannel\(((?:[^()]|\([^()]*\))+)\)|indexedDB\.\w+\(((?:[^(),]|\([^()]*\))+)/g;
  const found: Record<string, string[]> = {};
  let inRooms = 0;
  for (const file of globSync('{src,app}/**/*.{ts,tsx}', { cwd: root })) {
    const text = readFileSync(new URL(file, root), 'utf8');
    for (const [, ...names] of text.matchAll(isKept)) {
      const name = names.find((one) => one !== undefined) ?? '';
      const made =
        name.endsWith('()') && text.includes(`const ${name.slice(0, -2)} = () => inRoom('`);
      if (made || name.startsWith('inRoom(')) inRooms += 1;
      else found[file] = [...new Set([...(found[file] ?? []), name])].toSorted();
    }
  }
  expect(found).toEqual(WITHOUT_A_ROOM);
  expect(inRooms).toBeGreaterThan(12);
  const kept = readFileSync(new URL('src/kept.ts', root), 'utf8');
  for (const name of ['ofPerson = (userId: string, name: string)', 'ofPhone = (name: string)']) {
    expect(kept).toContain(`const ${name} => inRoom(\``);
  }
});
