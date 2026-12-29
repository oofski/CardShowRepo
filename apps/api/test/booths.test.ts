import { isDeepStrictEqual } from 'node:util';

import { auditLog, booths, items, shows, users } from '@app/db';
import { findSecrets } from '@app/db/testing';
import type { BoothState, SaleState, Visibility } from '@app/domain';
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
interface BoothBody {
  id: string;
  status: BoothState;
  tableNumber: string | null;
  isConfirmed: boolean;
  itemCount: number;
  sharesTable: boolean;
  seller: { handle: string };
}
const boothOf = (response: Response) => response.json<BoothBody>();
const codeOf = (response: Response) =>
  response.statusCode < 400
    ? response.statusCode
    : [response.statusCode, response.json<{ error: { code: string } }>().error.code];
const NOT_FOUND = [404, 'not_found'];
const TABLE_TAKEN = [409, 'table_taken'];

async function addSeller(account?: Parameters<TestApi['addPerson']>[1]) {
  const owner = await api.addPerson({}, account);
  return { owner, sellerId: await api.addSeller(owner) };
}
async function addShow(values?: Parameters<TestApi['addShow']>[0]) {
  const organizer = await api.addPerson();
  return { organizer, showId: await api.addShow({ organizerUserId: organizer.id, ...values }) };
}

const claim = async (who: Person, showId: string, tableNumber?: string | null, dates?: string[]) =>
  api.call(who, 'POST', `/v1/shows/${showId}/booths`, {
    tableNumber,
    dates: dates ?? (await api.datesOf(showId)),
  });
const changeTable = (who: Person, boothId: string, tableNumber: string | null) =>
  api.call(who, 'PATCH', `/v1/booths/${boothId}`, { tableNumber });
const accept = async (who: Person, boothId: string, dates?: string[]) => {
  const [booth] = await api.db.select().from(booths).where(eq(booths.id, boothId));
  const seen = dates ?? (booth === undefined ? ['2099-01-01'] : await api.datesOf(booth.showId));
  return api.call(who, 'POST', `/v1/booths/${boothId}/accept`, { dates: seen });
};
const leave = (who: Person, boothId: string) => api.call(who, 'DELETE', `/v1/booths/${boothId}`);
const invite = (who: Person, showId: string, sellerHandle: string, tableNumber?: string) =>
  api.call(who, 'POST', `/v1/shows/${showId}/invitations`, { sellerHandle, tableNumber });
const decide = (who: Person, showId: string, boothId: string, body: Record<string, unknown>) =>
  api.call(who, 'PATCH', `/v1/shows/${showId}/booths/${boothId}`, body);
const rosterOf = async (who: Person, showId: string) =>
  (await api.call(who, 'GET', `/v1/shows/${showId}/roster`)).json<{ booths: BoothBody[] }>().booths;
const boothsAt = async (showId: string) => {
  const response = await api.call(undefined, 'GET', `/v1/shows/${showId}/booths`);
  expect(response.headers['cache-control']).toBe('no-store');
  return response.json<{ booths: BoothBody[] }>().booths;
};
const lookAt = (boothId: string) => api.call(undefined, 'GET', `/v1/booths/${boothId}`);
const placesOf = async (who: Person) =>
  (await api.call(who, 'GET', '/v1/seller/booths')).json<{
    booths: { status: BoothState; show: { id: string } }[];
    itemsWithoutShow: number;
  }>();
const stateOf = async (boothId: string) =>
  (await api.db.select().from(booths).where(eq(booths.id, boothId)))[0]?.status;
const auditOf = (entityId: string) =>
  api.db
    .select()
    .from(auditLog)
    .where(eq(auditLog.entityId, entityId))
    .orderBy(asc(auditLog.createdAt));

