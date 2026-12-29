import { randomInt } from 'node:crypto';
import { inspect } from 'node:util';

import { businessConfig } from '@app/config';
import { certLookups, graderCalls, items, takeCall } from '@app/db';
import { type CertAnswer, ProviderUnavailableError } from '@app/providers';
import { eq, sql } from 'drizzle-orm';
import { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';

import { createLimiter } from '../src/limits.ts';
import { renderOpenApi } from '../src/openapi.ts';
import { outcomeOf } from './permission-table.ts';
import { type Person, startTestApi, type TestApi } from './test-api.ts';

// Whether PSA knows the number of an own slab. Nothing of its answer may stay anywhere (Q3, D62), and no answer in here
// is a real one.

const A_DAY = businessConfig.certLookupsPerDay;
const logs: string[] = [];
let api: TestApi;
let owner: Person;
let sellerId: string;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'), { logs });
  owner = await api.addPerson();
  sellerId = await api.addSeller(owner);
});
afterAll(() => api.close());
beforeEach(async () => {
  await api.database.query('delete from app.grader_calls'); // the next day
  api.grader.asked.length = 0;
  api.reportError.mockClear();
});

const found = (grade: string | null, words = 'INVENTED'): CertAnswer => ({
  status: 'found',
  record: { year: words, brand: words, cardNumber: words, player: words, variety: words, grade },
});
/** A slab with a number that no other one in here has. */
async function addSlab(values: Partial<typeof items.$inferInsert> = {}) {
  const certNumber = String(randomInt(1e7, 1e8));
  const itemId = await api.addItem(sellerId, {
    grader: 'PSA',
    certNumber,
    grade: '10',
    ...values,
  });
  return { certNumber, itemId };
}
const check = (itemId: string, who = owner, on = api) =>
  on.call(who, 'POST', `/v1/items/${itemId}/cert-check`);
const callsOfToday = async () =>
  (await api.db.select({ count: graderCalls.count }).from(graderCalls)).map(({ count }) => count);

type Expected = { status: string; grade: string | null; gradeFits: boolean | null };
it.each<[string, string | null, CertAnswer, Expected]>([
  ['the same grade', '10', found('GEM MT 10'), { status: 'found', grade: '10', gradeFits: true }],
  ['another grade', '10', found('MINT 9'), { status: 'found', grade: '9', gradeFits: false }],
  [
    'a grade that only looks the same',
    '9',
    found('MINT 9(OC)'),
    { status: 'found', grade: '9 OC', gradeFits: false },
  ],
  [
    'a grade that we cannot read',
    '10',
    found('N1 NO GRADE'),
    { status: 'found', grade: 'N1 NO GRADE', gradeFits: null },
  ],
  ['no grade', '10', found(null), { status: 'found', grade: null, gradeFits: null }],
  [
    'only a space as the grade',
    '10',
    found(' '),
    { status: 'found', grade: null, gradeFits: null },
  ],
  [
    'a grade, and we have none',
    null,
    found('MINT 9'),
    { status: 'found', grade: '9', gradeFits: null },
  ],
  [
    'that it does not know the number',
    '10',
    { status: 'not_found', record: null },
    { status: 'not_found', grade: null, gradeFits: null },
  ],
  [
    'that it has withdrawn the number',
    '10',
    { status: 'inactive', record: null },
    { status: 'inactive', grade: null, gradeFits: null },
  ],
])('the grader says %s', async (_name, grade, answer, expected) => {
  const { certNumber, itemId } = await addSlab({ grade });
  api.grader.say(certNumber, answer);
  const response = await check(itemId);
  expect(response.statusCode).toBe(200);
  expect(response.json()).toEqual({ grader: 'PSA', certNumber, ...expected });
  expect(api.grader.asked).toEqual([certNumber]);
  expect(await callsOfToday()).toEqual([1]);
});

