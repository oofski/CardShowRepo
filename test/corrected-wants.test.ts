import { items, notifications, wantItems } from '@app/db';
import type { CardIdentity } from '@app/domain';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { type Person, startTestApi, type TestApi } from '../apps/api/test/test-api.ts';
import { type QuickWorker, startQuickWorker } from './quick-worker.ts';

// What becomes of a want when its card gets another name or another key, through the real routes and jobs.

let api: TestApi;
let worker: QuickWorker;
let admin: Person;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
  worker = await startQuickWorker(api);
  admin = await api.addPerson({}, { isAdmin: true });
});
afterAll(async () => {
  await worker.stop();
  await api.close();
});

type Body = Record<string, unknown>;
interface Want {
  id: string;
  card: CardIdentity;
  cardId: string | null;
  grader: string | null;
  grade: string | null;
  maxPriceCents: number | null;
  offered: { count: number };
}
async function send<T>(
  who: Person,
  method: 'GET' | 'POST' | 'PATCH',
  path: string,
  body?: Body | string,
) {
  const response = await api.call(who, method, `/v1${path}`, body);
  if (response.statusCode >= 300) throw new Error(`${method} ${path}: ${response.body}`);
  return response.json<T>();
}

let number = 0;
/** A card of its own for each test. */
const newCard = (values: Partial<CardIdentity> = {}): CardIdentity => {
  number += 1;
  const names = { sport: 'baseball', brand: 'Topps', year: '2024', setName: 'Update' } as const;
  const kind = { insertName: '', variation: '', parallel: '' };
  return { ...names, ...kind, cardNumber: `W${number}`, player: 'Mike Truot', ...values };
};
const addShop = async () => {
  const owner = await api.addPerson();
  return { owner, sellerId: await api.addSeller(owner) };
};
type Shop = Awaited<ReturnType<typeof addShop>>;
/** A seller types a card in. */
async function add({ owner }: Shop, card: CardIdentity) {
  const item = await send<{ id: string; card: { id: string } }>(owner, 'POST', '/items', {
    card,
    priceCents: 500,
    ships: false,
  });
  return { itemId: item.id, cardId: item.card.id };
}
const show = ({ owner }: Shop, itemId: string, visibility = 'next_show') =>
  send(owner, 'POST', '/items/bulk', { itemIds: [itemId], visibility });
/** Everyone can find it, and nobody has news of it yet. */
async function publish(shop: Shop, card: CardIdentity) {
  const added = await add(shop, card);
  await show(shop, added.itemId);
  await worker.runAll();
  return added;
}
const want = (who: Person, body: Body) => send<Want>(who, 'POST', '/wants', body);
const wantsOf = async (who: Person) => (await send<{ wants: Want[] }>(who, 'GET', '/wants')).wants;
const matchesOf = async (who: Person) => {
  const { matches } = await send<{ matches: { listing: { id: string } }[] }>(
    who,
    'GET',
    '/wants/matches',
  );
  return matches.map(({ listing }) => listing.id).toSorted();
};
/** How many items their news is about, or null. */
const newsOf = async (who: Person) => {
  await worker.runAll();
  const rows = await api.db.select().from(notifications).where(eq(notifications.userId, who.id));
  return rows.length === 0 ? null : rows.map(({ kind, count }) => `${kind} ${count}`).join();
};
const correct = (cardId: string, card: CardIdentity) =>
  send(admin, 'PATCH', `/admin/cards/${cardId}`, { ...card });
const join = (cardId: string, intoCardId: string) =>
  send(admin, 'POST', `/admin/cards/${cardId}/join`, { intoCardId });
/** The seller corrects what they typed in. */
const edit = async ({ owner }: Shop, itemId: string, change: Body) => {
  const [item] = await api.db.select().from(items).where(eq(items.id, itemId));
  return send<{ card: { id: string } }>(owner, 'PATCH', `/items/${itemId}`, {
    version: item?.version,
    ...change,
  });
};