describe('a seller', () => {
  it('says that they are at a show, and everyone sees it as not confirmed', async () => {
    const { showId } = await addShow();
    const { owner } = await addSeller({ displayName: 'Card Cave' });
    const response = await claim(owner, showId, 'Tables #537 #533');
    expect(response.statusCode).toBe(201);
    expect(response.json()).toMatchObject({
      status: 'claimed',
      tableNumber: '537, 533',
      show: { id: showId, boothCount: 1 },
    });
    const { id } = boothOf(response);
    const seen = {
      id,
      tableNumber: '537, 533',
      isConfirmed: false,
      seller: { handle: owner.handle, displayName: 'Card Cave' },
      itemCount: 0,
    };
    expect(await boothsAt(showId)).toEqual([seen]);
    const show = (await api.call(undefined, 'GET', `/v1/shows/${showId}`)).json<object>();
    expect(show).toMatchObject({ boothCount: 1 });
    expect((await lookAt(id)).json()).toEqual({ ...seen, show });
  });

  it('can leave the table open, and is at a show once', async () => {
    const { showId } = await addShow();
    const { owner } = await addSeller();
    expect((await claim(owner, showId)).json()).toMatchObject({ tableNumber: null });
    expect(codeOf(await claim(owner, showId, '12'))).toEqual([409, 'already_there']);
  });

  it('is told when a text is not a table', async () => {
    const { showId } = await addShow();
    const { owner } = await addSeller();
    const response = await claim(owner, showId, 'Table #');
    expect(response.json()).toMatchObject({
      error: { details: [{ path: '/tableNumber', issue: 'not_a_table' }] },
    });
    expect(await boothsAt(showId)).toEqual([]);
  });

  it.each([
    ['half of an emoji', 'a\ud800'],
    // 16 numbers of four digits: short enough as typed, and too long with the spaces that we add.
    ['a list that is too long', Array.from({ length: 16 }, (_, index) => 1264 + index).join(',')],
  ])('is told when a table is %s', async (_, tableNumber) => {
    const { showId } = await addShow();
    const { owner } = await addSeller();
    expect(codeOf(await claim(owner, showId, tableNumber))).toEqual([400, 'invalid_request']);
    expect(await boothsAt(showId)).toEqual([]);
  });

  it('can send back what the answer says, and so can the show', async () => {
    const { organizer, showId } = await addShow();
    const { owner } = await addSeller();
    const claimed = await claim(owner, showId, '1264,1265,1266,1267,1268,1269,1270,1271');
    const { id, tableNumber } = boothOf(claimed);
    expect(tableNumber).toBe('1264, 1265, 1266, 1267, 1268, 1269, 1270, 1271');
    expect(codeOf(await changeTable(owner, id, tableNumber))).toBe(200);
    const confirmed = await decide(organizer, showId, id, { decision: 'confirm', tableNumber });
    expect(confirmed.json()).toMatchObject({ status: 'confirmed', tableNumber });
  });

  it('has to be confirmed again after changing the table', async () => {
    const { showId } = await addShow();
    const { owner, sellerId } = await addSeller();
    const id = await api.addBooth(showId, sellerId, { status: 'confirmed', tableNumber: '214' });
    expect((await changeTable(owner, id, ' Table 214')).json()).toMatchObject({
      status: 'confirmed',
    });
    expect((await changeTable(owner, id, '215')).json()).toMatchObject({
      status: 'claimed',
      tableNumber: '215',
    });
    expect((await changeTable(owner, id, null)).json()).toMatchObject({ tableNumber: null });
    expect(await auditOf(id)).toMatchObject([
      {
        actorId: owner.id,
        action: 'booth.table_claimed',
        before: { showId, sellerId, status: 'confirmed', tableNumber: '214' },
        after: { status: 'claimed', tableNumber: '215' },
      },
      { after: { tableNumber: null } },
    ]);
  });

  it('cannot take a table that the show has confirmed for another', async () => {
    const { showId } = await addShow();
    const [holder, other, sharer] = [await addSeller(), await addSeller(), await addSeller()];
    const held = await api.addBooth(showId, holder.sellerId, {
      status: 'confirmed',
      tableNumber: '214-216',
    });
    for (const tableNumber of ['215', '#210 #216', '200-300', 'Booth215', '215\u200b']) {
      expect(codeOf(await claim(other.owner, showId, tableNumber))).toEqual(TABLE_TAKEN);
    }
    const { id } = boothOf(await claim(other.owner, showId, '217'));
    expect(codeOf(await changeTable(other.owner, id, '216'))).toEqual(TABLE_TAKEN);
    // One that is only claimed is not taken: we do not know who is right.
    expect(codeOf(await claim(sharer.owner, showId, '217'))).toBe(201);
    // Nor is the one of someone who is suspended. The same table at another show never matters.
    await api.db.update(users).set({ status: 'suspended' }).where(eq(users.id, holder.owner.id));
    expect(codeOf(await changeTable(other.owner, id, '216'))).toBe(200);
    expect(await stateOf(held)).toBe('confirmed');
  });

  it.each([
    ['12-A', 'Booth 12-A'],
    ['North 5', 'Booth North 5'],
    ['214', 'Booth number 214'],
  ])('cannot take %j of another as %j', async (tableNumber, typed) => {
    const { organizer, showId } = await addShow();
    const [holder, other] = [await addSeller(), await addSeller()];
    await api.addBooth(showId, holder.sellerId, { status: 'confirmed', tableNumber });
    expect(codeOf(await claim(other.owner, showId, typed))).toEqual(TABLE_TAKEN);
    // The show can put both there, and then it reads that they share it.
    await api.addBooth(showId, other.sellerId, { status: 'confirmed', tableNumber: typed });
    const roster = await rosterOf(organizer, showId);
    expect(roster.map((booth) => booth.sharesTable)).toEqual([true, true]);
  });

  it('can add tables to the one that is confirmed for them', async () => {
    const { showId } = await addShow();
    const { owner, sellerId } = await addSeller();
    const id = await api.addBooth(showId, sellerId, { status: 'confirmed', tableNumber: '214' });
    expect((await changeTable(owner, id, '214-216')).json()).toMatchObject({
      status: 'claimed',
      tableNumber: '214-216',
    });
  });

  it('leaves, and can come back', async () => {
    const { showId } = await addShow();
    const { owner, sellerId } = await addSeller();
    const { id } = boothOf(await claim(owner, showId, '12'));
    expect(codeOf(await leave(owner, id))).toBe(204);
    expect(await boothsAt(showId)).toEqual([]);
    expect(codeOf(await lookAt(id))).toEqual(NOT_FOUND);
    expect(codeOf(await leave(owner, id))).toEqual(NOT_FOUND);
    expect((await auditOf(id)).at(-1)).toMatchObject({
      action: 'booth.left',
      before: { showId, sellerId, status: 'claimed', tableNumber: '12' },
    });
    expect(codeOf(await claim(owner, showId))).toBe(201);
  });

  it('cannot get around a refusal', async () => {
    const { showId } = await addShow();
    const { owner, sellerId } = await addSeller();
    const id = await api.addBooth(showId, sellerId, { status: 'refused', tableNumber: '12' });
    const attempts = [
      claim(owner, showId, '13'),
      changeTable(owner, id, '13'),
      accept(owner, id),
      leave(owner, id),
    ];
    for (const attempt of attempts) expect(codeOf(await attempt)).toEqual([409, 'refused']);
    expect(await placesOf(owner)).toMatchObject({ booths: [{ id, status: 'refused' }] });
  });

  it('cannot change anything at a show that is over or cancelled', async () => {
    const { owner, sellerId } = await addSeller();
    const guest = await addSeller();
    for (const [code, values] of [
      ['show_over', { startsAt: new Date(Date.now() - 2 * DAY) }],
      ['show_cancelled', { cancelledAt: new Date() }],
    ] as const) {
      const { organizer, showId } = await addShow(values);
      const id = await api.addBooth(showId, sellerId);
      const attempts = [
        claim(guest.owner, showId),
        changeTable(owner, id, '13'),
        accept(owner, id),
        leave(owner, id),
        invite(organizer, showId, guest.owner.handle),
        decide(organizer, showId, id, { decision: 'confirm' }),
      ];
      for (const attempt of attempts) expect(codeOf(await attempt)).toEqual([409, code]);
      expect(await rosterOf(organizer, showId)).toHaveLength(1);
    }
  });

  it('sees where they are next, and how many items have no show', async () => {
    const { owner, sellerId } = await addSeller();
    await api.addItem(sellerId, { visibility: 'next_show' });
    await api.addItem(sellerId, { visibility: 'next_show', saleState: 'reserved' });
    await api.addItem(sellerId, { visibility: 'next_show', saleState: 'completed' });
    await api.addItem(sellerId, { visibility: 'live' });
    const over = await addShow({ startsAt: new Date(Date.now() - 2 * DAY) });
    await api.addBooth(over.showId, sellerId);
    const invited = await addShow({ startsAt: new Date(Date.now() + 5 * DAY) });
    await api.addBooth(invited.showId, sellerId, { status: 'invited' });
    const cancelled = await addShow({
      startsAt: new Date(Date.now() + 3 * DAY),
      cancelledAt: new Date(),
    });
    await api.addBooth(cancelled.showId, sellerId);
    expect(await placesOf(owner)).toMatchObject({
      booths: [
        { status: 'claimed', show: { id: cancelled.showId, isCancelled: true } },
        { status: 'invited', show: { id: invited.showId } },
      ],
      itemsWithoutShow: 2,
    });
    const next = await addShow();
    await api.addBooth(next.showId, sellerId);
    expect((await placesOf(owner)).itemsWithoutShow).toBe(0);
  });
});

