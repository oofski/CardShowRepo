import { auditLog, items, users, waitlist } from '@app/db';
import { eq } from 'drizzle-orm';
import { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';

import { newNameSchema } from '../src/fields.ts';
import { outcomeOf } from './permission-table.ts';
import { type Person, startTestApi, type TestApi } from './test-api.ts';

const PEOPLE = '/v1/admin/people/search';
const WAITLIST = '/v1/admin/waitlist/search';

let api: TestApi;
let admin: Person;
const logs: string[] = [];
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'), { adminsNeedSecondFactor: true, logs });
});
beforeEach(async () => {
  await api.database.query('truncate app.users, app.waitlist cascade');
  const contacts = { email: 'the.admin@example.com', phone: '+13125550199', hasSecondFactor: true };
  admin = await api.addPerson(contacts, { isAdmin: true, handle: 'the_admin' });
});
afterAll(() => api.close());

interface OnePerson {
  handle: string;
  displayName: string;
  email: string | null;
  phone: string | null;
  status: string;
  hasShop: boolean;
  cardsForSale: number;
  createdAt: string;
}
interface Waiting {
  email: string;
  phone: string | null;
  hasAccount: boolean;
}
interface Found<T> {
  people: T[];
  count: number;
  next: string | null;
}
async function search<T>(url: string, body: Record<string, unknown>): Promise<Found<T>> {
  const answer = await api.call(admin, 'POST', url, body);
  expect([answer.statusCode, answer.headers['cache-control']]).toEqual([200, 'no-store']);
  return answer.json<Found<T>>();
}
const findPeople = (body: Record<string, unknown> = {}) => search<OnePerson>(PEOPLE, body);
const findWaiting = (body: Record<string, unknown> = {}) => search<Waiting>(WAITLIST, body);
const handlesOf = async (body: Record<string, unknown>) =>
  (await findPeople(body)).people.map(({ handle }) => handle).toSorted();
const emailsOf = async (body: Record<string, unknown>) =>
  (await findWaiting(body)).people.map(({ email }) => email).toSorted();

/** Reads page after page to the end. */
async function readAll<T>(find: (body: Record<string, unknown>) => Promise<Found<T>>) {
  const pages: T[][] = [];
  let after: string | null | undefined;
  while (after !== null) {
    const page = await find({ limit: 25, ...(after !== undefined && { after }) });
    expect(page.count).toBe(60);
    pages.push(page.people);
    after = page.next;
  }
  return pages;
}

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000);

