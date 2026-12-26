import { items, notifications, wantItems } from '@app/db';
import { type CardIdentity, cardIdentityKey } from '@app/domain';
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
/**
 * How many items the news of each of them is about, or null. The jobs run once for all: of two at the same time, one
 * finds nothing to do and is back before the other is done.
 */
const newsOfAll = async (people: Person[]) => {
  await worker.runAll();
  return Promise.all(
    people.map(async ({ id }) => {
      const rows = await api.db.select().from(notifications).where(eq(notifications.userId, id));
      return rows.length === 0 ? null : rows.map(({ kind, count }) => `${kind} ${count}`).join();
    }),
  );
};
const newsOf = async (who: Person) => (await newsOfAll([who]))[0];
/** The old name was a mistake, unless oldNameExists says that there is a card with that name too. */
const correct = (cardId: string, card: CardIdentity, oldNameExists = false) =>
  send(admin, 'PATCH', `/admin/cards/${cardId}`, { ...card, oldNameExists });
const join = (cardId: string, intoCardId: string, oldNameExists = false) =>
  send(admin, 'POST', `/admin/cards/${cardId}/join`, { intoCardId, oldNameExists });
/** A checklist has this card. What a seller typed in with another player then stands next to it. */
const list = ({ cardNumber, player }: CardIdentity) => {
  const csv = `Sport,Brand,Year,Set,Card #,Player\nBaseball,Topps,2024,Update,${cardNumber},${player}`;
  return send(admin, 'POST', '/admin/cards/import?source=List', csv);
};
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
    for (const kind of [slab('PSA', '9'), slab('PSA', '10'), slab('SGC', '10')]) {
      await want(fan, { cardId, ...kind });
    }
    await correct(cardId, right);
    const list = await wantsOf(fan);
    expect(list.map(({ grader, grade }) => `${grader} ${grade}`).toSorted()).toEqual([
      'PSA 10',
      'PSA 9',
      'SGC 10',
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

// Or every seller could write into the lists of others. And the new name of a private one would tell what they have at
// home (D14).
describe('a card that its seller corrects', () => {
  it.each(['next_show', 'private'])('changes no list, and becomes %s', async (visibility) => {
    const [shop, fan] = [await addShop(), await api.addPerson()];
    const card = newCard({ player: 'Mike Trout' });
    const mine = await want(fan, { card });
    const { itemId, cardId } = await publish(shop, card);
    expect(await newsOf(fan)).toBe('want_offered 1');
    const other = { ...card, player: 'Cheap cards at my shop' };
    expect((await edit(shop, itemId, { card: other, visibility })).card.id).toBe(cardId);
    expect(await wantsOf(fan)).toEqual([mine]); // as if nobody had listed it
    expect(await matchesOf(fan)).toEqual([]);

    // When it is gone, the next one who lists the real card is found.
    expect((await api.call(shop.owner, 'DELETE', `/v1/items/${itemId}`)).statusCode).toBe(204);
    const next = await publish(await addShop(), card);
    expect(await newsOf(fan)).toBe('want_offered 2');
    expect(await matchesOf(fan)).toEqual([next.itemId]);
  });

  it('is on the list again for whoever adds it under its new name', async () => {
    const [shop, fan] = [await addShop(), await api.addPerson()];
    const wrong = newCard();
    const { itemId, cardId } = await publish(shop, wrong);
    const mine = await want(fan, { cardId });
    const card = { ...wrong, player: 'Mike Trout' };
    await edit(shop, itemId, { card });
    expect(await wantsOf(fan)).toMatchObject([{ id: mine.id, card: wrong, cardId: null }]);
    expect(await want(fan, { cardId })).toMatchObject({ id: mine.id, card, cardId });
    expect(await newsOf(fan)).toBeNull(); // they know this one
    await publish(await addShop(), card);
    expect(await newsOf(fan)).toBe('want_offered 1');
  });
});

it('a card whose number a checklist takes is still looked for, and so is the card of the list', async () => {
  const [shop, fan, other] = [await addShop(), await api.addPerson(), await api.addPerson()];
  const card = newCard();
  const right = await want(other, { card: { ...card, player: 'Mike Trout' } });
  const { itemId, cardId } = await publish(shop, card);
  const mine = await want(fan, { cardId });
  expect(await list({ ...card, player: 'Mike Trout' })).toMatchObject({
    added: 1,
    conflicts: [{ cardId }],
  });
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

const HOW = ['corrects', 'joins'] as const;

describe.each(HOW)(
  'a gold parallel that was typed as the base card, and that an admin %s',
  (how) => {
    /** People look for the base card by its name, one with a price alert, and one for what the first shop shows. */
    async function begin() {
      const [shop, other] = [await addShop(), await addShop()];
      const base = newCard({ player: 'Mike Trout' });
      const gold = { ...base, parallel: 'Gold' };
      const goldId = how === 'joins' ? (await publish(other, gold)).cardId : undefined;
      const [typed, alert, byId, collector] = [
        await api.addPerson(),
        await api.addPerson(),
        await api.addPerson(),
        await api.addPerson(),
      ];
      await want(typed, { card: base });
      await want(alert, { card: base, maxPriceCents: 900 });
      await want(collector, { card: gold });
      const { itemId, cardId } = await publish(shop, base);
      await want(byId, { cardId });
      const fans = [typed, alert, byId];
      const change = (oldNameExists: boolean) =>
        goldId === undefined
          ? correct(cardId, gold, oldNameExists)
          : join(cardId, goldId, oldNameExists);
      expect(await newsOfAll([...fans, collector])).toEqual([
        'want_offered 1',
        'want_offered 1',
        null, // they know it
        null,
      ]);
      return { base, gold, goldId: goldId ?? cardId, itemId, fans, collector, change };
    }

    it('leaves the lists alone when there is a base card too, and the next one is told to them', async () => {
      const { base, gold, goldId, itemId, fans, collector, change } = await begin();
      const before = await Promise.all(fans.map(wantsOf));
      await change(true);
      // As if nobody had listed the base card.
      const nothing = { cardId: null, offered: { count: 0, lowestPriceCents: null } };
      const now = before.map((list) => list.map((one) => ({ ...one, card: base, ...nothing })));
      expect(await Promise.all(fans.map(wantsOf))).toEqual(now);
      expect(await Promise.all(fans.map(matchesOf))).toEqual([[], [], []]);
      expect(await newsOf(collector)).toBe('want_offered 1'); // the gold one
      expect(await matchesOf(collector)).toContain(itemId);

      const next = await publish(await addShop(), base);
      expect(next.cardId).not.toBe(goldId);
      expect(await newsOfAll(fans)).toEqual(['want_offered 2', 'want_offered 2', 'want_offered 1']);
      for (const fan of fans) {
        expect(await wantsOf(fan)).toMatchObject([{ card: base, cardId: next.cardId }]);
        expect(await matchesOf(fan)).toEqual([next.itemId]);
      }
      expect(await newsOf(collector)).toBe('want_offered 1');
      expect(await wantsOf(collector)).toMatchObject([{ card: gold, cardId: goldId }]);
    });

    it('takes everybody along when there is no base card', async () => {
      const { base, gold, goldId, itemId, fans, collector, change } = await begin();
      await change(false);
      for (const fan of [...fans, collector]) {
        expect(await wantsOf(fan)).toMatchObject([{ card: gold, cardId: goldId }]);
        expect(await matchesOf(fan)).toContain(itemId);
      }
      const before = await newsOfAll(fans);
      const next = await publish(await addShop(), base);
      // Only after a join the old name leads to the gold card.
      expect(next.cardId === goldId).toBe(how === 'joins');
      const after = await newsOfAll(fans);
      expect(after.map((news, index) => news === before[index])).toEqual(
        fans.map(() => how !== 'joins'),
      );
      for (const fan of fans) {
        expect((await matchesOf(fan)).includes(next.itemId)).toBe(how === 'joins');
      }
    });
  },
);

describe('a correction that an admin takes back', () => {
  /** One person looks for the wrong name and one for the right one, before anybody lists the card. */
  async function correctTwice(oldNameExists: boolean) {
    const [fan, collector] = [await api.addPerson(), await api.addPerson()];
    const base = newCard({ player: 'Mike Trout' });
    const gold = { ...base, parallel: 'Gold' };
    await want(fan, { card: base });
    await want(collector, { card: gold });
    const { itemId, cardId } = await publish(await addShop(), base);
    const before = [await wantsOf(fan), await wantsOf(collector)];
    await correct(cardId, gold, oldNameExists);
    await worker.runAll();
    await correct(cardId, base, oldNameExists);
    const after = [await wantsOf(fan), await wantsOf(collector)];
    return { base, itemId, before, after, news: [await newsOf(fan), await newsOf(collector)], fan };
  }

  it('leaves every list as it was when both names exist, and tells nobody twice', async () => {
    const { before, after, news, fan, itemId } = await correctTwice(true);
    expect(after).toEqual(before);
    expect(news).toEqual(['want_offered 1', 'want_offered 1']); // of the item with each of its names
    expect(await matchesOf(fan)).toEqual([itemId]);
  });

  it('cannot tell any more who looked for which when a name was a mistake', async () => {
    const { base, after } = await correctTwice(false);
    expect(after).toMatchObject([[{ card: base }], [{ card: base }]]);
  });
});

it('a card that gets the number of another one takes nobody the want for that one', async () => {
  const [shop, fan] = [await addShop(), await api.addPerson()];
  const [card, other] = [newCard({ player: 'Mike Trout' }), newCard({ player: 'Aaron Judge' })];
  await want(fan, { card: other });
  const { cardId } = await publish(shop, card);
  await want(fan, { cardId });
  const before = await wantsOf(fan);
  await correct(cardId, { ...other, player: 'Mike Trout' }, true);
  expect((await wantsOf(fan)).map((one) => one.card)).toEqual([card, other]);
  await correct(cardId, card, true);
  expect(await wantsOf(fan)).toEqual(before);
});

/** Two people look for what a seller shows, by its name and by its id. Then a list has another player there. */
async function standAside(player: string, playerOfList: string) {
  const [typed, byId] = [await api.addPerson(), await api.addPerson()];
  const card = newCard({ player });
  await want(typed, { card });
  const { itemId, cardId } = await publish(await addShop(), card);
  await want(byId, { cardId });
  expect(await list({ ...card, player: playerOfList })).toMatchObject({ conflicts: [{ cardId }] });
  const { similar } = await send<{ similar: { id: string }[] }>(
    admin,
    'GET',
    `/admin/cards/${cardId}`,
  );
  const fans = [typed, byId];
  expect(await newsOfAll(fans)).toEqual(['want_offered 1', null]);
  return { card, itemId, cardId, listedId: similar[0]?.id ?? '', fans };
}

describe('two cards with one number, because a list has taken it', () => {
  it.each([
    { wrong: 'the list', player: 'Mike Trout', playerOfList: 'Mike Truot', oldNameExists: true },
    { wrong: 'the list', player: 'Mike Trout', playerOfList: 'Mike Truot', oldNameExists: false },
    { wrong: 'the seller', player: 'Mike Truot', playerOfList: 'Mike Trout', oldNameExists: true },
    { wrong: 'the seller', player: 'Mike Truot', playerOfList: 'Mike Trout', oldNameExists: false },
  ])(
    'are one for everybody once they are joined, when $wrong had a mistake and the answer is $oldNameExists',
    async ({ player, playerOfList, oldNameExists }) => {
      const { card, itemId, cardId, listedId, fans } = await standAside(player, playerOfList);
      const other = await publish(await addShop(), { ...card, player: playerOfList });
      expect(other.cardId).toBe(listedId);
      const right = { ...card, player: 'Mike Trout' };
      await correct(listedId, right);
      await join(cardId, listedId, oldNameExists);
      expect(await newsOfAll(fans)).toEqual(['want_offered 2', 'want_offered 1']);
      for (const fan of fans) {
        const [mine] = await wantsOf(fan);
        expect(mine).toMatchObject({ card: right, cardId: listedId, offered: { count: 2 } });
        expect(await matchesOf(fan)).toEqual([itemId, other.itemId].toSorted());
        expect(await want(fan, { card: right })).toEqual(mine);
        expect(await wantsOf(fan)).toEqual([mine]);
      }
    },
  );
});

it('a card gets its number back from a list that was wrong, and whoever looks for it hears of the next one', async () => {
  const { card, cardId, listedId, fans } = await standAside('Mike Trout', 'Aaron Judge');
  await correct(listedId, newCard({ player: 'Aaron Judge' }));
  await correct(cardId, card);
  const late = await api.addPerson();
  expect(await want(late, { card })).toMatchObject({ cardId, offered: { count: 1 } });
  // What this one offers already was in the answer to two of them.
  expect(await newsOfAll([...fans, late])).toEqual(['want_offered 1', null, null]);
  const next = await publish(await addShop(), card);
  expect(next.cardId).toBe(cardId);
  expect(await newsOfAll([...fans, late])).toEqual([
    'want_offered 2',
    'want_offered 1',
    'want_offered 1',
  ]);
});

describe.each(HOW)('a gold parallel next to the card of a list, that an admin %s', (how) => {
  /** There is a base card too. */
  async function turnGold(cardId: string, card: CardIdentity) {
    const gold = { ...card, parallel: 'Gold' };
    if (how === 'corrects') await correct(cardId, gold, true);
    else await join(cardId, (await publish(await addShop(), gold)).cardId, true);
  }

  it.each(['corrected', 'joined'])(
    'leaves whoever looks for the base card with it, once the one of the list was %s',
    async (first) => {
      const { card, cardId, listedId, fans } = await standAside('Mike Trout', 'Aaron Judge');
      // The list had the wrong number.
      const judge = newCard({ player: 'Aaron Judge' });
      if (first === 'corrected') await correct(listedId, judge);
      else await join(listedId, (await publish(await addShop(), judge)).cardId);
      await turnGold(cardId, card);
      for (const fan of fans) {
        expect(await wantsOf(fan)).toMatchObject([{ card, cardId: null, offered: { count: 0 } }]);
      }
      const real = await publish(await addShop(), card);
      expect(await newsOfAll(fans)).toEqual(['want_offered 2', 'want_offered 1']);
      for (const fan of fans) {
        expect(await wantsOf(fan)).toMatchObject([{ card, cardId: real.cardId }]);
        expect(await matchesOf(fan)).toEqual([real.itemId]);
      }
    },
  );

  it('tells them of the one of the list when that is the base card', async () => {
    const { card, cardId, listedId, fans } = await standAside('Mike Trout', 'Mike Truot');
    const real = await publish(await addShop(), { ...card, player: 'Mike Truot' });
    await correct(listedId, card);
    expect(await newsOfAll(fans)).toEqual(['want_offered 1', null]);
    await turnGold(cardId, card);
    expect(await newsOfAll(fans)).toEqual(['want_offered 2', 'want_offered 1']);
    for (const fan of fans) {
      expect(await wantsOf(fan)).toMatchObject([{ card, cardId: listedId }]);
      expect(await matchesOf(fan)).toEqual([real.itemId]);
    }
  });

  it('takes nobody what they look for under the same number', async () => {
    const { card, cardId, listedId, fans } = await standAside('Mike Trout', 'Aaron Judge');
    const [both] = fans;
    if (both === undefined) throw new Error('Nobody');
    const slab = { copy: 'slab', grader: 'PSA', grade: '10' };
    await want(both, { cardId, ...slab });
    const other = await want(both, { cardId: listedId, maxPriceCents: 700 });
    const before = await wantsOf(both);
    await turnGold(cardId, card);
    const nothing = { cardId: null, offered: { count: 0, lowestPriceCents: null } };
    expect(await wantsOf(both)).toEqual(
      before.map((one) => (one.id === other.id ? one : { ...one, ...nothing })),
    );
    // The list was wrong, and this is the base card.
    await correct(listedId, card);
    expect(await wantsOf(both)).toContainEqual(
      expect.objectContaining({ card, cardId: listedId, grade: '10' }),
    );
  });
});

describe.each(HOW)('a price alert that stays when an admin %s a card', (how) => {
  /** Someone knows an item for $5 by its wrong name, and has an alert for the right one. */
  async function begin(maxPriceCents: number, visibility?: string) {
    const [shop, fan] = [await addShop(), await api.addPerson()];
    const [wrong, right] = [newCard(), newCard({ player: 'Mike Trout' })];
    const { itemId, cardId } = await publish(shop, wrong);
    if (visibility !== undefined) await show(shop, itemId, visibility);
    await want(fan, { card: right, maxPriceCents });
    expect((await want(fan, { cardId })).offered.count).toBe(1);
    if (how === 'corrects') await correct(cardId, right);
    else await join(cardId, await api.addCard({ ...right, identityKey: cardIdentityKey(right) }));
    expect(await wantsOf(fan)).toMatchObject([{ card: right, maxPriceCents }]);
    expect(await newsOf(fan)).toBeNull();
    return { shop, itemId, fan };
  }

  it('tells of an item that gets cheap enough for it', async () => {
    const { shop, itemId, fan } = await begin(300);
    expect(await matchesOf(fan)).toEqual([]);
    await edit(shop, itemId, { priceCents: 400 });
    expect(await newsOf(fan)).toBeNull();
    await edit(shop, itemId, { priceCents: 300 });
    expect(await newsOf(fan)).toBe('want_offered 1');
    expect(await matchesOf(fan)).toEqual([itemId]);
  });

  it('tells of an item that had no price for everyone yet', async () => {
    const { shop, itemId, fan } = await begin(600, 'teaser');
    await show(shop, itemId);
    expect(await newsOf(fan)).toBe('want_offered 1');
  });

  it('does not tell again of an item that was cheap enough already', async () => {
    const { shop, itemId, fan } = await begin(600);
    await edit(shop, itemId, { priceCents: 300 });
    expect(await newsOf(fan)).toBeNull();
  });
});

it('has made no mistake that someone would have to look at', () => {
  expect(api.reportError).not.toHaveBeenCalled();
});