describe('the show', () => {
  it('invites a seller, and nobody sees it until they accept', async () => {
    const { organizer, showId } = await addShow();
    const { owner, sellerId } = await addSeller();
    await api.addItem(sellerId, { visibility: 'next_show' });
    const invited = await invite(organizer, showId, owner.handle, '#14');
    expect(invited.statusCode).toBe(201);
    expect(invited.json()).toMatchObject({ status: 'invited', tableNumber: '14' });
    const { id } = boothOf(invited);

    expect(await boothsAt(showId)).toEqual([]);
    expect((await lookAt(id)).json()).toMatchObject({ error: { code: 'not_found' } });
    const show = await api.call(undefined, 'GET', `/v1/shows/${showId}`);
    expect(show.json()).toMatchObject({ boothCount: 0 });
    expect(await placesOf(owner)).toMatchObject({ booths: [{ id, status: 'invited' }] });

    for (const attempt of [
      () => claim(owner, showId),
      () => changeTable(owner, id, '15'),
      () => decide(organizer, showId, id, { decision: 'confirm' }),
      () => invite(organizer, showId, owner.handle),
    ]) {
      expect(codeOf(await attempt())).toEqual([409, 'not_accepted']);
    }

    expect((await accept(owner, id)).json()).toMatchObject({ status: 'confirmed' });
    expect(await boothsAt(showId)).toMatchObject([
      { id, tableNumber: '14', isConfirmed: true, itemCount: 1 },
    ]);
    expect(codeOf(await accept(owner, id))).toEqual([409, 'already_there']);
    expect(await auditOf(id)).toMatchObject([
      { actorId: organizer.id, action: 'booth.invited', before: { status: 'none' } },
      { actorId: owner.id, action: 'booth.accepted' },
    ]);
  });

  it('lets a seller decline', async () => {
    const { organizer, showId } = await addShow();
    const { owner } = await addSeller();
    const { id } = boothOf(await invite(organizer, showId, owner.handle));
    expect(codeOf(await leave(owner, id))).toBe(204);
    expect(await rosterOf(organizer, showId)).toEqual([]);
  });

  it('never learns why a handle cannot be invited', async () => {
    const { organizer, showId } = await addShow();
    const buyer = await api.addPerson();
    const suspended = await addSeller({ status: 'suspended' });
    // Also one who was there before they were suspended.
    const gone = await addSeller({ status: 'suspended' });
    const goneBooth = await api.addBooth(showId, gone.sellerId, { status: 'confirmed' });
    const handles = [buyer, suspended.owner, gone.owner].map((person) => person.handle);
    const answers = await Promise.all(
      ['nobody_here', ...handles].map(async (handle) => {
        const response = await invite(organizer, showId, handle);
        const { error } = response.json<{ error: Record<string, string> }>();
        return { status: response.statusCode, ...error, requestId: '' };
      }),
    );
    const message = 'There is no such seller';
    expect(answers).toEqual(
      answers.map(() => ({ status: 404, code: 'not_found', message, requestId: '' })),
    );
    expect(await rosterOf(organizer, showId)).toEqual([]);
    const decided = await decide(organizer, showId, goneBooth, { decision: 'refuse' });
    expect(codeOf(decided)).toEqual(NOT_FOUND);
  });

  it('confirms, moves and refuses a booth, and can ask a refused seller again', async () => {
    const { organizer, showId } = await addShow();
    const { owner } = await addSeller();
    const { id } = boothOf(await claim(owner, showId, '12'));
    const steps = [
      [{ decision: 'confirm' }, { status: 'confirmed', tableNumber: '12' }],
      [{ tableNumber: '14' }, { status: 'confirmed', tableNumber: '14' }],
      [
        { decision: 'confirm', tableNumber: '15' },
        { status: 'confirmed', tableNumber: '15' },
      ],
      [{ decision: 'refuse' }, { status: 'refused', tableNumber: '15' }],
      [{ decision: 'refuse' }, { status: 'refused', tableNumber: '15' }], // nothing to change
    ] as const;
    for (const [body, expected] of steps) {
      expect((await decide(organizer, showId, id, body)).json()).toMatchObject(expected);
    }
    expect(await boothsAt(showId)).toEqual([]);
    for (const body of [{ decision: 'confirm' }, { tableNumber: '1' }]) {
      expect(codeOf(await decide(organizer, showId, id, body))).toEqual([409, 'refused']);
    }
    // Without the table that the show has refused.
    expect((await invite(organizer, showId, owner.handle)).json()).toMatchObject({
      id,
      status: 'invited',
      tableNumber: null,
    });
    expect((await auditOf(id)).map((entry) => entry.action)).toEqual([
      'booth.claimed',
      'booth.confirmed',
      'booth.table_assigned',
      'booth.confirmed',
      'booth.refused',
      'booth.invited',
    ]);
  });

  it('can put two sellers at one table', async () => {
    const { organizer, showId } = await addShow();
    const [holder, claimer, other] = [await addSeller(), await addSeller(), await addSeller()];
    const held = { status: 'confirmed', tableNumber: '214' } as const;
    await api.addBooth(showId, holder.sellerId, held);
    const claimed = await api.addBooth(showId, claimer.sellerId, { tableNumber: '214' });
    const placed = await api.addBooth(showId, other.sellerId, { status: 'confirmed' });
    for (const [id, body] of [
      [claimed, { decision: 'confirm' }],
      [placed, { tableNumber: '214' }],
    ] as const) {
      const response = await decide(organizer, showId, id, body);
      expect(response.json()).toMatchObject({ ...held, sharesTable: true });
    }
  });

  it('only decides about its own booths, and an empty change is a mistake', async () => {
    const [mine, other] = [await addShow(), await addShow()];
    const id = await api.addBooth(other.showId, (await addSeller()).sellerId);
    const refuse = { decision: 'refuse' };
    expect(codeOf(await decide(mine.organizer, mine.showId, id, refuse))).toEqual(NOT_FOUND);
    expect(codeOf(await decide(mine.organizer, other.showId, id, refuse))).toEqual(NOT_FOUND);
    expect(await stateOf(id)).toBe('claimed');
    const empty = await decide(other.organizer, other.showId, id, {});
    expect(codeOf(empty)).toEqual([400, 'invalid_request']);
  });

  it('has a roster with every state, by table, that says who shares one', async () => {
    const { organizer, showId } = await addShow();
    const places = [
      ['1000', 'claimed'],
      ['22', 'confirmed'],
      [null, 'claimed'],
      ['20-24', 'invited'], // the show can put two at one table
      ['3', 'confirmed'],
      ['3', 'refused'],
      ['A2', 'claimed'],
      ['A12', 'claimed'],
    ] as const;
    for (const [tableNumber, status] of places) {
      await api.addBooth(showId, (await addSeller()).sellerId, { tableNumber, status });
    }
    const response = await api.call(organizer, 'GET', `/v1/shows/${showId}/roster`);
    expect(response.json()).toMatchObject({
      show: { id: showId, version: 1, organizer: { handle: organizer.handle }, boothCount: 6 },
    });
    const roster = await rosterOf(organizer, showId);
    expect(roster.map((booth) => booth.tableNumber)).toEqual(
      ['3', '3', '20-24', '22', '1000', 'A2', 'A12', null], //
    );
    const sharing = roster.filter((booth) => booth.sharesTable);
    expect(sharing.map((booth) => booth.tableNumber)).toEqual(['20-24', '22']);
    const seen = await boothsAt(showId);
    expect(seen.map((booth) => booth.tableNumber)).toEqual(['3', '22', '1000', 'A2', 'A12', null]);
    expect(await rosterOf(admin, showId)).toEqual(roster);
  });
});

