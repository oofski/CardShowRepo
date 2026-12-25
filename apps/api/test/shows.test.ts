import { auditLog, booths, shows } from '@app/db';
import type { BoothState } from '@app/domain';
import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { DAY, type Person, startTestApi, type TestApi } from './test-api.ts';

let api: TestApi;
let admin: Person;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
  admin = await api.addPerson({}, { isAdmin: true });
});
afterAll(() => api.close());

type Response = Awaited<ReturnType<TestApi['call']>>;
interface ShowBody {
  id: string;
  name: string;
  timeZone: string;
  version: number;
  startsAt: string;
  days: { date: string; opens: string; closes: string; opensAt: string; closesAt: string }[];
  organizer: { handle: string } | null;
}
const showOf = (response: Response) => response.json<ShowBody>();
const errorOf = (response: Response) => {
  const { error } = response.json<{
    error: { code: string; details?: { path: string; issue: string }[] };
  }>();
  return [response.statusCode, error.code, ...(error.details ?? [])];
};

const [FRIDAY, SATURDAY, SUNDAY] = ['2099-01-09', '2099-01-10', '2099-01-11'] as const;
const day = (date: string, opens = '09:00', closes = '17:00') => ({ date, opens, closes });
const DALLAS = {
  name: 'Dallas Card Show',
  venue: 'Convention Center',
  city: 'Allen',
  region: 'TX',
  timeZone: 'America/Chicago',
  website: 'https://www.dallascardshow.com/',
  days: [day(FRIDAY), day(SATURDAY)],
};
const add = (body: Record<string, unknown> = {}) =>
  api.call(admin, 'POST', '/v1/shows', { ...DALLAS, ...body });
const change = (who: Person, id: string, body: Record<string, unknown>) =>
  api.call(who, 'PATCH', `/v1/shows/${id}`, body);
const look = async (id: string) => showOf(await api.call(undefined, 'GET', `/v1/shows/${id}`));
const auditOf = (entityId: string) =>
  api.db
    .select()
    .from(auditLog)
    .where(eq(auditLog.entityId, entityId))
    .orderBy(asc(auditLog.createdAt));

async function addShowWithOrganizer(body: Record<string, unknown> = {}) {
  const organizer = await api.addPerson();
  const response = await add({ organizerHandle: organizer.handle, ...body });
  return { organizer, id: showOf(response).id };
}