describe('everybody with an account', () => {
  it('is on the list, the newest first, with how to reach them and what they sell', async () => {
    const pat = await api.addPerson(
      { email: 'pat@example.com', phone: '+12025550100' },
      { handle: 'pat_lee', displayName: 'Pat Lee', createdAt: ago(3) },
    );
    const kim = await api.addPerson(
      { email: 'kim@example.com', phoneConfirmed: false },
      { handle: 'kims_cards', displayName: 'Kims Cards', createdAt: ago(2) },
    );
    const shop = await api.addSeller(kim);
    for (const visibility of ['live', 'live', 'teaser', 'private'] as const)
      await api.addItem(shop, { visibility });
    // Somebody who only keeps a collection has no shop.
    const jo = await api.addPerson({ email: 'jo@example.com' }, { createdAt: ago(1) });
    await api.addItem(await api.addSeller(jo, { isShop: false }), { inCollectionSince: ago(1) });

    const { people, count, next } = await findPeople();
    expect([count, next]).toEqual([4, null]);
    expect(people.map(({ handle }) => handle)).toEqual([
      'the_admin',
      jo.handle,
      'kims_cards',
      'pat_lee',
    ]);
    expect(people[1]).toMatchObject({ hasShop: false, cardsForSale: 0 });
    expect(people.slice(2)).toEqual([
      {
        handle: 'kims_cards',
        displayName: 'Kims Cards',
        email: 'kim@example.com',
        phone: null,
        status: 'active',
        hasShop: true,
        cardsForSale: 3, // what everybody finds, as in GET /listings
        createdAt: expect.stringMatching(/Z$/) as string,
      },
      {
        handle: 'pat_lee',
        displayName: 'Pat Lee',
        email: 'pat@example.com',
        phone: '+12025550100',
        status: 'active',
        hasShop: false,
        cardsForSale: 0,
        createdAt: expect.stringMatching(/Z$/) as string,
      },
    ]);
    expect(pat.id).not.toBe(kim.id);
  });

  it('can be only the shops, or only those who are locked out, whose cards nobody finds', async () => {
    const [open, locked] = [
      await api.addPerson({}, { handle: 'open_shop' }),
      await api.addPerson({}, { handle: 'locked_shop', status: 'suspended' }),
    ];
    await api.addPerson({}, { handle: 'locked_buyer', status: 'suspended' });
    for (const owner of [open, locked])
      await api.addItem(await api.addSeller(owner), { visibility: 'live' });
    const { people, count } = await findPeople({ show: 'shops' });
    expect(count).toBe(2);
    expect(
      Object.fromEntries(people.map(({ handle, cardsForSale }) => [handle, cardsForSale])),
    ).toEqual({ open_shop: 1, locked_shop: 0 });
    expect(await handlesOf({ show: 'locked' })).toEqual(['locked_buyer', 'locked_shop']);
    expect(await handlesOf({ show: 'locked', q: 'shop' })).toEqual(['locked_shop']);
    expect(await handlesOf({ show: 'all' })).toHaveLength(4);
    expect(outcomeOf(await api.call(admin, 'POST', PEOPLE, { show: 'admins' }))).toMatch(/^400/);
  });

  it('comes in pages, each person once, also when many came in the same moment', async () => {
    const createdAt = ago(5);
    for (let n = 0; n < 59; n += 1)
      await api.addPerson({}, n % 2 === 0 ? { createdAt } : { createdAt: ago(n) });
    const pages = await readAll(findPeople);
    expect(pages.map((page) => page.length)).toEqual([25, 25, 10]);
    const all = pages.flat();
    expect(new Set(all.map(({ handle }) => handle)).size).toBe(60);
    const times = all.map((one) => one.createdAt);
    expect(times).toEqual(times.toSorted().toReversed());
    expect(outcomeOf(await api.call(admin, 'POST', PEOPLE, { after: 'x' }))).toMatch(/^400/);
  });

  it('is counted with their cards in as many questions for sixty people as for one', async () => {
    const query = vi.spyOn(Client.prototype, 'query');
    const countQuestions = async () => {
      query.mockClear();
      await findPeople({ limit: 100 });
      return query.mock.calls.length;
    };
    const addShop = async () => {
      const sellerId = await api.addSeller(await api.addPerson());
      await api.addItem(sellerId, { visibility: 'live' });
    };
    await addShop();
    const few = await countQuestions();
    for (let n = 0; n < 58; n += 1) await addShop();
    expect(await countQuestions()).toBe(few);
    query.mockRestore();
    expect((await findPeople()).people.filter((one) => one.cardsForSale === 1)).toHaveLength(30);
    expect(await api.db.$count(items)).toBe(59);
  });
});