describe('a show that moves to other days', () => {
  const move = async (who: Person, showId: string, version: number) => {
    const days = [{ date: `2099-01-0${version}`, opens: '09:00', closes: '17:00' }];
    const response = await api.call(who, 'PATCH', `/v1/shows/${showId}`, { version, days });
    expect(response.statusCode).toBe(200);
  };

  it('is not joined from a page that shows the old days', async () => {
    const { organizer, showId } = await addShow();
    const [asked, late] = [await addSeller(), await addSeller()];
    const booth = boothOf(await invite(organizer, showId, asked.owner.handle));
    const setDates = async (version: number, dates: string[]) => {
      const days = dates.map((date) => ({ date, opens: '09:00', closes: '17:00' }));
      const changed = await api.call(organizer, 'PATCH', `/v1/shows/${showId}`, { version, days });
      expect(changed.statusCode).toBe(200);
    };
    await setDates(1, ['2099-01-09', '2099-01-11']);
    const seen = await api.datesOf(showId);
    await setDates(2, ['2099-01-09', '2099-01-10', '2099-01-11']); // begins and ends as before
    for (const answer of [
      await accept(asked.owner, booth.id, seen),
      await claim(late.owner, showId, null, seen),
    ]) {
      expect(codeOf(answer)).toEqual([409, 'show_moved']);
    }
    expect(await boothsAt(showId)).toEqual([]);

    const now = await api.datesOf(showId);
    await setDates(3, ['2099-01-10']); // a day less asks for nothing new
    expect((await accept(asked.owner, booth.id, now)).statusCode).toBe(200);
    expect((await claim(late.owner, showId, null, now)).statusCode).toBe(201);
  });

  it('never shows a booth with days that its seller has not agreed to', async () => {
    const { organizer, showId } = await addShow();
    const { owner } = await addSeller();
    const booth = boothOf(await claim(owner, showId));
    for (let version = 1; version < 9; version += 1) {
      const before = await api.datesOf(showId);
      let isMoving = true;
      const read = async () => {
        const seen: string[][] = [];
        while (isMoving) {
          const answer = await api.call(undefined, 'GET', `/v1/booths/${booth.id}`);
          if (answer.statusCode === 404) continue;
          const { show } = answer.json<{ show: { days: { date: string }[] } }>();
          seen.push(show.days.map((day) => day.date));
        }
        return seen;
      };
      const readers = Promise.all([read(), read(), read(), read()]);
      await move(organizer, showId, version);
      isMoving = false;
      for (const dates of (await readers).flat()) expect(dates).toEqual(before);
      await accept(owner, booth.id);
    }
  });

  it('has to confirm a table that only the seller has named', async () => {
    const { organizer, showId } = await addShow();
    const { owner } = await addSeller();
    const booth = boothOf(await claim(owner, showId, '214'));
    await decide(organizer, showId, booth.id, { decision: 'confirm' });
    await changeTable(owner, booth.id, '999');
    await move(organizer, showId, 1);
    expect((await accept(owner, booth.id)).json()).toMatchObject({ status: 'claimed' });
  });

  it('confirms a seller by giving them the same table again', async () => {
    const { organizer, showId } = await addShow();
    const { owner } = await addSeller();
    const booth = boothOf(await claim(owner, showId, '214'));
    await move(organizer, showId, 1);
    await decide(organizer, showId, booth.id, { tableNumber: '214' });
    expect((await accept(owner, booth.id)).json()).toMatchObject({ status: 'confirmed' });
  });

  it('does not confirm a seller by that', async () => {
    const { organizer, showId } = await addShow();
    const [waiting, agreed, asked] = [await addSeller(), await addSeller(), await addSeller()];
    const claimed = boothOf(await claim(waiting.owner, showId, '214'));
    const confirmed = boothOf(await claim(agreed.owner, showId, '214'));
    await decide(organizer, showId, confirmed.id, { decision: 'confirm' });
    const invited = boothOf(await invite(organizer, showId, asked.owner.handle, '7'));
    await move(organizer, showId, 1);
    await move(organizer, showId, 2); // now each of them is an invitation already
    expect(await boothsAt(showId)).toEqual([]);

    const back = await accept(waiting.owner, claimed.id);
    expect(back.json()).toMatchObject({ status: 'claimed', tableNumber: '214' });
    expect((await auditOf(claimed.id)).at(-1)).toMatchObject({
      actorId: waiting.owner.id,
      action: 'booth.claim_renewed',
    });
    await accept(agreed.owner, confirmed.id);
    await accept(asked.owner, invited.id);
    const seen = await boothsAt(showId);
    expect(new Map(seen.map((booth) => [booth.id, booth.isConfirmed]))).toEqual(
      new Map([
        [invited.id, true],
        [claimed.id, false],
        [confirmed.id, true],
      ]),
    );
  });

  it('keeps a table for the seller that the show has confirmed there', async () => {
    const { organizer, showId } = await addShow();
    const [waiting, agreed] = [await addSeller(), await addSeller()];
    const claimed = boothOf(await claim(waiting.owner, showId, '214'));
    await api.addBooth(showId, agreed.sellerId, { status: 'confirmed', tableNumber: '214-216' });
    await move(organizer, showId, 1);
    const [, held] = await rosterOf(organizer, showId);
    if (held === undefined) throw new Error('The booth is gone');
    await accept(agreed.owner, held.id);
    expect(codeOf(await accept(waiting.owner, claimed.id))).toEqual(TABLE_TAKEN);
    // The seller can still leave, and name another table.
    await leave(waiting.owner, claimed.id);
    expect(codeOf(await claim(waiting.owner, showId, '217'))).toBe(201);
  });

  it('confirms a seller when the show has given them a table since', async () => {
    const { organizer, showId } = await addShow();
    const { owner } = await addSeller();
    const { id } = boothOf(await claim(owner, showId, '214'));
    await move(organizer, showId, 1);
    await decide(organizer, showId, id, { tableNumber: '215' });
    expect((await accept(owner, id)).json()).toMatchObject({
      status: 'confirmed',
      tableNumber: '215',
    });
  });
});