describe('adding a show', () => {
  it('stores UTC, and answers with the clock of the show too', async () => {
    const organizer = await api.addPerson({}, { displayName: 'Olga' });
    const response = await add({ organizerHandle: organizer.handle });
    expect(response.statusCode).toBe(201);
    const { id, ...show } = response.json<ShowBody>();
    expect(show).toEqual({
      ...DALLAS,
      days: [
        {
          ...day(FRIDAY),
          opensAt: '2099-01-09T15:00:00.000Z',
          closesAt: '2099-01-09T23:00:00.000Z',
        },
        {
          ...day(SATURDAY),
          opensAt: '2099-01-10T15:00:00.000Z',
          closesAt: '2099-01-10T23:00:00.000Z',
        },
      ],
      startsAt: '2099-01-09T15:00:00.000Z',
      endsAt: '2099-01-10T23:00:00.000Z',
      isOn: false,
      isOver: false,
      isCancelled: false,
      boothCount: 0,
      organizer: { handle: organizer.handle, displayName: 'Olga' },
      version: 1,
    });
    expect(await auditOf(id)).toMatchObject([
      { actorId: admin.id, action: 'show.created', after: { name: DALLAS.name } },
    ]);
  });

  it.each([
    ['an abbreviation', { timeZone: 'EST' }, '/timeZone', 'not_a_time_zone'],
    ['a fixed offset', { timeZone: 'Etc/GMT+5' }, '/timeZone', 'not_a_time_zone'],
    [
      'a time that does not exist',
      { days: [day('2099-03-08', '02:30')] },
      '/days/0/opens',
      'no_such_time',
    ],
    [
      'a time that comes twice',
      { days: [day('2099-10-31'), day('2099-11-01', '00:30', '01:30')] },
      '/days/1/closes',
      'no_such_time',
    ],
    [
      'closing before opening',
      { days: [day(FRIDAY, '09:00', '05:00')] },
      '/days/0/closes',
      'before_opening',
    ],
    [
      'days that overlap',
      { days: [day(FRIDAY), day(FRIDAY, '16:00', '18:00')] },
      '/days/1/opens',
      'overlaps',
    ],
    ['the wrong year', { days: [day('2020-01-10')] }, '/days', 'in_the_past'],
  ])('refuses %s', async (_, body, path, issue) => {
    expect(errorOf(await add(body))).toEqual([400, 'invalid_request', { path, issue }]);
  });

  it.each([
    ['a page without https', { website: 'http://www.dallascardshow.com' }],
    ['a script', { website: 'javascript:alert(1)' }],
    ['no days', { days: [] }],
    ['too many days', { days: Array.from({ length: 15 }, () => day(FRIDAY)) }],
    ['a time with seconds', { days: [day(FRIDAY, '09:00:30')] }],
    ['a date that does not exist', { days: [day('2099-02-30')] }],
    ['half of an emoji', { name: 'Dallas \ud83c' }],
  ])('refuses %s too', async (_, body) => {
    expect(errorOf(await add(body)).slice(0, 2)).toEqual([400, 'invalid_request']);
  });

  it('writes the page as the database wants it', async () => {
    const response = await add({ website: 'HTTPS://Example.com/show' });
    expect(response.json()).toMatchObject({ website: 'https://example.com/show' });
  });

  it('tells an admin when there is no such organizer', async () => {
    expect(errorOf(await add({ organizerHandle: 'nobody_here' }))).toEqual([404, 'not_found']);
  });
});

describe('the list of shows', () => {
  // Far in the future, so that no other show of this file comes between them.
  const at = (days: number) => new Date(Date.UTC(2200, 0, 1) + days * DAY);
  const list = async (query: string) => {
    const response = await api.call(undefined, 'GET', `/v1/shows${query}`);
    expect(response.headers['cache-control']).toBe('no-store');
    return response.json<{ shows: ShowBody[]; next: string | null }>();
  };

  it('has the next one first, on pages without gaps, and leaves out what is over', async () => {
    const now = Date.now();
    const over = await api.addShow({
      startsAt: new Date(now - 2 * DAY),
      endsAt: new Date(now - 1_000),
    });
    const on = await api.addShow({ startsAt: new Date(now - DAY), endsAt: new Date(now + DAY) });
    // Three that start at the same moment.
    const later = [at(9), at(5), at(5), at(5), at(3)];
    for (const startsAt of later) await api.addShow({ startsAt });

    const all = (await list('?limit=100')).shows;
    expect(all[0]).toMatchObject({ id: on, isOn: true });
    expect(all.map((show) => show.id)).not.toContain(over);
    const starts = all.map((show) => show.startsAt);
    expect(starts).toEqual(starts.toSorted());
    expect(starts.slice(-5)).toEqual([3, 5, 5, 5, 9].map((days) => at(days).toISOString()));

    let page = await list('?limit=2');
    const paged = [...page.shows];
    while (page.next !== null) {
      page = await list(`?limit=2&after=${page.next}`);
      paged.push(...page.shows);
    }
    expect(paged).toEqual(all);
  });

  it('keeps a cancelled show until its date, and says so', async () => {
    const id = await api.addShow({ startsAt: at(20), cancelledAt: new Date() });
    const { shows: all } = await list('?limit=100');
    expect(all.find((show) => show.id === id)).toMatchObject({ isCancelled: true, isOn: false });
  });

  it('has a cursor with nothing in it that the page does not show', async () => {
    await Promise.all([api.addShow({ startsAt: at(30) }), api.addShow({ startsAt: at(31) })]);
    const { shows: page, next } = await list('?limit=1');
    const [first] = page;
    if (first === undefined || next === null) throw new Error('There is no second page');
    const cursor = Buffer.from(next, 'base64url').toString();
    expect(cursor).toBe(`${Date.parse(first.startsAt)}|${first.id}`);
  });

  it.each(['x', Buffer.from('9999999999999|x').toString('base64url')])(
    'refuses %s as a cursor',
    async (after) => {
      const response = await api.call(undefined, 'GET', `/v1/shows?after=${after}`);
      expect(errorOf(response).slice(0, 2)).toEqual([400, 'invalid_request']);
    },
  );
});