describe('a card that an admin corrects', () => {
  it.each<Partial<CardIdentity>>([
    { player: 'Mike Trout' },
    { setName: 'Chrome' },
    { player: 'Mike Trout', setName: 'Heritage', sport: 'football' },
  ])('is still on the list, under its right name: %j', async (right) => {
    const [shop, fan] = [await addShop(), await api.addPerson()];
    const wrong = newCard();
    const card = { ...wrong, ...right };
    const { itemId, cardId } = await publish(shop, wrong);
    const mine = await want(fan, { cardId });
    expect(mine).toMatchObject({ card: wrong, cardId, offered: { count: 1 } });
    await correct(cardId, card);
    expect(await wantsOf(fan)).toMatchObject([
      { id: mine.id, card, cardId, offered: { count: 1 } },
    ]);
    expect(await matchesOf(fan)).toEqual([itemId]);
    expect(await newsOf(fan)).toBeNull(); // they know this one

    const second = await publish(await addShop(), card);
    expect(second.cardId).toBe(cardId);
    expect(await newsOf(fan)).toBe('want_offered 1');
    expect(await matchesOf(fan)).toEqual([itemId, second.itemId].toSorted());
  });

  it('is on the list once for whoever looked for the right one too, and nothing is told again', async () => {
    const [shop, fan] = [await addShop(), await api.addPerson()];
    const [wrong, right] = [newCard(), newCard()];
    await want(fan, { card: right, maxPriceCents: 700 });
    await want(fan, { card: wrong });
    const { cardId } = await publish(shop, wrong);
    expect(await newsOf(fan)).toBe('want_offered 1');
    await correct(cardId, right);
    const [mine, ...others] = await wantsOf(fan);
    expect([mine, others]).toMatchObject([{ card: right, cardId, maxPriceCents: 700 }, []]);
    expect(await newsOf(fan)).toBe('want_offered 1'); // the same as before
  });

  it('stays on the list, and not a want for a player who is not on it', async () => {
    const [shop, fan] = [await addShop(), await api.addPerson()];
    const [wrong, right] = [newCard(), newCard({ player: 'Mike Trout' })];
    await want(fan, { card: { ...right, player: 'Aaron Judge' } });
    const { cardId } = await publish(shop, wrong);
    await want(fan, { cardId });
    await correct(cardId, right);
    expect(await wantsOf(fan)).toMatchObject([{ card: right, cardId, offered: { count: 1 } }]);
  });

  it('is on the list once for each grade that someone looks for', async () => {
    const [shop, fan] = [await addShop(), await api.addPerson()];
    const [wrong, right] = [newCard(), newCard()];
    const slab = (grader: string, grade: string) => ({ copy: 'slab', grader, grade });
    await want(fan, { card: right, ...slab('PSA', '10') });
    const { cardId } = await publish(shop, wrong);
    for (const kind of [slab('PSA', '9'), slab('PSA', '10'), slab('BGS', '9')]) {
      await want(fan, { cardId, ...kind });
    }
    await correct(cardId, right);
    const list = await wantsOf(fan);
    expect(list.map(({ grader, grade }) => `${grader} ${grade}`).toSorted()).toEqual([
      'BGS 9',
      'PSA 10',
      'PSA 9',
    ]);
    for (const one of list) expect(one).toMatchObject({ card: right, cardId });
  });

  it('changes no want when it was right as it is', async () => {
    const [shop, fan] = [await addShop(), await api.addPerson()];
    const card = newCard();
    const { cardId } = await publish(shop, card);
    const { id } = await want(fan, { cardId });
    const read = () => api.db.select().from(wantItems).where(eq(wantItems.id, id));
    const before = await read();
    await correct(cardId, card);
    expect(await read()).toEqual(before);
  });

  it('takes no want along that was for another player under its number', async () => {
    const [shop, fan] = [await addShop(), await api.addPerson()];
    const card = newCard();
    const other = await want(fan, { card: { ...card, player: 'Aaron Judge' } });
    const { cardId } = await publish(shop, card);
    await correct(cardId, { ...card, player: 'Mike Trout' });
    expect(await wantsOf(fan)).toEqual([other]);
  });
});