describe('what is at a booth', () => {
  const at = (from: number, to: number) => ({
    startsAt: new Date(Date.now() + from * DAY),
    endsAt: new Date(Date.now() + to * DAY),
  });

  it.each<[Visibility, SaleState, number]>([
    ['live', 'available', 1],
    ['live', 'reserved', 1],
    ['teaser', 'available', 1],
    ['next_show', 'available', 1],
    ['private', 'available', 0],
    ['private', 'reserved', 0],
    ['live', 'sold', 0],
    ['live', 'completed', 0],
    ['live', 'refunded', 0],
  ])('counts an item that is %s and %s: %i', async (visibility, saleState, count) => {
    const { showId } = await addShow();
    const { sellerId } = await addSeller();
    const id = await api.addBooth(showId, sellerId);
    await api.addItem(sellerId, { visibility, saleState });
    await api.addItem((await addSeller()).sellerId, { visibility: 'live' }); // of someone else
    expect(boothOf(await lookAt(id)).itemCount).toBe(count);
  });

  /**
   * A seller with one item for the next show and one live item, at shows from day to day. Says how many
   * items each booth has, and undefined when the booth is not public.
   */
  async function countsAt(
    places: { days: [number, number]; status?: BoothState; isCancelled?: boolean }[],
  ) {
    const { sellerId } = await addSeller();
    await api.addItem(sellerId, { visibility: 'next_show' });
    await api.addItem(sellerId, { visibility: 'live' });
    const ids: string[] = [];
    for (const { days, status = 'claimed', isCancelled } of places) {
      const showId = await api.addShow({
        ...at(...days),
        cancelledAt: isCancelled ? new Date() : null,
      });
      ids.push(await api.addBooth(showId, sellerId, { status }));
    }
    const answers = await Promise.all(ids.map(lookAt));
    return answers.map((answer) => boothOf(answer).itemCount as number | undefined);
  }

  it.each<[string, Parameters<typeof countsAt>[0], (number | undefined)[]]>([
    ['one show ahead', [{ days: [2, 3] }], [2]],
    ['a show that is on', [{ days: [-1, 1] }], [2]],
    ['one after another', [{ days: [5, 6] }, { days: [2, 3] }], [1, 2]],
    ['two that overlap', [{ days: [2, 5] }, { days: [4, 6] }], [2, 2]],
    ['one that is over', [{ days: [-3, -2] }, { days: [2, 3] }], [undefined, 2]],
    [
      'an earlier one that is cancelled',
      [{ days: [1, 2], isCancelled: true }, { days: [3, 4] }],
      [undefined, 2],
    ],
    [
      'an earlier one that is only an invitation',
      [{ days: [1, 2], status: 'invited' }, { days: [3, 4] }],
      [undefined, 2],
    ],
    [
      'an earlier one that refused',
      [{ days: [1, 2], status: 'refused' }, { days: [3, 4] }],
      [undefined, 2],
    ],
    [
      'an earlier one that is confirmed',
      [{ days: [1, 2], status: 'confirmed' }, { days: [3, 4] }],
      [2, 1],
    ],
  ])('has the items for the next show with %s', async (_, places, counts) => {
    expect(await countsAt(places)).toEqual(counts);
  });

  it('moves to the later show when the seller leaves the first one', async () => {
    const { owner, sellerId } = await addSeller();
    await api.addItem(sellerId, { visibility: 'next_show' });
    const first = await api.addBooth(await api.addShow(at(1, 2)), sellerId);
    const second = await api.addBooth(await api.addShow(at(3, 4)), sellerId);
    expect(boothOf(await lookAt(second)).itemCount).toBe(0);
    await leave(owner, first);
    expect(boothOf(await lookAt(second)).itemCount).toBe(1);
  });
});

