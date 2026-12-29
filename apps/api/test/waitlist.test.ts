import { businessConfig } from '@app/config';
import { auditLog, waitlist } from '@app/db';
import { findSecrets } from '@app/db/testing';
import { eq } from 'drizzle-orm';
import type { InjectOptions, LightMyRequestResponse } from 'fastify';
import Papa from 'papaparse';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  inject,
  it,
  onTestFinished,
} from 'vitest';
import { z } from 'zod';

import { createLimiter } from '../src/limits.ts';
import { csvCell, waitlistInputSchema } from '../src/waitlist.ts';
import { outcomeOf } from './permission-table.ts';
import { LOCAL, type Person, startTestApi, type TestApi } from './test-api.ts';

const HOUR = 60 * 60;
const DAY = 24 * HOUR;

let api: TestApi;
let admin: Person;
const logs: string[] = [];
/** The clock of the limits, in seconds. */
let now = 0;
let counted: string[] = [];
beforeAll(async () => {
  const limiter = createLimiter(() => now * 1_000);
  api = await startTestApi(inject('databaseServerUrl'), {
    adminsNeedSecondFactor: true,
    logs,
    limits: { ...LOCAL.limits, waitlist: businessConfig.limits.waitlist },
    limiter: {
      take: (counts) => {
        counted.push(...counts.map(({ key }) => key));
        return limiter.take(counts);
      },
    },
  });
  admin = await api.addPerson({ hasSecondFactor: true }, { isAdmin: true });
});
beforeEach(async () => {
  now += 2 * DAY; // everybody begins anew
  counted = [];
  await api.db.delete(waitlist);
  api.reportError.mockClear();
});
afterAll(() => api.close());

const NOTHING = { sells: false, buys: false, runsShows: false };
const PHONE = '+12025550100';
const join = (body: object, more: InjectOptions = {}, to = api) =>
  to.app.inject({
    method: 'POST',
    url: '/v1/waitlist',
    payload: body, // like the form of today. That of before also sent what somebody does
    ...more,
  });
const statusesOf = (answers: LightMyRequestResponse[]) =>
  Object.fromEntries(
    Object.entries(Object.groupBy(answers, ({ statusCode }) => statusCode)).map(
      ([status, some]) => [status, some?.length],
    ),
  );
const everybody = () => api.db.select().from(waitlist);
const historyOf = (action: string) =>
  api.db.select().from(auditLog).where(eq(auditLog.action, action));
let count = 0;
const newEmail = () => `p${(count += 1)}@example.com`;
const joinMany = (many: number, more: (n: number) => InjectOptions, to = api) =>
  Promise.all(Array.from({ length: many }, (_, n) => join({ email: newEmail() }, more(n), to)));