describe('one show', () => {
  it.each(['', '/booths'])('is not found when it does not exist: %s', async (path) => {
    const id = '00000000-0000-4000-8000-000000000000';
    const response = await api.call(undefined, 'GET', `/v1/shows/${id}${path}`);
    expect(errorOf(response)).toEqual([404, 'not_found']);
  });

  it('can still be opened when it is over or cancelled', async () => {
    const over = await api.addShow({ startsAt: new Date(Date.now() - 2 * DAY) });
    const cancelled = await api.addShow({ cancelledAt: new Date() });
    expect(await look(over)).toMatchObject({ isOver: true, isOn: false });
    expect(await look(cancelled)).toMatchObject({ isCancelled: true, isOver: false });
  });

  it('is not on when it is cancelled, also not on its days', async () => {
    const startsAt = new Date(Date.now() - DAY / 6);
    const id = await api.addShow({ startsAt, cancelledAt: new Date() });
    expect(await look(id)).toMatchObject({ isOn: false, isOver: false, isCancelled: true });
  });

  it('is on during the night between two days', async () => {
    const hours = (from: number, to: number) => ({
      opensAt: new Date(Date.now() + from * DAY).toISOString(),
      closesAt: new Date(Date.now() + to * DAY).toISOString(),
    });
    const days = [hours(-0.8, -0.3), hours(0.3, 0.8)];
    const id = await api.addShow({
      days,
      startsAt: new Date(Date.now() - 0.8 * DAY),
      endsAt: new Date(Date.now() + 0.8 * DAY),
    });
    expect(await look(id)).toMatchObject({ isOn: true });
  });
});