describe('what everyone can read', () => {
  it('gives the same answer for every booth that is not public', async () => {
    const { showId } = await addShow();
    const cancelled = await addShow({ cancelledAt: new Date() });
    const suspended = await addSeller({ status: 'suspended' });
    const ids = [
      '00000000-0000-4000-8000-000000000000',
      await api.addBooth(showId, (await addSeller()).sellerId, { status: 'invited' }),
      await api.addBooth(showId, (await addSeller()).sellerId, { status: 'refused' }),
      await api.addBooth(cancelled.showId, (await addSeller()).sellerId),
      await api.addBooth(showId, suspended.sellerId, { status: 'confirmed' }),
    ];
    const answers = await Promise.all(ids.map(lookAt));
    const plain = answers.map(({ statusCode, headers, body }) => {
      const { 'x-request-id': id, date: _date, ...rest } = headers;
      return { statusCode, headers: rest, body: body.replace(String(id), '') };
    });
    expect(new Set(plain.map((answer) => JSON.stringify(answer))).size).toBe(1);
    expect(plain[0]?.statusCode).toBe(404);
    expect(await boothsAt(showId)).toEqual([]);
  });

  it('never has anything private in it', async () => {
    const organizer = await api.addPerson(
      { email: 'organizer.secret@example.com' },
      { handle: 'secret_organizer', displayName: 'Secret Organizer' },
    );
    const { owner, sellerId } = await addSeller();
    // Long enough not to appear in a random id by chance.
    const hiddenNumbers = {
      version: 1_357_924_680,
      costCents: 987_654_321,
      priceCents: 876_543_219,
      certNumber: '9845122770',
    };
    const { version, certNumber, ...cents } = hiddenNumbers;
    const showId = await api.addShow({ organizerUserId: organizer.id, version });
    const later = await api.addShow({ startsAt: new Date(Date.now() + 30 * DAY) });
    const id = await api.addBooth(showId, sellerId, { status: 'confirmed', tableNumber: '7' });
    const claimedId = await api.addBooth(later, sellerId);
    const hidden = await addSeller();
    await api.addBooth(showId, hidden.sellerId, { status: 'refused', tableNumber: 'Hiddentable' });
    const itemIds = [
      await api.addItem(sellerId, { visibility: 'live', ...cents }),
      // No number may tell that there are 7 more.
      ...(await Promise.all(Array.from({ length: 7 }, () => api.addItem(sellerId)))),
    ];
    await api.db
      .update(items)
      .set({ grader: 'PSA', certNumber, grade: '9' })
      .where(eq(items.sellerId, sellerId));
    await api.db.update(shows).set({ createdAt: new Date(0) });
    const stored = JSON.stringify([
      await api.db.select().from(items),
      await api.db.select().from(shows),
    ]);
    const missing = Object.values(hiddenNumbers).filter((value) => !stored.includes(String(value)));
    expect(missing).toEqual([]);

    const urls = [
      '/v1/shows',
      '/v1/shows?limit=1',
      `/v1/shows/${showId}`,
      `/v1/shows/${showId}/booths`,
      `/v1/shows/${later}/booths`,
      `/v1/booths/${id}`,
      `/v1/booths/${claimedId}`,
    ];
    // Someone who is signed in reads the same as everyone else, also when it is about themselves.
    const read = async (who: Person | undefined) => {
      const answers = await Promise.all(urls.map((url) => api.call(who, 'GET', url)));
      expect(answers.map((answer) => answer.statusCode)).toEqual(urls.map(() => 200));
      return answers.map((answer) => answer.body).join('\n');
    };
    const text = await read(undefined);
    expect(await read(owner)).toBe(text);
    expect(await read(organizer)).toBe(text);

    expect(text).toContain(owner.handle);
    const people = [owner, organizer, hidden.owner];
    const secrets = [
      ...people.flatMap((person) => [person.id, String(person.email), String(person.phone)]),
      ...itemIds,
      sellerId,
      hidden.sellerId,
      hidden.owner.handle,
      organizer.handle,
      'Secret Organizer',
      'Hiddentable',
      ...Object.values(hiddenNumbers).map(String),
      '1970-01-01',
      'organizer',
      'version',
      'status',
      'claimed',
      'invited',
      'refused',
      'suspended',
      'private',
      'sellerId',
      'createdAt',
      'updatedAt',
      'isNext',
    ];
    expect(findSecrets(text, secrets)).toEqual([]);
    expect(boothOf(await lookAt(id)).itemCount).toBe(1);
  });
});