describe('a search over people', () => {
  beforeEach(async () => {
    const add = (handle: string, displayName: string, email: string, phone: string) =>
      api.addPerson({ email, phone }, { handle, displayName });
    await add('northside_cards', 'Northside Cards', 'sam.field@example.com', '+12025550100');
    await add('northsidexcards', '100% Wax', 'wax_2025@example.com', '+14155550132');
    await add('jose', 'José \\ Sons', 'jose@example.com', '+15125550155');
  });

  it.each<[typed: string, handles: string[]]>([
    ['northside', ['northside_cards', 'northsidexcards']],
    ['  Northside CARDS ', ['northside_cards']],
    ['@northside_cards', ['northside_cards']],
    ['@NORTHSIDE_', ['northside_cards']], // _ is a letter here, and not "any letter"
    ['SAM.Field@', ['northside_cards']],
    ['@example.com', ['jose', 'northside_cards', 'northsidexcards', 'the_admin']],
    ['%', ['northsidexcards']],
    ['100%', ['northsidexcards']],
    ['\\', ['jose']],
    ['José', ['jose']],
    ['nobody', []],
    ["' or 1=1 --", []],
    // However a number is typed, or copied from somewhere.
    ['202 555', ['northside_cards']],
    ['(202) 555-0100', ['northside_cards']],
    ['202.555.0100', ['northside_cards']],
    ['1 202 555 0100', ['northside_cards']],
    ['+1202555', ['northside_cards']],
    ['+1 (202) 555\u20110100', ['northside_cards']],
    ['\u202a+1 202\u00a0555\u00a00100\u202c', ['northside_cards']],
    ['555-0132', ['northsidexcards']],
    ['+202555', []], // of another country
    ['2025', ['northside_cards', 'northsidexcards']], // a number, and a part of an email
    ['wax_2025', ['northsidexcards']], // no number, so only as it stands there
    ['202 cards', []],
  ])('finds for %j', async (q, handles) => {
    const { people, count } = await findPeople({ q });
    expect(people.map(({ handle }) => handle).toSorted()).toEqual(handles);
    expect(count).toBe(handles.length);
  });

  it.each<[typed: string, name: string]>([
    ['Vault \u26be\ufe0f', 'Vault \u26be\ufe0f Cards'], // a phone puts a sign behind the ball that nobody sees
    ['\u26be\ufe0f', 'Vault \u26be\ufe0f Cards'],
    ['\u26be', 'Vault \u26be\ufe0f Cards'],
    ["pat o'neal", 'Pat O\u2019Neal'], // an iPhone writes it curly, and a computer straight
    ['O\u2019Neal', 'Pat O\u2019Neal'],
    ['O\u2019Neal', "Pat O'Neal"],
    ['o`neal', 'Pat O\u2018Neal'],
    ['Nunez', 'Rey Nu\u00f1ez'],
    ['NU\u00d1EZ', 'Rey Nu\u00f1ez'],
    ['nun\u0303ez', 'Rey Nu\u00f1ez'], // as a Mac writes the name of a file
    ['Nu\u00f1ez', 'Rey Nunez'],
  ])('finds for %j the name %j, whose letters look the same', async (q, name) => {
    await api.addPerson({}, { handle: 'the_one', displayName: newNameSchema.parse(name) });
    expect(await handlesOf({ q })).toEqual(['the_one']);
  });

  it('has whose short name it is at the top, before all who came later, and only once', async () => {
    await api.addPerson({}, { handle: 'ddd', createdAt: ago(100) });
    for (let n = 0; n < 5; n += 1)
      await api.addPerson({}, { handle: `ddd_${n}`, createdAt: ago(n + 1) });
    const others = ['ddd_0', 'ddd_1', 'ddd_2', 'ddd_3', 'ddd_4'];
    for (const q of ['ddd', '@ddd', ' @DDD ']) {
      for (const limit of [1, 2, 30]) {
        const found: string[] = [];
        let after: string | null | undefined;
        while (after !== null) {
          const page = await findPeople({ q, limit, ...(after !== undefined && { after }) });
          expect(page.count).toBe(6);
          found.push(...page.people.map(({ handle }) => handle));
          after = page.next;
        }
        expect(found, `${q} in pages of ${limit}`).toEqual(['ddd', ...others]);
      }
    }
    expect(await handlesOf({ q: 'ddd', show: 'locked' })).toEqual([]);
    expect((await findPeople({ q: 'dd' })).people.at(-1)?.handle).toBe('ddd');
  });

  it('takes 100 letters, and nothing at all as everybody', async () => {
    expect(await handlesOf({ q: 'a'.repeat(100) })).toEqual([]);
    expect(outcomeOf(await api.call(admin, 'POST', PEOPLE, { q: 'a'.repeat(101) }))).toMatch(
      /^400/,
    );
    for (const q of ['', '   ', '\u0000', '\u200b']) expect(await handlesOf({ q })).toHaveLength(4);
    expect(await handlesOf({ q: 'jo\u0000se' })).toEqual(['jose']); // the database would refuse that sign
  });
});

describe('everybody on the waitlist', () => {
  const NOTHING = { sells: false, buys: false, runsShows: false };
  const add = (email: string, values: Partial<typeof waitlist.$inferInsert> = {}) =>
    api.db.insert(waitlist).values({ email, ...NOTHING, ...values });

  it('is on the list, the newest first, with what they have said and whether they have an account', async () => {
    await add('first@example.com', {
      phone: '+12025550100',
      sells: true,
      runsShows: true,
      place: 'Plano',
      createdAt: ago(3),
    });
    await add('second@example.com', { createdAt: ago(2) });
    await add('third@example.com', { createdAt: ago(1) });
    await api.addPerson({ email: 'first@example.com' });
    // Somebody else could have typed it, as long as nobody has confirmed it.
    const other = await api.addPerson({ email: 'second@example.com' });
    await api.db.update(users).set({ emailConfirmedAt: null }).where(eq(users.id, other.id));

    const { people, count, next } = await findWaiting();
    expect([count, next]).toEqual([3, null]);
    const createdAt = expect.stringMatching(/Z$/) as string;
    const silent = { phone: null, ...NOTHING, place: null, hasAccount: false, createdAt };
    expect(people).toEqual([
      { email: 'third@example.com', ...silent },
      { email: 'second@example.com', ...silent },
      {
        email: 'first@example.com',
        phone: '+12025550100',
        sells: true,
        buys: false,
        runsShows: true,
        place: 'Plano',
        hasAccount: true,
        createdAt,
      },
    ]);
  });

  it('comes in pages, each of them once', async () => {
    const createdAt = ago(5);
    for (let n = 0; n < 60; n += 1)
      await add(`p${n}@example.com`, n % 2 === 0 ? { createdAt } : { createdAt: ago(n) });
    const pages = await readAll(findWaiting);
    expect(pages.map((page) => page.length)).toEqual([25, 25, 10]);
    expect(new Set(pages.flat().map(({ email }) => email)).size).toBe(60);
    expect(outcomeOf(await api.call(admin, 'POST', WAITLIST, { after: 'x' }))).toMatch(/^400/);
  });

  it.each<[typed: string, emails: string[]]>([
    ['PAT', ['pat_lee@example.com', 'patxlee@example.com']],
    ['pat_lee', ['pat_lee@example.com']],
    ['%', []],
    ['202 555', ['pat_lee@example.com']],
    ['(202) 555-0100', ['pat_lee@example.com']],
    ['+1202555', ['pat_lee@example.com']],
    ['Plano', []], // only emails and phone numbers
    ['', ['pat_lee@example.com', 'patxlee@example.com']],
  ])('is found by %j', async (q, emails) => {
    await add('pat_lee@example.com', { phone: '+12025550100', place: 'Plano' });
    await add('patxlee@example.com', { phone: '+14155550132' });
    expect(await emailsOf({ q })).toEqual(emails);
    expect((await findWaiting({ q })).count).toBe(emails.length);
  });
});