describe('changing a show', () => {
  it('changes what is named and nothing else', async () => {
    const { organizer, id } = await addShowWithOrganizer();
    const before = await look(id);
    const response = await change(organizer, id, { version: 1, name: 'Allen Card Show' });
    expect(response.json()).toMatchObject({ name: 'Allen Card Show', version: 2 });
    expect(await look(id)).toEqual({ ...before, name: 'Allen Card Show' });
    expect((await auditOf(id)).at(-1)).toMatchObject({
      actorId: organizer.id,
      action: 'show.changed',
      before: { name: DALLAS.name },
      after: { name: 'Allen Card Show' },
    });
  });

  it('changes the official page, and can take it away', async () => {
    const { organizer, id } = await addShowWithOrganizer();
    for (const [index, website] of ['https://example.com/allen', null].entries()) {
      await change(organizer, id, { version: index + 1, website });
      expect(await look(id)).toMatchObject({ website });
    }
  });

  it('leaves no trace when nothing is different', async () => {
    const { organizer, id } = await addShowWithOrganizer();
    const response = await change(organizer, id, { version: 1, ...DALLAS });
    expect(response.json()).toMatchObject({ version: 1 });
    expect(await auditOf(id)).toHaveLength(1);
  });

  it('refuses a version that is out of date', async () => {
    const { organizer, id } = await addShowWithOrganizer();
    await change(admin, id, { version: 1, venue: 'Hall B' });
    const response = await change(organizer, id, { version: 1, venue: 'Hall C' });
    expect(errorOf(response)).toEqual([409, 'version_conflict']);
  });

  it('keeps the clock at the show when only the time zone was wrong', async () => {
    const { organizer, id } = await addShowWithOrganizer();
    await change(organizer, id, { version: 1, timeZone: 'America/New_York' });
    expect((await look(id)).days[0]).toEqual({
      ...day(FRIDAY),
      opensAt: '2099-01-09T14:00:00.000Z',
      closesAt: '2099-01-09T22:00:00.000Z',
    });
  });

  it('lets only an admin say who runs it', async () => {
    const { organizer, id } = await addShowWithOrganizer();
    const friend = await api.addPerson();
    for (const organizerHandle of [friend.handle, 'nobody_here', null]) {
      const response = await change(organizer, id, { version: 1, organizerHandle });
      expect(errorOf(response)).toEqual([403, 'admin_only']);
    }
    const named = await change(admin, id, { version: 1, organizerHandle: friend.handle });
    expect(named.json()).toMatchObject({ organizer: { handle: friend.handle } });
    const taken = await change(organizer, id, { version: 2, name: 'Mine' });
    expect(errorOf(taken)).toEqual([404, 'not_found']);
    expect((await change(friend, id, { version: 2, name: 'Mine' })).statusCode).toBe(200);
    const removed = await change(admin, id, { version: 3, organizerHandle: null });
    expect(removed.json()).toMatchObject({ organizer: null });
  });

  it('is not possible any more when it is cancelled or over', async () => {
    const { organizer, id } = await addShowWithOrganizer();
    const cancelled = await change(organizer, id, { version: 1, isCancelled: true });
    expect(cancelled.json()).toMatchObject({ isCancelled: true, version: 2 });
    expect((await auditOf(id)).at(-1)).toMatchObject({ action: 'show.cancelled' });
    for (const who of [organizer, admin]) {
      const response = await change(who, id, { version: 2, days: [day(SUNDAY)] });
      expect(errorOf(response)).toEqual([409, 'show_cancelled']);
    }
    // Someone else does not even learn that.
    const stranger = await change(await api.addPerson(), id, { version: 2, name: 'Mine' });
    expect(errorOf(stranger)).toEqual([404, 'not_found']);
    const over = await api.addShow({ startsAt: new Date(Date.now() - 2 * DAY) });
    expect(errorOf(await change(admin, over, { version: 1, name: 'Late' }))).toEqual([
      409,
      'show_over',
    ]);
    const back = await change(admin, id, { version: 2, isCancelled: false });
    expect(back.statusCode).toBe(400);
  });
});

describe('the sellers of a show that changes', () => {
  /** A show with a booth in each state. Returns the states after a change. */
  async function statesAfter(body: Record<string, unknown>): Promise<BoothState[]> {
    const { organizer, id } = await addShowWithOrganizer();
    for (const status of ['invited', 'claimed', 'confirmed', 'refused'] as const) {
      const sellerId = await api.addSeller(await api.addPerson());
      await api.addBooth(id, sellerId, { status, tableNumber: '1', createdAt: new Date() });
    }
    expect((await change(organizer, id, { version: 1, ...body })).statusCode).toBe(200);
    const rows = await api.db
      .select()
      .from(booths)
      .where(eq(booths.showId, id))
      .orderBy(asc(booths.createdAt));
    return rows.map((row) => row.status);
  }

  it.each([
    ['another day', { days: [day(FRIDAY), day(SUNDAY)] }],
    ['one day more', { days: [...DALLAS.days, day(SUNDAY)] }],
  ])('are asked again after %s', async (_, body) => {
    expect(await statesAfter(body)).toEqual(['invited', 'invited', 'invited', 'refused']);
  });

  it.each([
    ['new hours', { days: [day(FRIDAY, '08:00', '20:00'), day(SATURDAY)] }],
    ['a day less, because they agreed to the others', { days: [day(SATURDAY)] }],
    ['the right time zone', { timeZone: 'America/New_York' }],
    ['another hall and name', { venue: 'Hall B', name: 'Allen Card Show' }],
    ['cancelling, which hides them all', { isCancelled: true }],
  ])('are not asked after %s', async (_, body) => {
    expect(await statesAfter(body)).toEqual(['invited', 'claimed', 'confirmed', 'refused']);
  });

  it('is written to the audit log for each booth', async () => {
    const { organizer, id } = await addShowWithOrganizer();
    const boothId = await api.addBooth(id, await api.addSeller(await api.addPerson()));
    await change(organizer, id, { version: 1, days: [day(SUNDAY)] });
    expect(await auditOf(boothId)).toMatchObject([
      {
        actorId: organizer.id,
        action: 'booth.show_moved',
        before: { status: 'claimed' },
        after: { status: 'invited' },
      },
    ]);
  });
});