describe('at the same moment', () => {
  const ROUNDS = Array.from({ length: 8 }, (_, round) => round);

  it.each(ROUNDS)('nobody gets a table that is confirmed for someone else (%i)', async () => {
    const { organizer, showId } = await addShow();
    const [first, second, third] = [await addSeller(), await addSeller(), await addSeller()];
    const held = await api.addBooth(showId, first.sellerId, { tableNumber: '214' });
    const mine = await api.addBooth(showId, third.sellerId, { tableNumber: '10' });
    const [confirmed, claimed, changed] = await Promise.all([
      decide(organizer, showId, held, { decision: 'confirm' }),
      claim(second.owner, showId, '214-216'),
      changeTable(third.owner, mine, '213, 214'),
    ]);
    expect(codeOf(confirmed)).toBe(200);
    const [confirmation] = await auditOf(held);
    if (confirmation === undefined) throw new Error('The booth was not confirmed');
    /** Refused, or in time: before the show confirmed the table for the first seller. */
    const isRight = async (response: Response) => {
      if (response.statusCode >= 400) return isDeepStrictEqual(codeOf(response), TABLE_TAKEN);
      const [entry] = await auditOf(boothOf(response).id);
      return entry !== undefined && entry.createdAt <= confirmation.createdAt;
    };
    expect(await Promise.all([claimed, changed].map(isRight))).toEqual([true, true]);
    // From now on nobody gets it, however many try.
    const others = await Promise.all(Array.from({ length: 4 }, () => addSeller()));
    const late = await Promise.all(others.map(({ owner }) => claim(owner, showId, '214')));
    expect(late.map(codeOf)).toEqual(late.map(() => TABLE_TAKEN));
  });

  it.each(ROUNDS)('a refusal holds, whatever the seller does (%i)', async () => {
    const { organizer, showId } = await addShow();
    const { owner, sellerId } = await addSeller();
    const id = await api.addBooth(showId, sellerId, { tableNumber: '1' });
    const comeBack = async () => {
      await leave(owner, id);
      return claim(owner, showId, '3');
    };
    const [refused] = await Promise.all([
      decide(organizer, showId, id, { decision: 'refuse' }),
      changeTable(owner, id, '2'),
      comeBack(),
    ]);
    const rows = await api.db.select().from(booths).where(eq(booths.showId, showId));
    // When the seller left first, there was nothing to refuse.
    expect([codeOf(refused), rows]).toMatchObject(
      refused.statusCode === 200
        ? [200, [{ id, status: 'refused' }]]
        : [NOT_FOUND, [{ status: 'claimed', tableNumber: '3' }]],
    );
  });

  it.each(ROUNDS)('a seller who taps twice is there once (%i)', async () => {
    const { organizer, showId } = await addShow();
    const { owner } = await addSeller();
    const responses = await Promise.all([
      claim(owner, showId, '1'),
      claim(owner, showId, '1'),
      invite(organizer, showId, owner.handle),
    ]);
    expect(responses.filter((response) => response.statusCode === 201)).toHaveLength(1);
    expect(responses.filter((response) => response.statusCode === 409)).toHaveLength(2);
  });
});

it('lists where a seller has been, so that they can say where they sold something', async () => {
  const owner = await api.addPerson();
  const sellerId = await api.addSeller(owner);
  const show = (from: number, to: number) =>
    api.addShow({
      startsAt: new Date(Date.now() + from * DAY),
      endsAt: new Date(Date.now() + to * DAY),
    });
  const [older, last, never, now] = [
    await show(-30, -29),
    await show(-3, -2),
    await show(-10, -9),
    await show(-1, 1),
  ];
  await api.addBooth(older, sellerId, { status: 'confirmed' });
  await api.addBooth(last, sellerId, { status: 'claimed' });
  await api.addBooth(never, sellerId, { status: 'invited' });
  await api.addBooth(now, sellerId);
  const showsOf = async (query: string) => {
    const response = await api.call(owner, 'GET', `/v1/seller/booths${query}`);
    return response.json<{ booths: { show: { id: string } }[] }>().booths.map((one) => one.show.id);
  };
  expect(await showsOf('?isOver=true')).toEqual([last, older]);
  expect(await showsOf('')).toEqual([now]);
});