describe('what an admin searches', () => {
  it('is in no log, error report or history, whatever happens, and nobody else gets anything', async () => {
    const SECRETS = ['quillfeather', '555-0167', '5550167'];
    const [email, phone] = ['pat.quillfeather@example.com', '+12025550167'];
    const pat = await api.addPerson({ email, phone });
    await api.db
      .insert(waitlist)
      .values({ email, phone, sells: false, buys: false, runsShows: false });
    const [owner, staff, weak] = [
      await api.addPerson(),
      await api.addPerson(),
      await api.addPerson({}, { isAdmin: true }), // without a second factor
    ];
    await api.addStaff(await api.addSeller(owner, { plan: 'team' }), staff);
    const history = await api.db.$count(auditLog);
    const start = logs.length;

    for (const url of [PEOPLE, WAITLIST]) {
      for (const q of ['Quillfeather', '(202) 555-0167']) {
        expect((await search<{ email: string }>(url, { q })).people).toMatchObject([{ email }]);
        for (const [who, outcome] of [
          [undefined, '401 sign_in_required'],
          [pat, '403 forbidden'],
          [owner, '403 forbidden'],
          [staff, '403 forbidden'],
          [weak, '403 second_factor_required'],
        ] as const) {
          const answer = await api.call(who, 'POST', url, { q });
          expect(outcomeOf(answer)).toBe(outcome);
          for (const secret of SECRETS) expect(answer.body.toLowerCase()).not.toContain(secret);
        }
        // Wrong in every way.
        for (const body of [{ q: `${q} `.repeat(20) }, { [q]: q }, { q, after: q }, { q: [q] }])
          expect(outcomeOf(await api.call(admin, 'POST', url, body))).toMatch(/^400/);
        // Nobody can put it into the address: there is no such route.
        const address = `${url}?q=${encodeURIComponent(q)}`;
        expect(outcomeOf(await api.call(admin, 'GET', address))).toMatch(/^404/);
      }
    }
    // The database breaks off in the middle of the search, and then refuses the question itself.
    const ask = () => api.call(admin, 'POST', WAITLIST, { q: 'Quillfeather' });
    await api.asOwner.transaction(async (tx) => {
      await tx.execute('lock table app.waitlist in access exclusive mode');
      const isWaiting = `wait_event_type = 'Lock' and datname = current_database()`;
      const end = `select pg_terminate_backend(pid) from pg_stat_activity where ${isWaiting}`;
      const sent = ask();
      await expect.poll(async () => (await tx.execute(end)).rowCount).toBe(1);
      expect(outcomeOf(await sent)).toMatch(/^50/);
    });
    await api.database.query('alter table app.waitlist rename column place to other');
    expect(outcomeOf(await ask())).toMatch(/^500/);
    await api.database.query('alter table app.waitlist rename column other to place');

    const lines = logs.slice(start);
    expect(lines.length).toBeGreaterThan(40);
    expect(lines.some((line) => line.includes('42703'))).toBe(true); // the question that was refused
    expect(api.reportError).toHaveBeenCalled();
    const reports = api.reportError.mock.calls.map(([, context]) => context);
    for (const text of [lines.join('\n'), JSON.stringify(reports)]) {
      for (const secret of SECRETS) expect(text.toLowerCase()).not.toContain(secret);
    }
    // Looking at the lists is not written down (D70).
    expect(await api.db.$count(auditLog)).toBe(history);
  });
});