describe('nothing of an answer stays', () => {
  const MARK = 'Zebra7';
  /** Every table of ours and of the jobs that has this text somewhere. */
  async function findInTables(text: string): Promise<string[]> {
    const tables = await api.database.query(
      `select format('%I.%I', table_schema, table_name) as name from information_schema.tables
       where table_type = 'BASE TABLE' and table_schema not in ('pg_catalog', 'information_schema')`,
    );
    expect(tables.length).toBeGreaterThan(40);
    const names: string[] = [];
    for (const name of tables.map((table) => String(table['name']))) {
      const [row] = await api.database.query(
        `select count(*)::int as count from ${name} one where strpos(lower(one::text), lower('${text}')) > 0`,
      );
      if (row?.['count'] !== 0) names.push(name);
    }
    return names;
  }
  /** Everything that leaves the process for somewhere else than the person who has asked. */
  async function watch<T>(work: () => Promise<T>) {
    const query = vi.spyOn(Client.prototype, 'query');
    const from = logs.length;
    const response = await work();
    const sent = inspect(query.mock.calls, { depth: 12, maxStringLength: null });
    query.mockRestore();
    const reported = inspect(api.reportError.mock.calls, { depth: 12, showHidden: true });
    return { response, sent, reported, lines: logs.slice(from).join('') };
  }

  it('in a table, a line of the log or a question to the database', async () => {
    const { certNumber, itemId } = await addSlab();
    api.grader.say(certNumber, found(`${MARK} 10`, MARK));
    const { response, sent, reported, lines } = await watch(() => check(itemId));
    // Only whoever has asked gets it, and only what they asked for.
    expect(response.json()).toMatchObject({ status: 'found', grade: `${MARK} 10` });
    expect(response.body.split(MARK)).toHaveLength(2);
    expect(lines).toContain('/v1/items/:itemId/cert-check');
    expect(sent).toContain('grader_calls');
    expect(`${lines}${sent}${reported}`.toLowerCase()).not.toContain(MARK.toLowerCase());
    expect(await findInTables(MARK)).toEqual([]);
    expect(await findInTables(certNumber)).toEqual(['app.items']); // so the search finds what is there
    expect(await api.db.$count(certLookups)).toBe(0);
    // Whoever loads the card again learns nothing of it either.
    const item = await api.call(owner, 'GET', `/v1/items/${itemId}`);
    expect(item.json()).toMatchObject({ slab: { check: 'not_checked' }, flags: [], version: 1 });
  });

  it('in the report of an error, also when the grader puts it there', async () => {
    const { itemId } = await addSlab();
    const cause = Object.assign(new Error(MARK), { name: MARK, code: MARK, body: MARK });
    const lookUp = vi.spyOn(api.grader.provider, 'lookUp').mockRejectedValueOnce(
      // The log lets the code of an error and the name of a constraint pass.
      Object.assign(new Error(MARK, { cause }), { name: MARK, code: MARK, constraint: MARK }),
    );
    const { response, sent, reported, lines } = await watch(() => check(itemId));
    lookUp.mockRestore();
    expect(outcomeOf(response)).toBe('503 grader_unavailable');
    expect(api.reportError).toHaveBeenCalledOnce();
    expect(reported).toContain('PSA cannot be reached or gave an unexpected answer');
    expect(lines).toContain('ProviderUnavailableError');
    expect(`${lines}${sent}${reported}${response.body}`).not.toContain(MARK);
    expect(await findInTables(MARK)).toEqual([]);
  });
});

describe('without a clear answer', () => {
  it('says so, and the call counts all the same', async () => {
    const { certNumber, itemId } = await addSlab();
    api.grader.say(certNumber, 'down');
    expect(outcomeOf(await check(itemId))).toBe('503 grader_unavailable');
    expect(await callsOfToday()).toEqual([1]);
    expect(api.reportError.mock.calls[0]?.[0]).toBeInstanceOf(ProviderUnavailableError);
    // Nobody asks a second time by themselves.
    expect(api.grader.asked).toEqual([certNumber]);
  });

  it.each<[string, unknown]>([
    ['a word that nobody knows', { status: 'pending', record: null }],
    ['a grade that is a number', { status: 'found', record: { grade: 10 } }],
    ['no grade at all', { status: 'found', record: {} }],
    ['nothing about a number that it knows', { status: 'found', record: null }],
    ['a page instead of an answer', '<html>'],
    ['nothing', undefined],
  ])('takes %s for none, and not for a mistake of ours', async (_name, answer) => {
    const { itemId } = await addSlab();
    const lookUp = vi.spyOn(api.grader.provider, 'lookUp');
    lookUp.mockResolvedValueOnce(answer as CertAnswer);
    const response = await check(itemId);
    lookUp.mockRestore();
    expect(outcomeOf(response)).toBe('503 grader_unavailable');
    expect(await callsOfToday()).toEqual([1]);
  });

  it.each([
    ['', 'silent'],
    [', also when the grader does not hear that', 'deaf'],
  ] as const)('gives up long before the app does%s', async (_name, answer) => {
    const { certNumber, itemId } = await addSlab();
    api.grader.say(certNumber, answer);
    const waits: number[] = [];
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      waits.push(ms);
      const controller = new AbortController();
      setTimeout(() => controller.abort(), 20);
      return controller.signal;
    });
    const response = await check(itemId);
    timeout.mockRestore();
    expect(outcomeOf(response)).toBe('503 grader_unavailable');
    expect(waits.at(-1)).toBeLessThanOrEqual(10_000); // the app waits for 20 seconds
    expect(await callsOfToday()).toEqual([1]);
  });

  it('says nothing about the grader when our own database is busy, because nobody has asked it', async () => {
    const { itemId } = await addSlab();
    const response = await api.asOwner.transaction(async (tx) => {
      await tx.execute(sql`lock table app.grader_calls in access exclusive mode`);
      return check(itemId);
    });
    expect(outcomeOf(response)).toBe('503 unavailable');
    expect(api.grader.asked).toEqual([]);
  });
});

