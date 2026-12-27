/**
 * What a browser test starts from. `import { expect, test } from './person.ts'`.
 *
 *   test('...', async ({ page, people }) => {          page: the phone of a visitor
 *     const seller = await people.addSeller();         a shop with a table at a show that is on now
 *     const card = await people.addItem(seller);       for sale to everyone, $420
 *     const buyer = await people.addPerson();          with an account, email and phone confirmed
 *     const phone = await buyer.open(`/items/${card.id}`);     a phone of their own, signed in
 *     await seller.ask('GET /v1/deals');               the API as this person, without a phone
 *
 * People are made over the APIs, with words of their own: all tests of a run share one database, so look for `card.player`
 * and never count all cards. Payments are off, unless the file says `test.use({ payments: 'on' })`.
 *
 * A test fails when anything writes an error to the console, breaks our policy or asks somebody else. When that is what a
 * test wants, it takes them out itself: `expect(errors.splice(0)).toHaveLength(1)`.
 *
 * phone.ts has the bad days: cutConnection, loseAnswer, refuse, talkNonsense, reopen, and phones that are switched off.
 * Also check(page) for each new screen, and takePicture().
 */
import { createHmac, randomInt, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import { loadConfig } from '@app/config';
import { booths, createDatabase, createPool, itemPhotos, shows } from '@app/db';
import { sendTestJob } from '@app/db/testing';
import { photoKeys } from '@app/domain';
import { createSupabaseStorage } from '@app/providers';
import type { FakeCard, FakePayments } from '@app/providers/testing';
import { type BrowserContext, expect, type Page, test as base } from '@playwright/test';
import sharp from 'sharp';

import type { Routes } from '../../apps/web/src/api/schema.ts';
import type { Session } from '../../apps/web/src/auth/session.ts';
import { buyPhone, type RealPhone, watch } from './phone.ts';
import type { Site, Sites } from './web.ts';

export { expect } from '@playwright/test';
export * from './phone.ts';

type Route = keyof Routes;
type Input<R extends Route> = Routes[R]['input'];

export interface Person {
  id: string;
  email: string;
  /** The code for their next sign-in comes by mail, see readCode(). */
  handle: string;
  /** Of a seller, and of whoever works there. */
  sellerId: string;
  /** The API as this person. Throws at a refusal. */
  ask: <R extends Route>(
    route: R,
    ...input: {} extends Input<R> ? [Input<R>?] : [Input<R>]
  ) => Promise<Routes[R]['answer']>;
  /** A new phone where they are signed in, with a session of its own. */
  open: (path: string) => Promise<Page>;
  /** For context.addInitScript(), when a test needs a phone of another kind. */
  signIn: () => Promise<Session>;
  /** What the app on their phone for codes shows now. Only for admins. */
  secondCode: () => string;
}

export interface Item {
  id: string;
  /** A name that no other card has. */
  player: string;
}

const HOUR = 60 * 60_000;
const word = () =>
  Array.from({ length: 7 }, () => String.fromCodePoint(randomInt(97, 123))).join('');
let cardsMade = 0;
/**
 * The catalog of a run knows one player for each number, and refuses another one. So no two cards may have the same, and
 * a random one of a million is not enough for hundreds of cards. Each process that runs tests has an index of its own.
 */
const cardNumber = () =>
  String((Number(process.env['TEST_WORKER_INDEX']) + 1) * 100_000 + (cardsMade += 1));

/** RFC 6238, as every app for codes does it. */
export function codeOf(secret: string): string {
  const bits = Array.from(secret)
    .map((letter) =>
      'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(letter).toString(2).padStart(5, '0'),
    )
    .join('');
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => Number.parseInt(byte, 2)));
  const moment = Buffer.alloc(8);
  moment.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const hash = createHmac('sha1', key).update(moment).digest();
  const at = (hash.at(-1) ?? 0) & 15;
  return String((hash.readUInt32BE(at) & 0x7f_ff_ff_ff) % 1_000_000).padStart(6, '0');
}