describe('at the same moment', () => {
  const ROUNDS = Array.from({ length: 8 }, (_, round) => round);

  it.each(ROUNDS)('one of two edits wins (%i)', async () => {
    const { organizer, id } = await addShowWithOrganizer();
    const responses = await Promise.all([
      change(organizer, id, { version: 1, name: 'First' }),
      change(admin, id, { version: 1, venue: 'Second' }),
      change(admin, id, { version: 1, isCancelled: true }),
    ]);
    expect(responses.filter((response) => response.statusCode === 200)).toHaveLength(1);
    const [row] = await api.db.select().from(shows).where(eq(shows.id, id));
    expect(row?.version).toBe(2);
    expect(await auditOf(id)).toHaveLength(2);
  });

  it.each(ROUNDS)('nobody is shown on days that they have not agreed to (%i)', async () => {
    const { organizer, id } = await addShowWithOrganizer();
    const sellers = await Promise.all(
      Array.from({ length: 6 }, async () => {
        const owner = await api.addPerson();
        await api.addSeller(owner);
        return owner;
      }),
    );
    const dates = [...(await api.datesOf(id)), SUNDAY]; // sees both, so nobody is refused
    const claim = (owner: Person) => api.call(owner, 'POST', `/v1/shows/${id}/booths`, { dates });
    const [moved, ...claims] = await Promise.all([
      change(organizer, id, { version: 1, days: [day(SUNDAY)] }),
      ...sellers.map(claim),
    ]);
    expect([moved, ...claims].map((response) => response.statusCode)).toEqual([
      200,
      ...sellers.map(() => 201),
    ]);
    // Whoever saw the old days in the answer to their claim is asked again.
    for (const response of claims) {
      const answer = response.json<{ id: string; show: ShowBody }>();
      const sawOldDays = answer.show.days[0]?.date === FRIDAY;
      const [booth] = await api.db.select().from(booths).where(eq(booths.id, answer.id));
      expect(booth?.status).toBe(sawOldDays ? 'invited' : 'claimed');
    }
  });

  it.each(ROUNDS)('nobody joins a show that is cancelled (%i)', async () => {
    const { organizer, id } = await addShowWithOrganizer();
    const owner = await api.addPerson();
    await api.addSeller(owner);
    const dates = await api.datesOf(id);
    const [claimed, cancelled] = await Promise.all([
      api.call(owner, 'POST', `/v1/shows/${id}/booths`, { dates }),
      change(organizer, id, { version: 1, isCancelled: true }),
    ]);
    expect(cancelled.statusCode).toBe(200);
    const count = await api.db.$count(booths, eq(booths.showId, id));
    const answer = claimed.statusCode === 201 ? 201 : errorOf(claimed);
    // Whoever came first is there, and whoever came later was told.
    expect([answer, count]).toEqual(count === 1 ? [201, 1] : [[409, 'show_cancelled'], 0]);
    const seen = await api.call(undefined, 'GET', `/v1/shows/${id}/booths`);
    expect(seen.json()).toEqual({ booths: [] });
  });
});