describe('who joins the waitlist', () => {
  it('is on it once, however the email is typed', async () => {
    for (const email of ['Mike@BigD.example', 'mike@bigd.example', 'MIKE@BIGD.EXAMPLE']) {
      expect(outcomeOf(await join({ email, sells: true }))).toBe(204);
    }
    expect(await everybody()).toMatchObject([{ email: 'mike@bigd.example', sells: true }]);
  });

  it('may be typed with capitals for whoever follows our API document too', () => {
    const { email } = z.toJSONSchema(waitlistInputSchema, { io: 'input' }).properties ?? {};
    const { allOf } = email as { allOf: { pattern: string }[] };
    const isAllowed = (text: string) => allOf.every((one) => new RegExp(one.pattern).test(text));
    expect(['Mike@BigD.example', '+x@example.com'].map(isAllowed)).toEqual([true, false]);
  });

  it('may say nothing else', async () => {
    const email = newEmail();
    expect(outcomeOf(await join({ email }))).toBe(204);
    expect(await everybody()).toMatchObject([{ email, phone: null, ...NOTHING, place: null }]);
  });

  it('may leave a phone number', async () => {
    const email = newEmail();
    expect(outcomeOf(await join({ email, phone: PHONE }))).toBe(204);
    expect(await everybody()).toMatchObject([{ email, phone: PHONE }]);
  });

  it('only adds with a second time, so nobody can change what somebody else has said', async () => {
    const email = newEmail();
    await join({ email, buys: true });
    const [first] = await everybody();
    await join({ email, sells: true, place: 'Dallas, Texas', phone: PHONE });
    await join({ email, place: 'Nowhere', phone: '+14155550132' });
    const { id, createdAt } = first ?? {};
    const kept = { id, createdAt, sells: true, buys: true, runsShows: false };
    expect(await everybody()).toMatchObject([{ ...kept, place: 'Dallas, Texas', phone: PHONE }]);
  });

  it('is on it once with everything that was said, when 50 requests come at once', async () => {
    const said = [{ sells: true }, { buys: true }, { runsShows: true }, { place: 'Plano' }, {}];
    const sent = Array.from({ length: 50 }, (_, n) =>
      join({ email: n % 2 === 0 ? 'pat@example.com' : 'PAT@Example.com', ...said[n % 5] }),
    );
    expect(statusesOf(await Promise.all(sent))).toEqual({ 204: 50 });
    const all = { sells: true, buys: true, runsShows: true, place: 'Plano' };
    expect(await everybody()).toMatchObject([{ email: 'pat@example.com', ...all }]);
  });

  it('gets the same answer whether the email was on it or not', async () => {
    const email = newEmail();
    const [fresh, known, changed] = [
      await join({ email }),
      await join({ email }),
      await join({ email, sells: true, place: 'Plano', phone: PHONE }),
    ];
    const seen = ({ statusCode, body, headers }: LightMyRequestResponse) => {
      const { date: _, 'x-request-id': __, ...rest } = headers;
      return { statusCode, body, rest };
    };
    expect(seen(fresh)).toMatchObject({ statusCode: 204, body: '' });
    expect([seen(known), seen(changed)]).toEqual([seen(fresh), seen(fresh)]);
  });

  const EMAIL = { email: 'pat@example.com' };
  it.each<[what: string, body: object, path: string]>([
    ['no email', {}, '/email'],
    ['an empty one', { email: '' }, '/email'],
    ['one of 300 letters', { email: `${'a'.repeat(288)}@example.com` }, '/email'],
    ['a line break', { email: 'pat@example.com\nbcc: all@example.com' }, '/email'],
    ['two of them', { email: 'pat@example.com, kim@example.com' }, '/email'],
    ['a name around it', { email: 'Pat <pat@example.com>' }, '/email'],
    ['a formula', { email: '+x@example.com' }, '/email'],
    ['another formula', { email: '-x@example.com' }, '/email'],
    ['only a phone number', { phone: PHONE }, '/email'],
    ['an empty phone number', { ...EMAIL, phone: '' }, '/phone'],
    ['one as it is typed', { ...EMAIL, phone: '(202) 555-0100' }, '/phone'],
    ['one of another country', { ...EMAIL, phone: '+441632960961' }, '/phone'],
    ['one that is too short', { ...EMAIL, phone: '+1202555010' }, '/phone'],
    ['one with a formula behind it', { ...EMAIL, phone: `${PHONE}=1` }, '/phone'],
    ['no yes or no', { ...EMAIL, sells: null }, '/sells'],
    ['a word for yes', { ...EMAIL, buys: 'yes' }, '/buys'],
    ['an empty place', { ...EMAIL, place: ' ' }, '/place'],
    ['a place of 81 letters', { ...EMAIL, place: 'a'.repeat(81) }, '/place'],
    ['a place on two lines', { ...EMAIL, place: 'Plano\nTexas' }, '/place'],
    ['a place that turns the text around', { ...EMAIL, place: '\u202esalP' }, '/place'],
    ['a formula behind signs that nobody sees', { ...EMAIL, place: '\u200f\u2067=1' }, '/place'],
    ['something that we do not ask for', { ...EMAIL, name: 'Pat' }, '/'],
  ])('is not taken with %s, and has used nothing up', async (_what, body, path) => {
    const answer = await join(body);
    expect(outcomeOf(answer)).toBe('400 invalid_request');
    const { details } = answer.json<{ error: { details: { path: string }[] } }>().error;
    expect(new Set(details.map((one) => one.path))).toEqual(new Set([path]));
    expect(await everybody()).toEqual([]);
    expect(counted).toEqual(['from 127.0.0.1']); // only like every other request
  });

  it.each([
    ['a form of a browser', 'application/x-www-form-urlencoded', 'email=pat%40example.com'],
    ['a text', 'text/plain', '{"email":"pat@example.com"}'],
  ])('is not taken from %s', async (_what, type, payload) => {
    const answer = await join({}, { headers: { 'content-type': type }, payload });
    expect(outcomeOf(answer)).toBe('415 invalid_request');
    expect(await everybody()).toEqual([]);
  });
});