async function send<T>(method: string, url: string, body: unknown, token?: string): Promise<T> {
  const isText = typeof body === 'string';
  const answer = await fetch(url, {
    method,
    headers: {
      ...(token !== undefined && { authorization: `Bearer ${token}` }),
      ...(body !== undefined && { 'content-type': isText ? 'text/csv' : 'application/json' }),
    },
    ...(body !== undefined && { body: isText ? body : JSON.stringify(body) }),
  });
  const text = await answer.text();
  if (!answer.ok) throw new Error(`${method} ${url}: ${answer.status} ${text}`);
  return (text === '' ? null : JSON.parse(text)) as T;
}

/** The newest code in the mails to this address. */
export async function readCode(email: string): Promise<string> {
  const mails = `http://127.0.0.1:${process.env['MAIL_PORT'] ?? '54331'}/api/v1`;
  let code = '';
  await expect(async () => {
    const query = encodeURIComponent(`to:${email}`);
    const { messages } = await send<{ messages: { ID: string }[] }>(
      'GET',
      `${mails}/search?query=${query}`,
      undefined,
    );
    const mail = await send<{ Text: string }>(
      'GET',
      `${mails}/message/${messages[0]?.ID}`,
      undefined,
    );
    code = /\b\d{8}\b/.exec(mail.Text)?.[0] ?? '';
    expect(code).not.toBe('');
  }).toPass({ timeout: 10_000 });
  return code;
}

const databaseServer =
  process.env['TEST_DATABASE_URL'] ?? 'postgres://postgres:postgres@127.0.0.1:54329/postgres';

/**
 * A number that can get a code by text message, which is always 123456. This machine has nine of them for everybody
 * (compose.yaml), and each belongs to one account at a time. So take one that is free, and give it back.
 */
async function borrowNumber(use: (number: string) => Promise<void>): Promise<void> {
  const url = new URL(databaseServer);
  url.pathname = '/app'; // where the sign-in server has its tables
  const pool = createPool(
    { url: url.href, tls: false, poolMax: 1 },
    { applicationName: 'browser test', onConnectionError: () => {} },
  );
  const connection = await pool.connect(); // the lock belongs to it
  let number = '';
  await expect(async () => {
    for (let last = 0; last <= 8 && number === ''; last += 1) {
      const one = `1202555010${last}`;
      const { rows } = await connection.query<{ isOurs: boolean }>(
        `select pg_try_advisory_lock($1::bigint) and not exists (
           select from auth.users where $1::text in (phone, phone_change)) as "isOurs"`,
        [one],
      );
      if (rows[0]?.isOurs) number = one;
    }
    expect(number, 'All numbers are taken').not.toBe('');
  }).toPass();
  try {
    await use(`+${number}`);
  } finally {
    await connection.query(
      // The code is always the same, so a token that nobody has used would lock out whoever comes next.
      `update auth.users set phone = null, phone_confirmed_at = null, phone_change = '',
           confirmation_token = '', phone_change_token = ''
         where $1 in (phone, phone_change)`,
      [number],
    );
    connection.release(true);
    await pool.end();
  }
}

type StripeOrder = {
  [K in keyof FakePayments]: FakePayments[K] extends (...args: never[]) => unknown ? K : never;
}[keyof FakePayments];

/** Everything around the app of one test. */
export interface World extends Site {
  /** As the owner of the tables. For what no route does, such as a time that has passed. */
  query: (sql: string, values?: unknown[]) => Promise<Record<string, unknown>[]>;
  /** Does now what the worker does once a minute, such as 'deals.expire' or 'sales.advance'. */
  runJob: (queue: 'deals.expire' | 'sales.advance' | 'news.send') => Promise<unknown>;
  /** What somebody does at Stripe. The API hears of it within a moment. See FakePayments. */
  stripe: <K extends StripeOrder>(
    name: K,
    ...args: Parameters<FakePayments[K]>
  ) => Promise<Awaited<ReturnType<FakePayments[K]>>>;
}