describe('asks nobody', () => {
  const refused = async (itemId: string, on = api) => {
    const outcome = outcomeOf(await check(itemId, owner, on));
    return [outcome, api.grader.asked.length, await callsOfToday()];
  };

  it.each<[string, Partial<typeof items.$inferInsert>]>([
    ['a card without a slab', { grader: null, certNumber: null, grade: null }],
    ['a slab without its number', { certNumber: null }],
  ])('about %s', async (_name, values) => {
    const { itemId } = await addSlab(values);
    expect(await refused(itemId)).toEqual(['409 no_number', 0, []]);
  });

  it('about a slab of a grader that is not connected', async () => {
    const { itemId } = await addSlab({ grader: 'BGS', certNumber: '0055555555', grade: '9.5' });
    expect(await refused(itemId)).toEqual(['409 check_off', 0, []]);
    const settings = await api.call(undefined, 'GET', '/v1/settings');
    expect(settings.json()).toMatchObject({ graderChecks: ['PSA'] });
  });

  it('about any slab while no grader is connected, as online', async () => {
    const off = await startTestApi(inject('databaseServerUrl'), { graders: [] });
    try {
      const person = await off.addPerson();
      const itemId = await off.addItem(await off.addSeller(person), {
        grader: 'PSA',
        certNumber: '84512277',
        grade: '10',
      });
      expect(outcomeOf(await check(itemId, person, off))).toBe('409 check_off');
      expect(off.grader.asked).toEqual([]);
      expect(await off.db.$count(graderCalls)).toBe(0);
      const settings = await off.call(undefined, 'GET', '/v1/settings');
      expect(settings.json()).toMatchObject({ graderChecks: [] });
    } finally {
      await off.close();
    }
  });

  it('about the slab of somebody else, also when everybody can see it', async () => {
    const { itemId } = await addSlab({ visibility: 'live' });
    const other = await api.addPerson();
    await api.addSeller(other);
    expect(outcomeOf(await check(itemId, other))).toBe('404 not_found');
    expect([api.grader.asked, await callsOfToday()]).toEqual([[], []]);
  });
});

it('asks for what is saved, and compares with that', async () => {
  const { certNumber, itemId } = await addSlab({ certNumber: '11111111' });
  api.grader.say(certNumber, found('GEM MT 10'));
  api.grader.say('11111111', found('MINT 9'));
  expect((await check(itemId)).json()).toMatchObject({ certNumber: '11111111', gradeFits: false });
  await api.db.update(items).set({ certNumber }).where(eq(items.id, itemId));
  expect((await check(itemId)).json()).toMatchObject({ certNumber, gradeFits: true });
});

it('stays under the limit of a day when many ask at the same moment, together with the worker', async () => {
  const { itemId } = await addSlab();
  const [checks, taken] = await Promise.all([
    Promise.all(Array.from({ length: 50 }, () => check(itemId))),
    Promise.all(Array.from({ length: 5 }, () => takeCall(api.db, 'PSA', A_DAY))),
  ]);
  const outcomes = checks.map(outcomeOf);
  const ofWorker = taken.filter(Boolean).length;
  expect(api.grader.asked).toHaveLength(A_DAY - ofWorker);
  expect(outcomes.filter((one) => one === 200)).toHaveLength(A_DAY - ofWorker);
  expect(outcomes.filter((one) => one === '409 check_limit')).toHaveLength(25 + ofWorker);
  expect(await callsOfToday()).toEqual([A_DAY]);
  await api.database.query('update app.grader_calls set day = day - 1');
  expect(outcomeOf(await check(itemId))).toBe(200);
});

it('lets one person ask five times at once, and then again about every 5 hours, as its description says', async () => {
  const limits = businessConfig.limits.routes.graderChecks;
  expect(await renderOpenApi(api.app)).toContain(
    'Each person has 5 at once, and then one more about every 5 hours',
  );
  let hours = 0;
  const { take } = createLimiter(() => hours * 3_600_000);
  const passed: number[] = [];
  for (; hours < 24; hours += 0.1) if (take([{ key: 'person', limits }]) === 0) passed.push(hours);
  expect(passed.map(Math.round)).toEqual([0, 0, 0, 0, 0, 5, 10, 14, 19]);
});

it('refuses the sixth time of one person, and not the first one of a colleague', async () => {
  const strict = await startTestApi(inject('databaseServerUrl'), { limits: businessConfig.limits });
  try {
    const [person, colleague] = [await strict.addPerson(), await strict.addPerson()];
    const shopId = await strict.addSeller(person, { plan: 'team' });
    await strict.addStaff(shopId, colleague);
    const slab = { grader: 'PSA', certNumber: '84512277', grade: '10' } as const;
    const itemId = await strict.addItem(shopId, slab);
    const outcomes: unknown[] = [];
    for (let n = 0; n < 6; n += 1) outcomes.push(outcomeOf(await check(itemId, person, strict)));
    expect(outcomes).toEqual([200, 200, 200, 200, 200, '429 too_many_requests']);
    expect(strict.grader.asked).toHaveLength(5);
    expect(outcomeOf(await check(itemId, colleague, strict))).toBe(200);
  } finally {
    await strict.close();
  }
});