/** The first limit of a list. */
function oneOf(limits: readonly { max: number; seconds: number }[]) {
  const [limit] = limits;
  if (limit === undefined) throw new Error('No limit');
  return limit;
}
const from = (remoteAddress: string) => ({ remoteAddress });

describe('how many can join', () => {
  const { address, everybody: all } = businessConfig.limits.waitlist;
  const wait = (answer: LightMyRequestResponse) => [
    outcomeOf(answer),
    Number(answer.headers['retry-after']),
  ];

  it.each([
    ['a hall', () => '203.0.113.7', '203.0.113.8'],
    // In IPv6 one phone has more addresses than there are people.
    ['a phone', (n: number) => `2001:db8:1:2:${n.toString(16)}::1`, '2001:db8:1:3::1'],
  ])('is enough for %s, and no more than that', async (_what, here, elsewhere) => {
    for (let minute = 0; minute < 10; minute += 1) {
      const answers = await joinMany(50, (n) => from(here(n)));
      expect(statusesOf(answers)).toEqual({ 204: 50 });
      now += 60;
    }
    const { max, seconds } = oneOf(address);
    now += 2 * DAY;
    expect(statusesOf(await joinMany(max, (n) => from(here(n))))).toEqual({ 204: max });
    const seconds1 = Math.ceil(seconds / max);
    const email = newEmail();
    expect(wait(await join({ email }, from(here(1))))).toEqual(['429 too_many_requests', seconds1]);
    // Somebody who is signed in there comes from the same address.
    const headers = { authorization: `Bearer ${await api.auth.tokenFor(admin)}` };
    expect(outcomeOf(await join({ email }, { ...from(here(2)), headers }))).toMatch(/^429/);
    expect(await api.db.$count(waitlist, eq(waitlist.email, email))).toBe(0);
    expect(outcomeOf(await join({ email: newEmail() }, from(elsewhere)))).toBe(204);
    expect(api.reportError).not.toHaveBeenCalled();
    now += seconds1;
    expect(outcomeOf(await join({ email }, from(here(3))))).toBe(204);
  });

  it('has an end for everybody together, and a person hears of it once and not each time', async () => {
    const network = (n: number) => from(`198.${18 + (n >> 16)}.${(n >> 8) & 255}.${n & 255}`);
    const { max, seconds } = oneOf(all);
    expect(statusesOf(await joinMany(max, network))).toEqual({ 204: max });
    expect(api.reportError).not.toHaveBeenCalled();
    const before = logs.length;
    const refused = await joinMany(1_000, (n) => network(max + n));
    expect(statusesOf(refused)).toEqual({ 429: 1_000 });
    expect(new Set(refused.map((answer) => wait(answer)[1]))).toEqual(
      new Set([Math.ceil(seconds / max)]),
    );
    const alarms = () => api.reportError.mock.calls.map(([error]) => (error as Error).name);
    expect(alarms()).toEqual(['WaitlistFull']);
    expect(Object.keys(api.reportError.mock.calls[0]?.[1] ?? {})).toEqual(['requestId']);
    const lines = logs.slice(before).filter((line) => line.includes('too many people'));
    expect(lines).toHaveLength(1);
    // They go on for two more hours, and now and then one gets in.
    for (let minute = 0; minute < 120; minute += 1) {
      now += 60;
      await joinMany(40, (n) => network(max + 1_000 + minute * 40 + n));
    }
    expect(alarms()).toEqual(Array(3).fill('WaitlistFull'));
  });

  it('has an end for everybody on one day too', async () => {
    const [hour, day] = all;
    if (hour === undefined || day === undefined) throw new Error('No limits');
    const inHour = (n: number) =>
      joinMany(hour.max, (one) => from(`198.${n}.${one >> 8}.${one & 255}`));
    for (let n = 0; n < 6; n += 1) {
      expect(statusesOf(await inHour(n))).toEqual({ 204: hour.max });
      now += HOUR;
    }
    // What the limit of the day allows at once, and what it has given back in 6 hours of 24.
    const left = day.max * 1.25 - 6 * hour.max;
    expect(statusesOf(await inHour(6))).toEqual({ 204: left, 429: hour.max - left });
  });

  it('is not used up for the others by one who is refused', async () => {
    const { max } = oneOf(address);
    await joinMany(max + 1_500, () => from('203.0.113.7'));
    const rest = oneOf(all).max - max;
    const others = await joinMany(rest, (n) => from(`203.0.${n % 100}.${100 + (n % 150)}`));
    expect(statusesOf(others)).toEqual({ 204: rest });
  });

  it('counts people behind the proxy of a host by their own address, and never the proxy', async () => {
    const few = { address: [{ max: 2, seconds: DAY }], everybody: [{ max: 1_000, seconds: DAY }] };
    const surroundings = { isLocal: false, limits: { ...LOCAL.limits, waitlist: few } };
    const right = await startTestApi(inject('databaseServerUrl'), {
      ...surroundings,
      clientAddress: { from: 'forwarded', trusted: ['uniquelocal'] },
    });
    onTestFinished(right.close);
    const person = (name: string) => ({
      ...from('10.0.0.1'),
      headers: { 'x-forwarded-for': `198.51.100.99, ${name}` },
    });
    const one = await joinMany(3, () => person('203.0.113.7'), right);
    expect(statusesOf(one)).toEqual({ 204: 2, 429: 1 });
    expect(statusesOf(await joinMany(2, () => person('203.0.113.8'), right))).toEqual({ 204: 2 });
    // With a wrong CLIENT_ADDRESS everybody seems to be the proxy. They must not share the limit of one.
    const wrong = await startTestApi(inject('databaseServerUrl'), {
      ...surroundings,
      clientAddress: { from: 'socket' },
    });
    onTestFinished(wrong.close);
    const all8 = await joinMany(8, (n) => person(`203.0.113.${n}`), wrong);
    expect(statusesOf(all8)).toEqual({ 204: 8 });
  });
});