/** A slab, as our worker would show it. The same for all: a test that looks at photos sends its own. */
const drawPhoto = (width: number) =>
  sharp(
    Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 700 1000">
      <rect width="700" height="1000" fill="#eef0f3"/>
      <rect x="70" y="60" width="560" height="880" rx="30" fill="#fff" stroke="#c9ced6" stroke-width="6"/>
      <rect x="110" y="100" width="480" height="140" fill="#fff" stroke="#b91c1c" stroke-width="10"/>
      <rect x="110" y="290" width="480" height="610" fill="#1d4ed8"/>
      <circle cx="350" cy="520" r="95" fill="#fff"/>
      <path d="M170 900c0-140 80-215 180-215s180 75 180 215z" fill="#fff"/></svg>`),
  )
    .resize({ width })
    .webp()
    .toBuffer();
let photo: Promise<Buffer[]> | undefined;

function createPeople(
  world: World,
  openPhone: (session: Session | undefined) => Promise<BrowserContext>,
) {
  // Of the local server, and public (compose.yaml).
  const { storage } = loadConfig({
    APP_ENV: 'local',
    DATABASE_URL: world.databaseUrl,
    STORAGE_URL: world.storageUrl,
  });
  const pool = createPool(
    { url: world.databaseUrl, tls: false, poolMax: 2 },
    { applicationName: 'browser test', onConnectionError: () => {} },
  );
  const db = createDatabase(pool);
  const auth = <T>(method: string, path: string, body?: object, token = storage.secretKey) =>
    send<T>(method, world.authUrl + path, body, token);
  const made: string[] = [];
  const showIds: string[] = [];

  async function addShow(values: Partial<typeof shows.$inferInsert> = {}): Promise<string> {
    const id = randomUUID();
    const startsAt = values.startsAt ?? new Date(Date.now() - 2 * HOUR);
    const endsAt = values.endsAt ?? new Date(startsAt.getTime() + 8 * HOUR);
    showIds.push(id);
    await db.insert(shows).values({
      id,
      name: `Card Show ${word()}`,
      venue: 'Convention Center',
      city: 'Dallas',
      region: 'TX',
      timeZone: 'America/Chicago',
      days: [{ opensAt: startsAt.toISOString(), closesAt: endsAt.toISOString() }],
      ...values,
      startsAt,
      endsAt,
    });
    return id;
  }

  /**
   * Somebody with an account who may make offers. Codes by text message exist for nine numbers only, so the sign-in
   * server is told that this person has confirmed a number: one that no country has.
   */
  async function addPerson({
    displayName = 'Jordan Lee',
    handle = `u_${word()}`,
    hasPhone = true,
    isAdmin = false,
  } = {}): Promise<Person> {
    const login = { email: `${handle}-${word()}@example.com`, password: randomUUID() };
    const { id } = await auth<{ id: string }>('POST', '/admin/users', {
      ...login,
      email_confirm: true,
      ...(hasPhone && { phone: `999${randomInt(1e11, 1e12 - 1)}`, phone_confirm: true }),
    });
    made.push(id);
    let secret = '';

    interface Tokens {
      access_token: string;
      refresh_token: string;
      expires_in: number;
    }
    const secondCode = () => codeOf(secret);
    const signIn = async (): Promise<Session> => {
      let tokens = await auth<Tokens>('POST', '/token?grant_type=password', login);
      if (secret !== '') {
        const { factors } = await auth<{ factors: { id: string }[] }>(
          'GET',
          '/user',
          undefined,
          tokens.access_token,
        );
        const factor = `/factors/${factors[0]?.id}`;
        const challenge = await auth<{ id: string }>(
          'POST',
          `${factor}/challenge`,
          {},
          tokens.access_token,
        );
        const code = { challenge_id: challenge.id, code: secondCode() };
        tokens = await auth('POST', `${factor}/verify`, code, tokens.access_token);
      }
      const now = Date.now();
      return {
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token,
        renewAt: now + tokens.expires_in * 500,
        endsAt: now + tokens.expires_in * 1_000,
        userId: id,
      };
    };

    let session = await signIn();
    const person: Person = {
      id,
      email: login.email,
      handle,
      sellerId: '',
      signIn,
      secondCode,
      ask: (route, ...input) => {
        const {
          path = {},
          query = {},
          body,
        } = (input[0] ?? {}) as {
          path?: Record<string, string>;
          query?: Record<string, unknown>;
          body?: unknown;
        };
        const [method = '', pattern = ''] = route.split(' ');
        const url = new URL(
          world.apiUrl + pattern.replaceAll(/\{(\w+)\}/g, (_, name: string) => path[name] ?? ''),
        );
        for (const [name, value] of Object.entries(query))
          url.searchParams.set(name, String(value));
        return send(method, url.href, body, session.accessToken);
      },
      open: async (path) => {
        const context = await openPhone(await signIn());
        const page = await context.newPage();
        await page.goto(path);
        return page;
      },
    };
    await person.ask('POST /v1/me', { body: { handle, displayName, confirmedAge: 18 } });
    if (isAdmin) {
      await world.query('update app.users set is_admin = true where id = $1', [id]);
      const factor = await auth<{ id: string; totp: { secret: string } }>(
        'POST',
        '/factors',
        { factor_type: 'totp', friendly_name: 'test' },
        session.accessToken,
      );
      ({ secret } = factor.totp);
      const { id: challenge } = await auth<{ id: string }>(
        'POST',
        `/factors/${factor.id}/challenge`,
        {},
        session.accessToken,
      );
      const code = { challenge_id: challenge, code: secondCode() };
      await auth('POST', `/factors/${factor.id}/verify`, code, session.accessToken);
      session = await signIn();
    }
    return person;
  }

  /** The owner of a shop. table: null = without one. */
  async function addSeller({
    table = 'A12',
    showId,
    ...values
  }: { table?: string | null; showId?: string } & Parameters<typeof addPerson>[0] = {}): Promise<
    Person & { showId: string }
  > {
    const owner = await addPerson({ displayName: 'Dallas Cards', ...values });
    const { sellerId } = await owner.ask('POST /v1/seller');
    const show = showId ?? (table === null ? '' : await addShow());
    if (table !== null) {
      await db.insert(booths).values({
        id: randomUUID(),
        showId: show,
        sellerId,
        tableNumber: table,
        status: 'confirmed',
        showAgrees: true,
      });
    }
    return { ...owner, sellerId, showId: show };
  }

  /** A slab in the inventory of the seller, and for sale to everyone unless visibility says something else. */
  async function addItem(
    seller: Person,
    {
      player = `Marcus ${word()}`,
      parallel = 'Silver',
      visibility = 'live',
      hasPhoto = false,
      ...values
    }: {
      player?: string;
      parallel?: string;
      visibility?: 'private' | 'teaser' | 'next_show' | 'live';
      hasPhoto?: boolean;
    } & Omit<Input<'POST /v1/items'>['body'], 'card'> = {},
  ): Promise<Item> {
    const { id } = await seller.ask('POST /v1/items', {
      body: {
        sellerId: seller.sellerId,
        card: {
          sport: 'basketball',
          brand: 'Panini',
          year: '2024-25',
          setName: 'Prizm',
          cardNumber: cardNumber(),
          parallel,
          player,
        },
        slab: { grader: 'PSA', certNumber: String(randomInt(1e7, 1e8)), grade: '10' },
        priceCents: 42_000,
        ships: false,
        ...values,
      },
    });
    if (hasPhoto) await addPhoto(id);
    if (visibility !== 'private') {
      const { refused } = await seller.ask('POST /v1/items/bulk', {
        body: { sellerId: seller.sellerId, itemIds: [id], visibility },
      });
      if (refused.length > 0) throw new Error(`Not published: ${refused[0]?.reason}`);
    }
    return { id, player };
  }

  /** One that is ready at once. The way of a real one through the worker takes a second or two. */
  async function addPhoto(itemId: string, kind: 'front' | 'back' = 'front'): Promise<string> {
    const id = randomUUID();
    const [large, thumbnail] = await (photo ??= Promise.all([1_000, 400].map(drawPhoto)));
    const files = createSupabaseStorage({ ...storage, maxBytes: 1e7 });
    const keys = photoKeys(id, 1);
    await files.upload(keys.large, new Uint8Array(large ?? []), 'image/webp');
    await files.upload(keys.thumbnail, new Uint8Array(thumbnail ?? []), 'image/webp');
    await db.insert(itemPhotos).values({ id, itemId, kind, status: 'ready', rendering: 1 });
    return id;
  }

  return {
    addPerson,
    addSeller,
    /** Somebody who works for this seller. */
    addStaff: async (seller: Person): Promise<Person> => {
      const person = await addPerson({ displayName: 'Sam Field' });
      const values = [seller.sellerId, person.id];
      await world.query(
        `insert into app.seller_members (id, seller_id, user_id, role)
           values (gen_random_uuid(), $1, $2, 'staff')`,
        values,
      );
      return { ...person, sellerId: seller.sellerId };
    },
    /** With a second factor, and signed in with it on every phone. */
    addAdmin: () => addPerson({ displayName: 'Alex Reed', isAdmin: true }),
    /** One that is on now, unless startsAt says something else. */
    addShow,
    addItem,
    addPhoto,

    // Only with payments on

    /** With an address and a card, so that they can buy online. */
    addBuyer: async (card: FakeCard = 'works'): Promise<Person> => {
      const buyer = await addPerson();
      const place = { line1: '1 Main St', city: 'Dallas', region: 'TX', postalCode: '75201' };
      await buyer.ask('PUT /v1/me/address', { body: { name: 'Jordan Lee', ...place } });
      await buyer.ask('POST /v1/me/payment-methods');
      const [row] = await world.query(
        'select provider_customer_id as ref from app.users where id = $1',
        [buyer.id],
      );
      await world.stripe('addCard', String(row?.['ref']), card);
      return buyer;
    },
    /** Stripe has checked the seller, so that they get their money. */
    allowPayouts: async (seller: Person): Promise<void> => {
      await seller.ask('POST /v1/seller/onboarding');
      const [row] = await world.query(
        'select provider_account_id as ref from app.seller_accounts where id = $1',
        [seller.sellerId],
      );
      await world.stripe('changeSeller', String(row?.['ref']), { enabled: true, need: null });
      await seller.ask('POST /v1/seller/refresh');
    },

    /** The sign-in server belongs to everybody on this machine. */
    forget: async (): Promise<void> => {
      await pool.end();
      // The app lists the next 100 shows, and a whole run can have more. So the shows of this test are over with it.
      await world.query(
        `update app.shows set ends_at = now(), starts_at = least(starts_at, now() - interval '1 hour')
           where id = any($1::uuid[])`,
        [showIds],
      );
      await Promise.all(made.map((id) => auth('DELETE', `/admin/users/${id}`)));
    },
  };
}
export type People = ReturnType<typeof createPeople>;

interface Fixtures {
  world: World;
  people: People;
  /** What went wrong in any browser of this test. It has to be empty at the end. */
  errors: string[];
  /** Makes a context like that of a phone: watched, and with the stand-in of Stripe. */
  openPhone: (session?: Session) => Promise<BrowserContext>;
  /** Can get a code by text message: 123456. Take it only where that is what the test is about. */
  phoneNumber: string;
  /** One that can be switched off. Of a visitor, unless somebody has a session for it. */
  realPhone: (session?: Session) => Promise<RealPhone>;
}

export const test = base.extend<Fixtures & { payments: 'off' | 'on' }>({
  payments: ['off', { option: true }],
  // oxlint-disable-next-line eslint/no-empty-pattern -- Playwright reads the names of the parts from here
  errors: async ({}, use) => {
    const errors: string[] = [];
    await use(errors);
    expect(errors).toEqual([]);
  },
  world: async ({ payments }, use) => {
    const sites = JSON.parse(process.env['APP_SITES'] ?? '{}') as Sites;
    const site = sites[payments];
    const { databaseUrl, controlUrl } = site;
    const connection = { url: databaseUrl, tls: false, poolMax: 2 } as const;
    const pool = createPool(connection, {
      applicationName: 'browser test',
      onConnectionError: () => {},
    });
    const query: World['query'] = async (sql, values) =>
      (await pool.query<Record<string, unknown>>(sql, values)).rows;
    await use({
      ...site,
      query,
      // Not accepted as long as another one waits or runs: the worker has one a minute, and other tests want it too.
      runJob: (queue) =>
        expect(() =>
          sendTestJob(
            { config: connection, owner: connection, query, drop: async () => {} },
            queue,
            {},
          ),
        ).toPass(),
      stripe: async (name, ...args) =>
        (await send<{ result: never }>('POST', controlUrl, { name, args })).result,
    });
    await pool.end();
  },
  baseURL: async ({ world }, use) => use(world.appUrl),
  context: async ({ context, world, errors }, use) => {
    await prepare(context, world, errors);
    await use(context);
  },
  openPhone: async ({ browser, world, errors }, use) => {
    const contexts: BrowserContext[] = [];
    await use(async (session) => {
      const context = await browser.newContext();
      contexts.push(context);
      await prepare(context, world, errors, session);
      return context;
    });
    await Promise.all(contexts.map((context) => context.close()));
  },
  realPhone: async ({ playwright, browserName, world, errors }, use) => {
    const phones: Awaited<ReturnType<typeof buyPhone>>[] = [];
    await use(async (session) => {
      const phone = await buyPhone(playwright[browserName], (context) =>
        prepare(context, world, errors, session),
      );
      phones.push(phone);
      return phone;
    });
    await Promise.all(phones.map((phone) => phone.throwAway()));
  },
  // oxlint-disable-next-line eslint/no-empty-pattern -- as above
  phoneNumber: async ({}, use) => borrowNumber(use),
  people: async ({ browser, world, openPhone }, use) => {
    const people = createPeople(world, openPhone);
    await use(people);
    // An app that is still open would ask for people who are gone. It asks again and again, so there can always be an
    // answer that page.route() still waits for. That is no mistake.
    await Promise.all(
      browser.contexts().map(async (context) => {
        const all = [context, ...context.pages()];
        await Promise.all(all.map((one) => one.unrouteAll({ behavior: 'ignoreErrors' })));
        await context.close();
      }),
    );
    await people.forget();
  },
});

async function prepare(
  context: BrowserContext,
  world: World,
  errors: string[],
  session?: Session,
): Promise<void> {
  watch(context, world, errors);
  if (session !== undefined) {
    const script = ([appUrl, text]: string[]) => {
      // Once: after a sign-out they stay signed out.
      if (location.origin !== appUrl || localStorage.getItem('phone:test') !== null) return;
      localStorage.setItem('phone:test', 'signed in');
      localStorage.setItem('session', text ?? '');
    };
    await context.addInitScript(script, [world.appUrl, JSON.stringify(session)]);
  }
  // Our form and the pages of Stripe, which nobody can reach from here.
  const script = await readFile(new URL('fake-stripe.js', import.meta.url), 'utf8');
  await context.route('https://js.stripe.com/**', (route) =>
    route.fulfill({ contentType: 'text/javascript', body: script }),
  );
  await context.exposeFunction('sendToStripe', async (form: unknown) => {
    const { result } = await send<{ result: unknown }>('POST', world.controlUrl, {
      name: 'sendForm',
      args: [form],
    });
    return result;
  });
  await context.route(/^https:\/\/(connect|checkout|billing)\.example\.com\//, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><html lang="en"><title>Stripe</title><h1>A page of Stripe</h1></html>',
    }),
  );
}