describe('a card that its seller corrects', () => {
  it('is still on the list, under its right name', async () => {
    const [shop, fan] = [await addShop(), await api.addPerson()];
    const wrong = newCard();
    const card = { ...wrong, player: 'Mike Trout' };
    const { itemId, cardId } = await publish(shop, wrong);
    const mine = await want(fan, { cardId });
    expect((await edit(shop, itemId, { card })).card.id).toBe(cardId);
    expect(await wantsOf(fan)).toMatchObject([
      { id: mine.id, card, cardId, offered: { count: 1 } },
    ]);
    expect(await newsOf(fan)).toBeNull();
    await publish(await addShop(), card);
    expect(await newsOf(fan)).toBe('want_offered 1');
  });

  // The new name would tell others what the seller has at home (D14).
  it.each([
    ['private', 'private'],
    ['next_show', 'private'],
    ['private', 'next_show'],
  ])('is lost when it is %s and becomes %s', async (before, visibility) => {
    const [shop, fan] = [await addShop(), await api.addPerson()];
    const wrong = newCard();
    const { itemId, cardId } = await publish(shop, wrong);
    const mine = await want(fan, { cardId });
    if (before === 'private') await show(shop, itemId, before);
    const card = { ...wrong, player: 'Mike Trout' };
    expect((await edit(shop, itemId, { card, visibility })).card.id).toBe(cardId);
    const offered = { count: 0, lowestPriceCents: null };
    expect(await wantsOf(fan)).toEqual([{ ...mine, cardId: null, offered }]);
    expect(await newsOf(fan)).toBeNull();
  });

  it('goes along when another copy of it is still shown', async () => {
    const [shop, fan] = [await addShop(), await api.addPerson()];
    const wrong = newCard();
    const [one, two] = [await publish(shop, wrong), await publish(shop, wrong)];
    await want(fan, { cardId: one.cardId });
    const card = { ...wrong, player: 'Mike Trout' };
    await edit(shop, one.itemId, { card, visibility: 'private' });
    expect(await wantsOf(fan)).toMatchObject([{ card, cardId: one.cardId, offered: { count: 1 } }]);
    expect(await matchesOf(fan)).toEqual([two.itemId]);
  });
});

it('a card whose number a checklist takes is still looked for, and so is the card of the list', async () => {
  const [shop, fan, other] = [await addShop(), await api.addPerson(), await api.addPerson()];
  const card = newCard();
  const right = await want(other, { card: { ...card, player: 'Mike Trout' } });
  const { itemId, cardId } = await publish(shop, card);
  const mine = await want(fan, { cardId });
  const csv = `Sport,Brand,Year,Set,Card #,Player\nBaseball,Topps,2024,Update,${card.cardNumber},Mike Trout`;
  const imported = await send(admin, 'POST', '/admin/cards/import?source=List', csv);
  expect(imported).toMatchObject({ added: 1, conflicts: [{ cardId }] });
  expect(await wantsOf(fan)).toEqual([mine]);
  expect(await matchesOf(fan)).toEqual([itemId]);

  const second = await addShop();
  const copy = await send<{ id: string }>(second.owner, 'POST', '/items', { cardId, ships: false });
  await show(second, copy.id);
  expect(await newsOf(fan)).toBe('want_offered 1');
  const [theirs] = await wantsOf(other);
  expect(theirs).toMatchObject({ id: right.id, cardId: expect.any(String) as string });
  expect([theirs?.cardId === cardId, await newsOf(other)]).toEqual([false, null]);
});

describe('two cards that an admin joins', () => {
  it('are told to whoever looked for only one of them, and to nobody twice', async () => {
    const [shop, others] = [await addShop(), [await addShop(), await addShop()]];
    const [fan, reader] = [await api.addPerson(), await api.addPerson()];
    const [old, right] = [newCard(), newCard({ player: 'Mike Trout' })];
    const { cardId } = await publish(shop, old);
    const listed = [];
    for (const other of others) listed.push(await publish(other, right));
    const hidden = await add(shop, right);
    const intoCardId = listed[0]?.cardId ?? '';
    await want(fan, { cardId });
    await want(reader, { cardId: intoCardId });
    await join(cardId, intoCardId);
    expect(await newsOf(fan)).toBe('want_offered 2');
    expect(await newsOf(reader)).toBe('want_offered 1');
    expect((await matchesOf(fan)).includes(hidden.itemId)).toBe(false);
    expect((await wantsOf(fan))[0]).toMatchObject({ card: right, offered: { count: 3 } });
  });

  it('are told once to someone who looked for both', async () => {
    const [shop, other, fan] = [await addShop(), await addShop(), await api.addPerson()];
    const [old, right] = [await add(shop, newCard()), await publish(other, newCard())];
    const { card } = await want(fan, { cardId: right.cardId });
    await show(shop, old.itemId);
    await worker.runAll();
    const both = await want(fan, { cardId: old.cardId }); // what is there is in the answer
    expect(both.offered.count).toBe(1);
    await join(old.cardId, right.cardId);
    expect(await newsOf(fan)).toBeNull();
    expect(await wantsOf(fan)).toMatchObject([{ card, offered: { count: 2 } }]);
  });
});

it('has made no mistake that someone would have to look at', () => {
  expect(api.reportError).not.toHaveBeenCalled();
});