const ask = <T>(method: 'GET' | 'POST', url: string, body?: Record<string, unknown>) =>
  api.call(admin, method, `/v1/admin/waitlist${url}`, body).then((answer) => {
    expect(answer.statusCode).toBe(200);
    return answer.json<T>();
  });
const takeFile = () => ask<{ people: number; csv: string }>('POST', '/file');
const remove = (email: string) => ask<{ wasThere: boolean }>('POST', '/removal', { email });

describe('what an admin gets', () => {
  const NONE = { sells: 0, buys: 0, runsShows: 0 };
  it('is only numbers, and only in the file who they are', async () => {
    expect(await ask('GET', '')).toEqual({ all: 0, withPhone: 0, ...NONE });
    await join({ email: newEmail(), sells: true, place: 'Plano', phone: PHONE });
    await join({ email: newEmail(), sells: true, buys: true });
    await join({ email: newEmail(), runsShows: true });
    await join({ email: newEmail() });
    expect(await ask('GET', '')).toEqual({
      all: 4,
      withPhone: 1,
      sells: 2,
      buys: 1,
      runsShows: 1,
    });
  });

  /** What a real program reads in the file. */
  function read(csv: string) {
    const { data, errors } = Papa.parse<string[]>(csv, { skipEmptyLines: true });
    expect(errors).toEqual([]);
    return data;
  }
  const HEAD = [
    'Email',
    'Phone',
    'Sells cards',
    'Buys cards',
    'Runs shows',
    'City or show',
    'Joined',
  ];

  it('is a file with everybody, and the history says who took it and how many they were', async () => {
    const before = (await historyOf('waitlist.taken')).length;
    expect(read((await takeFile()).csv)).toEqual([HEAD]);
    await join({
      email: 'First@example.com',
      sells: true,
      place: 'Dallas, Texas',
      phone: PHONE,
    });
    await join({ email: 'second@example.com', buys: true, runsShows: true });
    const createdAt = new Date('2026-12-28T23:59:59Z');
    await api.db.update(waitlist).set({ createdAt }).where(eq(waitlist.sells, true));
    const today = new Date().toISOString().slice(0, 10);
    const { people, csv } = await takeFile();
    expect(people).toBe(2);
    const [head, ...rows] = read(csv);
    expect(head).toEqual(HEAD);
    expect(rows).toHaveLength(2);
    expect(rows).toContainEqual([
      'first@example.com',
      '(202) 555-0100', // and not +1, which a spreadsheet reads as a formula
      'yes',
      '',
      '',
      'Dallas, Texas',
      '2026-12-28',
    ]);
    expect(rows).toContainEqual(['second@example.com', '', '', 'yes', 'yes', '', today]);
    const history = (await historyOf('waitlist.taken')).slice(before);
    expect(history).toMatchObject([
      { actorId: admin.id, entityId: admin.id, before: null, after: { people: 0 } },
      { actorId: admin.id, entityId: admin.id, before: null, after: { people: 2 } },
    ]);
  });

  it.each([
    ['=1+1', `'=1+1`],
    ['+1+1', `'+1+1`],
    ['-1+1', `'-1+1`],
    ['@SUM(1+1)', `'@SUM(1+1)`],
    ['=HYPERLINK("http://x.example","y")', `'=HYPERLINK("http://x.example","y")`],
    // The same signs as they stand on a keyboard for Japanese, and smaller ones.
    ['\uff1d1+1', `'\uff1d1+1`],
    ['\uff0b1+1', `'\uff0b1+1`],
    ['\uff0d1+1', `'\uff0d1+1`],
    ['\uff20SUM(1+1)', `'\uff20SUM(1+1)`],
    ['\ufe661+1', `'\ufe661+1`],
    // Together with the stroke behind it, it can also be written as one sign, which is no formula.
    ['=\u03381+1', `'=\u03381+1`],
    // Signs that nobody sees are gone before.
    ['\u200b=1+1', `'=1+1`],
    ['\u3000 =1+1', `'=1+1`],
    ['Dallas;=1+1;x', 'Dallas,=1+1,x'],
    ['Dallas,=1+1', 'Dallas,=1+1'],
    ['the "big" one', 'the "big" one'],
    ['"', '"'],
    [`O'Hare`, `O'Hare`],
    ['San José', 'San José'],
    ['東京', '東京'],
    ['\u05ea\u05dc \u05d0\u05d1\u05d9\u05d1\u200f', '\u05ea\u05dc \u05d0\u05d1\u05d9\u05d1'],
  ])('has the place %j as a text and not as a formula', async (place, expected) => {
    const answer = await join({ email: 'pat@example.com', place });
    expect(outcomeOf(answer)).toBe(204);
    const [, ...rows] = read((await takeFile()).csv);
    expect(rows.map((row) => [row[0], row[5]])).toEqual([['pat@example.com', expected]]);
  });

  it('keeps every text in its cell, also one that nobody can send us', () => {
    for (const [text, cell] of [
      ['a\r\n=1+1', 'a\r\n=1+1'],
      ['a"\n"b', 'a"\n"b'],
      ['\t=1+1', `'\t=1+1`],
      ['\n@x', `'\n@x`],
      ['\u207c1', `'\u207c1`],
      ['', ''],
    ] as const) {
      const line = [text, 'b', text].map(csvCell).join(',');
      expect(Papa.parse(line).data).toEqual([[cell, 'b', cell]]);
      expect(Papa.parse(line, { delimiter: ';' }).data).toHaveLength(1);
    }
  });

  it('is marked for Excel as UTF-8', async () => {
    const { csv } = await takeFile();
    expect([...Buffer.from(csv).subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(csv.lastIndexOf('\ufeff')).toBe(0);
  });

  it('takes somebody off, also in capitals, and the history has no email', async () => {
    await join({ email: 'pat@example.com', place: 'Plano' });
    await join({ email: 'kim@example.com' });
    const [pat] = await api.db.select().from(waitlist).where(eq(waitlist.email, 'pat@example.com'));
    const before = (await historyOf('waitlist.removed')).length;
    expect(await remove('PAT@Example.com')).toEqual({ wasThere: true });
    expect(await remove('pat@example.com')).toEqual({ wasThere: false });
    expect((await everybody()).map(({ email }) => email)).toEqual(['kim@example.com']);
    const history = (await historyOf('waitlist.removed')).slice(before);
    const entry = { actorId: admin.id, entity: 'waitlist', entityId: pat?.id };
    expect(history).toMatchObject([{ ...entry, before: null, after: null }]);
    expect(outcomeOf(await join({ email: 'pat@example.com' }))).toBe(204);
  });

  it('says to one of two who take the same person off at once that they were there', async () => {
    await join({ email: 'pat@example.com' });
    const answers = await Promise.all([1, 2, 3, 4].map(() => remove('pat@example.com')));
    expect(answers.filter(({ wasThere }) => wasThere)).toHaveLength(1);
  });
});

describe('an email and a city', () => {
  /** Easy to find, wherever they turn up. */
  const SECRETS = ['quillfeather', 'zanzibarton'];
  const EMAIL = 'pat.quillfeather@example.com';
  const PLACE = 'Zanzibarton Card Show';

  it('are in no log, job, history, error report or answer, whatever happens', async () => {
    const start = logs.length;
    const answers: LightMyRequestResponse[] = [];
    const send = async (body: object, more?: InjectOptions) => {
      const answer = await join({ email: EMAIL, place: PLACE, ...body }, more);
      answers.push(answer);
      return outcomeOf(answer);
    };
    const json = { 'content-type': 'application/json' };
    expect(await send({})).toBe(204);
    expect(await send({ sells: true })).toBe(204);
    expect(await send({ email: `${EMAIL},${EMAIL}` })).toMatch(/^400/);
    expect(await send({ place: `${PLACE}\n` + PLACE })).toMatch(/^400/);
    expect(await send({ [EMAIL]: PLACE })).toMatch(/^400/);
    expect(await send({}, { payload: `{"email":"${EMAIL}"`, headers: json })).toMatch(/^400/);
    expect(await send({}, { payload: EMAIL, headers: { 'content-type': EMAIL } })).toMatch(/^415/);
    expect(await send({ place: PLACE.repeat(5_000) })).toMatch(/^413/);
    expect(await send({}, { url: `/v1/waitlist?email=${EMAIL}` })).toBe(204);
    expect(await send({}, { url: `/v1/waitlist/${EMAIL}` })).toMatch(/^404/);
    // The first one who is refused is this one, so the alarm is about their request.
    now += 2 * DAY;
    const { max } = oneOf(businessConfig.limits.waitlist.everybody);
    const others = await joinMany(max, (n) => from(`198.18.${n >> 8}.${n & 255}`));
    expect(statusesOf(others)).toEqual({ 204: max });
    expect(await send({})).toMatch(/^429/);
    now += 2 * DAY;

    // The database refuses the row.
    await api.database.query('alter table app.waitlist add constraint no check (not buys)');
    expect(await send({ buys: true })).toMatch(/^500/);
    await api.database.query('alter table app.waitlist drop constraint no');
    // It goes away while the row waits for its turn.
    await api.asOwner.transaction(async (tx) => {
      await tx.execute('lock table app.waitlist in access exclusive mode');
      const sent = send({});
      const isWaiting = `wait_event_type = 'Lock' and datname = current_database()`;
      const end = `select pg_terminate_backend(pid) from pg_stat_activity where ${isWaiting}`;
      await expect.poll(async () => (await tx.execute(end)).rowCount).toBe(1);
      expect(await sent).toMatch(/^50/);
    });
    expect(api.reportError.mock.calls.length).toBeGreaterThanOrEqual(3);

    answers.push(await api.call(admin, 'GET', '/v1/admin/waitlist'));
    await takeFile();
    const { statusCode } = await api.call(undefined, 'POST', '/v1/admin/waitlist/removal', {
      email: EMAIL,
    });
    expect(statusCode).toBe(401);
    expect(await remove(EMAIL.toUpperCase())).toEqual({ wasThere: true });

    // What goes out of the error itself is in packages/observability.
    const reports = api.reportError.mock.calls.map(([, context]) => context);
    const lines = logs.slice(start);
    expect(lines.length).toBeGreaterThan(2_000);
    expect(lines.some((line) => line.includes('23514'))).toBe(true); // the row that was refused
    expect(lines.filter((line) => line.includes('too many people'))).toHaveLength(1);
    const places = {
      logs: lines.join('\n'),
      reports: JSON.stringify(reports),
      answers: answers.map(({ body, headers }) => body + JSON.stringify(headers)).join('\n'),
      jobs: JSON.stringify(await api.database.query('select * from pgboss.job')),
      history: JSON.stringify(await api.database.query('select * from app.audit_log')),
    };
    for (const [place, text] of Object.entries(places)) {
      expect([place, findSecrets(text.toLowerCase(), SECRETS)]).toEqual([place, []]);
    }
  });
});
