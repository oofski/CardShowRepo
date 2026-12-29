import { randomUUID } from 'node:crypto';

import { auditLog, cards, items, sellerAccounts, users } from '@app/db';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { type Person, startTestApi, type TestApi } from './test-api.ts';

let api: TestApi;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
});
afterAll(() => api.close());

type Response = Awaited<ReturnType<TestApi['call']>>;
interface ItemBody {
  id: string;
  version: number;
  visibility: string;
  card: {
    id: string;
    player: string;
    isAutograph: boolean | null;
    isRookie: boolean | null;
  } | null;
  costCents?: number | null;
  flags: string[];
}
const itemOf = (response: Response) => response.json<ItemBody>();
const errorOf = (response: Response) => {
  const { error } = response.json<{
    error: { code: string; details?: { path: string; issue: string }[] };
  }>();
  return [response.statusCode, error.code, ...(error.details ?? []).map((one) => one.issue)];
};

const TROUT = {
  sport: 'baseball',
  brand: 'Topps',
  year: '2011',
  setName: 'Update',
  cardNumber: 'US175',
  player: 'Mike Trout',
};

async function addSeller(
  plan: 'free' | 'team' = 'free',
): Promise<{ owner: Person; sellerId: string }> {
  const owner = await api.addPerson();
  return { owner, sellerId: await api.addSeller(owner, { plan }) };
}
const add = (who: Person, body: Record<string, unknown>) =>
  api.call(who, 'POST', '/v1/items', { card: TROUT, ...body });
const change = (who: Person, id: string, body: Record<string, unknown>) =>
  api.call(who, 'PATCH', `/v1/items/${id}`, body);
const setAll = (who: Person, itemIds: string[], visibility: string) =>
  api.call(who, 'POST', '/v1/items/bulk', { itemIds, visibility });
const countPublished = async (sellerId: string) => {
  const rows = await api.db.select().from(items).where(eq(items.sellerId, sellerId));
  return rows.filter((row) => row.visibility !== 'private').length;
};

describe('adding an item', () => {
  it('is private at first, and reads what the seller types', async () => {
    const { owner } = await addSeller();
    const response = await add(owner, {
      slab: { grader: 'PSA', certNumber: '0084512277', grade: 'GEM MT 10' },
      serial: '012/099',
      priceCents: 125_000,
      costCents: 80_000,
    });
    expect(response.statusCode).toBe(201);
    expect(response.json()).toMatchObject({
      card: { player: 'Mike Trout', cardNumber: 'US175', insertName: '', source: 'seller' },
      slab: { grader: 'PSA', certNumber: '84512277', grade: '10' },
      serial: '12/99',
      priceCents: 125_000,
      costCents: 80_000,
      currency: 'USD',
      visibility: 'private',
      saleState: 'available',
      version: 1,
    });
  });

  it('finds the card that this seller has typed in before, whatever the spelling', async () => {
    const { owner } = await addSeller();
    const spellings = ['ANTHONY VOLPE', 'Anthony Volpe', 'Volpe, Anthony', 'Anthony Volpé'];
    const responses = await Promise.all(
      spellings.map((player) =>
        add(owner, { card: { ...TROUT, year: '2023', setName: 'Topps Update', player } }),
      ),
    );
    expect(new Set(responses.map((response) => itemOf(response).card?.id)).size).toBe(1);
  });

  it('asks when the catalog has the number with another player', async () => {
    const { owner } = await addSeller();
    const typed = { ...TROUT, year: '1961', cardNumber: '463' };
    const cardId = await api.addCard({
      identityKey: 'baseball|1961|topps|update||463||',
      player: 'Jack Fisher',
    });
    const other = { ...typed, player: 'Braves Team' };
    const refused = await add(owner, { card: other });
    expect(errorOf(refused)).toEqual([409, 'catalog_conflict', 'other_player', cardId]);
    expect(refused.body).toContain('Jack Fisher'); // so that the person can decide
    expect((await add(owner, { card: { ...other, variation: '463B' } })).statusCode).toBe(201);
    expect(itemOf(await add(owner, { card: undefined, cardId })).card?.player).toBe('Jack Fisher');
  });

  it('knows a sealed box by its barcode', async () => {
    const { owner } = await addSeller();
    const box = {
      upc: '887521124350',
      sport: 'baseball',
      brand: 'Topps',
      year: '2024',
      name: 'Series 1',
      boxType: 'hobby_box',
    };
    const addBox = (sealedProduct: object) => add(owner, { card: undefined, sealedProduct });
    const first = await addBox(box);
    expect(first.json()).toMatchObject({ card: null, sealedProduct: { upc: '00887521124350' } });
    expect((await addBox({ ...box, name: 'SERIES 1', upc: '0887521124350' })).statusCode).toBe(201);
    const { id } = first.json<{ sealedProduct: { id: string } }>().sealedProduct;
    for (const wrong of [{ name: 'Chrome' }, { year: '2023' }, { boxType: 'blaster' }]) {
      const other = await addBox({ ...box, ...wrong });
      expect(errorOf(other)).toEqual([409, 'catalog_conflict', 'other_product', id]);
    }
    // Old boxes have no barcode, so two of them are never taken for the same one.
    const { upc: _upc, ...old } = box;
    const [a, b] = [await addBox(old), await addBox(old)];
    expect(a.json<{ sealedProduct: { id: string } }>().sealedProduct.id).not.toBe(
      b.json<{ sealedProduct: { id: string } }>().sealedProduct.id,
    );
  });

  it('saves a scanned slab before its card is known', async () => {
    const { owner } = await addSeller();
    const slab = { grader: 'PSA', certNumber: '91234567' };
    const added = await add(owner, { card: undefined, slab });
    expect(added.json()).toMatchObject({ card: null, slab: { ...slab, grade: null } });
    const { id } = itemOf(added);
    const publish = { version: 1, visibility: 'teaser' };
    expect(errorOf(await change(owner, id, publish))).toEqual([409, 'not_identified']);
    // The card alone is not enough: the grade makes the price.
    expect(errorOf(await change(owner, id, { ...publish, card: TROUT }))[1]).toBe('not_identified');
    const complete = { ...publish, card: TROUT, slab: { ...slab, grade: '9' } };
    expect(itemOf(await change(owner, id, complete)).visibility).toBe('teaser');
    // Not every seller has the number at hand.
    const noNumber = { grader: 'PSA', grade: '9' };
    const second = itemOf(await add(owner, { slab: noNumber })).id;
    const shown = await change(owner, second, publish);
    expect(shown.json()).toMatchObject({
      slab: { ...noNumber, certNumber: null },
      visibility: 'teaser',
    });
  });

  it.each<[string, Record<string, unknown>, string[]]>([
    ['nothing', { card: undefined }, ['required']],
    ['two products', { cardId: randomUUID() }, ['more_than_one_product']],
    ['a card that does not exist', { card: undefined, cardId: randomUUID() }, ['not_found']],
    ['a wrong year', { card: { ...TROUT, year: '23-24' } }, ['not_a_year']],
    ['a wrong serial number', { serial: '100/99' }, ['not_a_serial']],
    [
      'a wrong slab',
      { slab: { grader: 'PSA', certNumber: '1.23E+07', grade: '9.5' } },
      ['not_a_cert', 'not_a_grade'],
    ],
    ['a visibility', { visibility: 'live' }, ['unrecognized_keys']],
    ['a price with cents after a point', { priceCents: 12.5 }, ['invalid_type']],
    ['a price below zero', { priceCents: -1 }, ['too_small']],
  ])('refuses %s', async (_, body, issues) => {
    const { owner } = await addSeller();
    expect(errorOf(await add(owner, body))).toEqual([400, 'invalid_request', ...issues]);
  });

  it('can be sent again by a phone that was offline', async () => {
    const [{ owner, sellerId }, stranger] = [await addSeller(), await addSeller()];
    const clientId = randomUUID();
    const box = { sport: 'golf', brand: 'Upper Deck', year: '2001', name: 'Old', boxType: 'pack' };
    const send = (who: Person) => add(who, { clientId, card: undefined, sealedProduct: box });
    const responses = await Promise.all([send(owner), send(owner), send(owner)]);
    expect(responses.map((one) => one.statusCode).toSorted((a, b) => a - b)).toEqual([
      200, 200, 201,
    ]);
    expect((await send(owner)).statusCode).toBe(200);
    expect(await api.db.$count(items, eq(items.sellerId, sellerId))).toBe(1);
    // For someone else the same id is another item, and tells nothing about the first.
    const other = await send(stranger.owner);
    expect(other.statusCode).toBe(201);
    expect(itemOf(other).id).not.toBe(itemOf(responses[0] ?? other).id);
    expect(itemOf(other).id).not.toBe(clientId);
  });
});

describe('a private item', () => {
  it('is invisible to everyone else, in every answer', async () => {
    const [{ owner }, stranger] = [await addSeller(), await addSeller()];
    const card = { ...TROUT, year: '1952', cardNumber: '311', player: 'Mickey Mantle' };
    const slab = { grader: 'PSA', certNumber: '11223344', grade: '9' };
    const item = itemOf(await add(owner, { card, slab }));
    const url = `/v1/items/${item.id}`;
    expect((await api.call(stranger.owner, 'GET', url)).statusCode).toBe(404);
    expect((await api.call(stranger.owner, 'GET', '/v1/items')).json()).toEqual({
      items: [],
      next: null,
    });
    expect(errorOf(await change(stranger.owner, item.id, { version: 1 }))).toEqual([
      404,
      'not_found',
    ]);
    const bulk = await setAll(stranger.owner, [item.id], 'live');
    expect(bulk.json()).toEqual({ done: [], refused: [{ itemId: item.id, reason: 'not_found' }] });

    // Neither can the stranger find out by typing in the same card, or a wrong player for it.
    const guess = { ...card, player: 'Somebody Else' };
    for (const typed of [card, guess]) {
      const other = await addSeller();
      expect((await add(other.owner, { card: typed })).statusCode).toBe(201);
    }
    const byId = await add(stranger.owner, { card: undefined, cardId: item.card?.id });
    expect(errorOf(byId)).toEqual([400, 'invalid_request', 'not_found']);
    // The card itself would give away that somebody has one.
    const cards = () => api.call(undefined, 'GET', '/v1/cards?player=mantle');
    expect((await cards()).json()).toEqual({ cards: [] });
    expect((await api.call(undefined, 'GET', `/v1/cards/${item.card?.id}`)).statusCode).toBe(404);
    // And so would the flag for a certificate that is used twice.
    const copy = itemOf(await add(stranger.owner, { card, slab }));
    expect(copy.flags).toEqual([]);

    await change(owner, item.id, { version: 1, visibility: 'next_show' });
    expect((await cards()).json()).toMatchObject({ cards: [{ id: item.card?.id }] });
    const flagged = await api.call(stranger.owner, 'GET', `/v1/items/${copy.id}`);
    expect(itemOf(flagged).flags).toEqual(['duplicate_cert']);
  });

  it('shows its cost to the owner and not to staff (SELL-1)', async () => {
    const { owner, sellerId } = await addSeller('team');
    const staff = await api.addPerson();
    await api.addStaff(sellerId, staff);
    const item = itemOf(await add(owner, { costCents: 987_654_321 }));
    expect(item.costCents).toBe(987_654_321);
    const answers = await Promise.all([
      api.call(staff, 'GET', `/v1/items/${item.id}`),
      api.call(staff, 'GET', '/v1/items'),
      change(staff, item.id, { version: 1, priceCents: 9_900 }),
    ]);
    for (const answer of answers) {
      expect(answer.statusCode).toBe(200);
      expect(answer.body).not.toMatch(/cost|987654321/i); // long enough not to be in a random id
    }
    const cost = await change(staff, item.id, { version: 2, costCents: 1 });
    expect(errorOf(cost)).toEqual([403, 'owner_only']);
    expect(errorOf(await add(staff, { costCents: 1 }))).toEqual([403, 'owner_only']);
    // What staff changed has not touched it.
    const after = await api.call(owner, 'GET', `/v1/items/${item.id}`);
    expect(after.json()).toMatchObject({ costCents: 987_654_321, priceCents: 9_900 });
  });
});

describe('a card that a seller typed in', () => {
  const card = (cardNumber: string, player: string) => ({
    ...TROUT,
    year: '1999',
    cardNumber,
    player,
  });
  const teaser = { version: 1, visibility: 'teaser' };

  it('becomes one card for everyone when several sellers publish it at the same moment', async () => {
    const sellers = await Promise.all([addSeller(), addSeller(), addSeller(), addSeller()]);
    const added = await Promise.all(
      sellers.map(async ({ owner }) => ({
        owner,
        item: itemOf(await add(owner, { card: card('1', 'Derek Jeter') })),
      })),
    );
    expect(new Set(added.map(({ item }) => item.card?.id)).size).toBe(4);
    const published = await Promise.all(
      added.map(({ owner, item }, index) =>
        index % 2 === 0 ? change(owner, item.id, teaser) : setAll(owner, [item.id], 'teaser'),
      ),
    );
    expect(published.map((one) => one.statusCode)).toEqual([200, 200, 200, 200]);
    const ids = await Promise.all(
      sellers.map(async ({ owner }) => {
        const list = await api.call(owner, 'GET', '/v1/items');
        return list.json<{ items: ItemBody[] }>().items[0]?.card?.id;
      }),
    );
    expect(new Set(ids).size).toBe(1);
  });

  it('is a question at publishing when someone else has published another player', async () => {
    const [first, second] = [await addSeller(), await addSeller()];
    const typed = [card('2', 'Right Name'), card('2', 'Wrong Name')];
    const [a, b] = [
      itemOf(await add(first.owner, { card: typed[0] })),
      itemOf(await add(second.owner, { card: typed[1] })),
    ];
    await change(first.owner, a.id, teaser);
    const refused = await change(second.owner, b.id, teaser);
    expect(errorOf(refused)).toEqual([409, 'catalog_conflict', 'other_player', a.card?.id]);
    const bulk = await setAll(second.owner, [b.id], 'teaser');
    expect(bulk.json()).toEqual({
      done: [],
      refused: [{ itemId: b.id, reason: 'catalog_conflict' }],
    });
    const answer = await change(second.owner, b.id, { ...teaser, cardId: a.card?.id });
    expect(itemOf(answer).card?.player).toBe('Right Name');
  });

  it('stays private when the plan has no room for the item', async () => {
    const { owner, sellerId } = await addSeller();
    const published = { visibility: 'live' } as const;
    await Promise.all(Array.from({ length: 50 }, () => api.addItem(sellerId, published)));
    const item = itemOf(await add(owner, { card: card('3', 'Secret Card') }));
    await setAll(owner, [item.id], 'teaser');
    const [row] = await api.db
      .select()
      .from(cards)
      .where(eq(cards.id, item.card?.id ?? ''));
    expect(row?.sellerId).toBe(sellerId);
  });

  it('can be corrected by the seller, until someone else uses it', async () => {
    const { owner, sellerId } = await addSeller();
    const item = itemOf(await add(owner, { card: card('4', 'Mike Truot') }));
    const right = card('4', 'Mike Trout');
    const corrected = itemOf(await change(owner, item.id, { version: 1, card: right }));
    expect(corrected.card).toMatchObject({ id: item.card?.id, player: 'Mike Trout' });
    await change(owner, item.id, { version: 2, visibility: 'teaser' });
    const again = { version: 3, card: card('4', 'Michael Trout') };
    expect(itemOf(await change(owner, item.id, again)).card?.player).toBe('Michael Trout');

    await api.addItem((await addSeller()).sellerId, { cardId: item.card?.id ?? null });
    const late = await change(owner, item.id, { version: 4, card: right });
    expect(errorOf(late)).toEqual([409, 'catalog_conflict', 'other_player', item.card?.id]);
    expect(await api.db.$count(items, eq(items.sellerId, sellerId))).toBe(1);
  });

  it('does not keep its number once no item has it any more', async () => {
    const [{ owner }, other] = [await addSeller(), await addSeller()];
    const remove = async (id: string) =>
      expect((await api.call(owner, 'DELETE', `/v1/items/${id}`)).statusCode).toBe(204);
    const wrong = itemOf(await add(owner, { card: card('5', 'By Mistake') }));
    await remove(wrong.id);
    const right = await add(owner, { card: card('5', 'Right One') });
    expect(itemOf(right).card?.player).toBe('Right One');
    // The same after it was published: others are not held up by it, not when they publish either.
    const waiting = itemOf(await add(other.owner, { card: card('5', 'Of Somebody Else') }));
    await change(owner, itemOf(right).id, teaser);
    await remove(itemOf(right).id);
    expect((await change(other.owner, waiting.id, teaser)).statusCode).toBe(200);
  });

  it('that nobody uses any more never makes two sellers block each other', async () => {
    for (let round = 0; round < 12; round += 1) {
      const [author, a, b] = [await addSeller(), await addSeller(), await addSeller()];
      const [unused, other] = [card(`U${round}`, 'Same'), card(`V${round}`, 'Same')];
      const [old, moving, waiting] = [
        itemOf(await add(author.owner, { card: unused })),
        itemOf(await add(a.owner, { card: other })),
        itemOf(await add(b.owner, { card: unused })),
      ];
      await change(author.owner, old.id, teaser);
      await api.call(author.owner, 'DELETE', `/v1/items/${old.id}`);
      await change(a.owner, moving.id, teaser);
      const answers = await Promise.all([
        change(a.owner, moving.id, { version: 2, card: unused }),
        setAll(b.owner, [waiting.id], 'teaser'),
      ]);
      expect(answers.map((answer) => answer.statusCode)).toEqual([200, 200]);
    }
  });

  it('can be refused as a correction while someone else publishes it', async () => {
    for (let round = 0; round < 12; round += 1) {
      const [author, a, b] = [await addSeller(), await addSeller(), await addSeller()];
      const typed = (player: string) => ({ card: card(`W${round}`, player) });
      const shared = itemOf(await add(author.owner, typed('Same')));
      const mine = itemOf(await add(a.owner, typed('Smae')));
      const waiting = itemOf(await add(b.owner, typed('Same')));
      await change(author.owner, shared.id, teaser);
      // The answer to the question about the player. What A typed in stays behind without an item.
      await change(a.owner, mine.id, { version: 1, cardId: shared.card?.id });
      const answers = await Promise.all([
        change(a.owner, mine.id, { version: 2, ...typed('Smae') }),
        setAll(b.owner, [waiting.id], 'teaser'),
      ]);
      expect(answers.map((answer) => answer.statusCode)).toEqual([409, 200]);
    }
  });

  it('is never turned into another player by a correction at the same moment', async () => {
    for (let round = 0; round < 8; round += 1) {
      const number = `R${round}`;
      const [a, b] = [await addSeller(), await addSeller()];
      const [first, second] = [
        itemOf(await add(a.owner, { card: card(number, 'Aaron Judge') })),
        itemOf(await add(b.owner, { card: card(number, 'Aaron Judge') })),
      ];
      await change(a.owner, first.id, teaser);
      const [, published] = await Promise.all([
        change(a.owner, first.id, { version: 2, card: card(number, 'Juan Soto') }),
        change(b.owner, second.id, teaser),
      ]);
      const now = await api.call(b.owner, 'GET', `/v1/items/${second.id}`);
      expect([200, 409]).toContain(published.statusCode);
      expect(itemOf(now).card?.player).toBe('Aaron Judge');
    }
  });

  it('can be published and corrected by many at once without a failure', async () => {
    const sellers = await Promise.all(Array.from({ length: 6 }, () => addSeller()));
    const numbers = ['M1', 'M2', 'M3', 'M4'];
    const all = await Promise.all(
      sellers.map(async ({ owner }) => ({
        owner,
        own: await Promise.all(
          numbers.map(async (number) => itemOf(await add(owner, { card: card(number, 'Same') }))),
        ),
      })),
    );
    const answers = await Promise.all(
      all.flatMap(({ owner, own }, index) => {
        const ids = own.map((item) => item.id);
        const [one] = own;
        return [
          setAll(owner, index % 2 === 0 ? ids : ids.toReversed(), 'teaser'),
          change(owner, one?.id ?? '', { version: 1, card: card(`N${index}`, 'Same') }),
          add(owner, { card: undefined, cardId: one?.card?.id }),
        ];
      }),
    );
    expect(answers.filter((answer) => answer.statusCode >= 500)).toEqual([]);
  });

  it('takes the other items of the seller along when it is merged, with a new version', async () => {
    const [first, { owner }] = [await addSeller(), await addSeller()];
    const [strange, one, two] = [
      itemOf(await add(first.owner, { card: card('6', 'Both') })),
      itemOf(await add(owner, { card: card('6', 'Both') })),
      itemOf(await add(owner, { card: card('6', 'Both') })),
    ];
    await change(first.owner, strange.id, teaser);
    await change(owner, one.id, teaser);
    const stale = await change(owner, two.id, { version: 1, cardId: two.card?.id });
    expect(errorOf(stale)).toEqual([409, 'version_conflict']);
    const now = itemOf(await api.call(owner, 'GET', `/v1/items/${two.id}`));
    expect(now).toMatchObject({ version: 2, card: { id: strange.card?.id } });
  });

  it('stays as it is in an item that someone has bought', async () => {
    const { owner } = await addSeller();
    const [reserved, free] = [
      itemOf(await add(owner, { card: card('7', 'Sold As') })),
      itemOf(await add(owner, { card: card('7', 'Sold As') })),
    ];
    await api.holdItem(reserved.id);
    const late = await change(owner, free.id, { version: 1, card: card('7', 'Another') });
    expect(errorOf(late)).toEqual([409, 'catalog_conflict', 'other_player', reserved.card?.id]);
  });

  it('is a question for a box too, also when only the name differs', async () => {
    const box = { sport: 'golf', brand: 'Topps', year: '2024', name: 'Series 1', boxType: 'pack' };
    const upc = '887521124374';
    const [stranger, { owner }] = [await addSeller(), await addSeller()];
    const addBox = async (who: Person, change_: object) =>
      itemOf(await add(who, { card: undefined, sealedProduct: { ...box, upc, ...change_ } }));
    const strange = await addBox(stranger.owner, { name: 'Empty, call 555-0100' });
    const own = await addBox(owner, {});
    await change(stranger.owner, strange.id, teaser);
    expect(errorOf(await change(owner, own.id, teaser)).slice(0, 3)).toEqual([
      409,
      'catalog_conflict',
      'other_product',
    ]);
    expect((await setAll(owner, [own.id], 'teaser')).json()).toMatchObject({
      refused: [{ reason: 'catalog_conflict' }],
    });
  });

  it('keeps a box without a barcode as one box when the form is saved again', async () => {
    const { owner } = await addSeller();
    const box = { sport: 'golf', brand: 'Upper Deck', year: '2001', name: 'Wax', boxType: 'pack' };
    const added = await add(owner, { card: undefined, sealedProduct: box });
    const idOf = (response: Response) =>
      response.json<{ sealedProduct: { id: string } }>().sealedProduct.id;
    const saved = await change(owner, itemOf(added).id, { version: 1, sealedProduct: box });
    expect(idOf(saved)).toBe(idOf(added));
  });
});

describe('whether a card is an autograph or a rookie card', () => {
  const card = (cardNumber: string, more: object = {}) => ({
    ...TROUT,
    year: '2012',
    cardNumber,
    ...more,
  });
  const teaser = { version: 1, visibility: 'teaser' };

  it.each([
    [
      { isAutograph: true, isRookie: false },
      { isAutograph: true, isRookie: false },
    ],
    [{ isAutograph: null }, { isAutograph: null, isRookie: null }],
    [{}, { isAutograph: null, isRookie: null }],
    // Names prove nothing: Topps does not mark these as rookies, and a facsimile is printed.
    [
      { insertName: 'Super Rookies', variation: 'Facsimile Autographs', cardNumber: 'CO26-RC' },
      { isAutograph: null, isRookie: null },
    ],
  ])('is what the seller says: %j', async (typed, expected) => {
    const { owner } = await addSeller();
    const added = await add(owner, { card: card('A1', typed) });
    expect(added.statusCode).toBe(201);
    expect(itemOf(added).card).toMatchObject(expected);
  });

  it('is yes, no or not known, and nothing else', async () => {
    const { owner } = await addSeller();
    const response = await add(owner, { card: card('A1', { isRookie: 'yes' }) });
    expect(errorOf(response)).toEqual([400, 'invalid_request', 'invalid_type']);
  });

  it('can be corrected, and stays when the form leaves it out', async () => {
    const { owner } = await addSeller();
    const typed = card('A2', { isAutograph: true, isRookie: true });
    const item = itemOf(await add(owner, { card: typed }));
    const correct = async (version: number, more: object) =>
      itemOf(await change(owner, item.id, { version, card: card('A2', more) })).card;
    const { id } = item.card ?? {};
    expect(await correct(1, {})).toMatchObject({ id, isAutograph: true, isRookie: true });
    expect(await correct(2, { isAutograph: false })).toMatchObject({
      id,
      isAutograph: false,
      isRookie: true,
    });
    expect(await correct(3, { isRookie: null })).toMatchObject({
      id,
      isAutograph: false,
      isRookie: null,
    });
    // Also once it is published, while nobody else has it.
    await change(owner, item.id, { version: 4, visibility: 'teaser' });
    expect(await correct(5, { isRookie: true })).toMatchObject({ id, isRookie: true });
    const seen = await api.call(undefined, 'GET', `/v1/cards/${id}`);
    expect(seen.json()).toMatchObject({ isAutograph: false, isRookie: true });
  });

  it('does not make another card of it', async () => {
    const { owner } = await addSeller();
    const first = itemOf(await add(owner, { card: card('A3', { isAutograph: true }) }));
    const second = itemOf(await add(owner, { card: card('A3', { isAutograph: false }) }));
    expect(second.card).toEqual(first.card);
  });

  it('is not changed by a seller once someone else has the card, and is no question', async () => {
    const [first, second] = [await addSeller(), await addSeller()];
    const said = { isAutograph: true, isRookie: null };
    const other = { isAutograph: false, isRookie: true };
    const a = itemOf(await add(first.owner, { card: card('A4', said) }));
    await change(first.owner, a.id, teaser);
    const added = await add(second.owner, { card: card('A4', other) });
    expect(added.statusCode).toBe(201);
    expect(itemOf(added).card).toMatchObject({ id: a.card?.id, ...said });
    const answers = [
      await change(second.owner, itemOf(added).id, { version: 1, card: card('A4', other) }),
      await change(first.owner, a.id, { version: 2, card: card('A4', other) }),
    ];
    for (const answer of answers) {
      expect(answer.statusCode).toBe(200);
      expect(itemOf(answer).card).toMatchObject({ id: a.card?.id, ...said });
    }
  });

  it('is not changed in a card from a checklist', async () => {
    const { owner } = await addSeller();
    const cardId = await api.addCard({
      identityKey: 'baseball|2012|topps|update||A5||',
      player: 'Mike Trout',
      isRookie: false,
    });
    const typed = card('A5', { isAutograph: true, isRookie: true });
    const added = itemOf(await add(owner, { card: typed }));
    expect(added.card).toMatchObject({ id: cardId, isAutograph: null, isRookie: false });
    const saved = itemOf(await change(owner, added.id, { version: 1, card: typed }));
    expect(saved.card).toMatchObject({ id: cardId, isAutograph: null, isRookie: false });
  });

  it('can be corrected in a card whose number a checklist has taken', async () => {
    const { owner } = await addSeller();
    const typed = (values = {}) => card('A8', values);
    const mine = itemOf(await add(owner, { card: typed() }));
    await change(owner, mine.id, teaser);
    const admin = await api.addPerson({}, { isAdmin: true });
    const list = 'Sport,Brand,Year,Set,Card #,Player\nBaseball,Topps,2012,Update,A8,Another Player';
    const imported = await api.call(admin, 'POST', '/v1/admin/cards/import?source=List', list);
    expect(imported.json()).toMatchObject({ added: 1 });
    const body = { version: 2, card: typed({ isRookie: true }) };
    const saved = itemOf(await change(owner, mine.id, body));
    expect(saved.card).toMatchObject({ id: mine.card?.id, isRookie: true });
    const found = await api.call(undefined, 'GET', '/v1/listings?rookie=true&q=a8');
    expect(found.json()).toMatchObject({ listings: [{ id: mine.id }] });
  });

  it('stays as the catalog has it when two sellers publish the same card', async () => {
    const [first, second] = [await addSeller(), await addSeller()];
    const said = { isAutograph: null, isRookie: true };
    const a = itemOf(await add(first.owner, { card: card('A6', said) }));
    const b = itemOf(
      await add(second.owner, { card: card('A6', { isAutograph: true, isRookie: false }) }),
    );
    expect(b.card).toMatchObject({ isAutograph: true, isRookie: false }); // its own, until then
    expect(itemOf(await change(first.owner, a.id, teaser)).card).toMatchObject(said);
    const merged = await change(second.owner, b.id, teaser);
    expect(merged.statusCode).toBe(200);
    expect(itemOf(merged).card).toMatchObject({ id: a.card?.id, ...said });
  });
});

describe('changing an item', () => {
  it('needs the version that the person has seen', async () => {
    const { owner } = await addSeller();
    const { id } = itemOf(await add(owner, { serial: '5/10', priceCents: 100 }));
    const prices = [200, 300, 400];
    const responses = await Promise.all(
      prices.map((priceCents) => change(owner, id, { version: 1, priceCents })),
    );
    const codes = responses.map((one) => one.statusCode).toSorted((a, b) => a - b);
    expect(codes).toEqual([200, 409, 409]);
    const [item] = await api.db.select().from(items).where(eq(items.id, id));
    expect(item).toMatchObject({ version: 2, serial: '5/10' }); // what nobody mentioned is still there
    const askMe = await change(owner, id, { version: 2, priceCents: null });
    expect(askMe.json()).toMatchObject({ priceCents: null, version: 3 });
  });

  it('is written to the audit log when the visibility changes', async () => {
    const { owner, sellerId } = await addSeller();
    const [a, b] = [await api.addItem(sellerId), await api.addItem(sellerId)];
    await change(owner, a, { version: 1, visibility: 'teaser' });
    await setAll(owner, [a, b], 'live');
    const logOf = (id: string) =>
      api.db
        .select({ actorId: auditLog.actorId, before: auditLog.before, after: auditLog.after })
        .from(auditLog)
        .where(and(eq(auditLog.entityId, id), eq(auditLog.action, 'item.visibility_changed')))
        .orderBy(auditLog.createdAt);
    const step = (before: string, after: string) => ({
      actorId: owner.id,
      before: { visibility: before },
      after: { visibility: after },
    });
    expect(await logOf(a)).toEqual([step('private', 'teaser'), step('teaser', 'live')]);
    expect(await logOf(b)).toEqual([step('private', 'live')]);
    // Someone who still has the old version open must not overwrite this.
    expect(errorOf(await change(owner, b, { version: 1, priceCents: 1 }))[1]).toBe(
      'version_conflict',
    );
  });

  it('is over once the item is reserved or sold, except for its cost', async () => {
    const { owner, sellerId } = await addSeller();
    const id = await api.addItem(sellerId, { visibility: 'live' });
    await api.holdItem(id);
    for (const body of [{ visibility: 'private' }, { priceCents: 1 }, { ships: true }]) {
      expect(errorOf(await change(owner, id, { version: 1, ...body }))).toEqual([
        409,
        'not_available',
      ]);
    }
    expect((await api.call(owner, 'DELETE', `/v1/items/${id}`)).statusCode).toBe(409);
    const bulk = await setAll(owner, [id], 'private');
    expect(bulk.json()).toMatchObject({ refused: [{ reason: 'not_available' }] });
    expect((await change(owner, id, { version: 1, costCents: 500 })).statusCode).toBe(200);
  });

  it('can turn a card into a box, but not leave the slab on it', async () => {
    const { owner } = await addSeller();
    const slab = { grader: 'SGC', certNumber: '1234567', grade: '9' };
    const { id } = itemOf(await add(owner, { slab }));
    const sealedProduct = {
      sport: 'hockey',
      brand: 'Upper Deck',
      year: '1990-91',
      name: 'Wax',
      boxType: 'hobby_box',
    };
    const both = await change(owner, id, { version: 1, sealedProduct });
    expect(errorOf(both)).toEqual([400, 'invalid_request', 'only_for_cards']);
    const box = await change(owner, id, { version: 1, sealedProduct, slab: null });
    expect(box.json()).toMatchObject({ card: null, slab: null, sealedProduct: { name: 'Wax' } });
  });
});

describe('an item that an admin has taken down', () => {
  it('can be changed, and neither published nor deleted', async () => {
    const { owner, sellerId } = await addSeller();
    const [id, other] = [await api.addItem(sellerId), await api.addItem(sellerId)];
    await api.db.update(items).set({ removedAt: new Date() }).where(eq(items.id, id));
    for (const visibility of ['teaser', 'next_show', 'live']) {
      expect((await setAll(owner, [id, other], visibility)).json()).toEqual({
        done: [other],
        refused: [{ itemId: id, reason: 'removed' }],
      });
      expect(errorOf(await change(owner, id, { version: 1, visibility }))).toEqual([
        409,
        'removed',
      ]);
    }
    expect((await change(owner, id, { version: 1, priceCents: 700 })).statusCode).toBe(200);
    expect(errorOf(await api.call(owner, 'DELETE', `/v1/items/${id}`))).toEqual([409, 'removed']);
  });

  it('can never be public in the tables', async () => {
    const { sellerId } = await addSeller();
    const id = await api.addItem(sellerId, { visibility: 'live' });
    const remove = api.db.update(items).set({ removedAt: new Date() }).where(eq(items.id, id));
    await expect(remove).rejects.toMatchObject({
      cause: { constraint: 'items_removed_check' },
    });
  });
});

it('tells the job for want lists what others can find or buy now, and nothing else', async () => {
  const { owner, sellerId } = await addSeller();
  const takeJobs = async () => {
    const jobs = await api.database.query(
      `delete from pgboss.job where name = 'listings.changed' returning data`,
    );
    return jobs.map((job) => (job['data'] as { itemIds: string[] }).itemIds.toSorted());
  };
  await takeJobs(); // of the tests before
  const [first, second] = [
    itemOf(await add(owner, { priceCents: 900 })).id,
    itemOf(await add(owner, { priceCents: 900 })).id,
  ];
  const both = [first, second].toSorted();
  await change(owner, first, { version: 1, priceCents: 800 }); // still private
  await setAll(owner, [first, second], 'private');
  expect(await takeJobs()).toEqual([]);
  await setAll(owner, [first, second], 'next_show');
  expect(await takeJobs()).toEqual([both]);
  await setAll(owner, [first, second], 'next_show'); // nothing new
  await change(owner, first, { version: 3, costCents: 5 }); // only the owner knows it
  expect(await takeJobs()).toEqual([]);
  await change(owner, first, { version: 4, priceCents: 700 });
  expect(await takeJobs()).toEqual([[first]]);
  // Both have the same text, which this seller alone has typed in. So both are another card now.
  await change(owner, first, { version: 5, card: { ...TROUT, cardNumber: 'US176' } });
  expect(await takeJobs()).toEqual([both]);
  await setAll(owner, [first], 'private');
  expect(await takeJobs()).toEqual([]);
  expect(await countPublished(sellerId)).toBe(1);
});

it('leaves a trace when it is deleted', async () => {
  const { owner, sellerId } = await addSeller();
  const id = await api.addItem(sellerId);
  expect((await api.call(owner, 'DELETE', `/v1/items/${id}`)).statusCode).toBe(204);
  const log = await api.db.select().from(auditLog).where(eq(auditLog.entityId, id));
  expect(log).toMatchObject([{ actorId: owner.id, action: 'item.deleted', before: { sellerId } }]);
});

describe('selling online', () => {
  it('depends on the check of the owner, also when staff do it', async () => {
    const { owner, sellerId } = await addSeller('team');
    const staff = await api.addPerson({}, { verificationLevel: 2 });
    await api.addStaff(sellerId, staff);
    const [ready, bare] = [
      await api.addItem(sellerId, { ships: true }),
      await api.addItem(sellerId, { ships: true }),
    ];
    await api.addPhoto(ready);
    for (const who of [owner, staff]) {
      const one = await change(who, ready, { version: 1, visibility: 'live' });
      expect(errorOf(one)).toEqual([409, 'payouts_required']);
      expect((await setAll(who, [ready, bare], 'live')).json()).toMatchObject({
        refused: [{ reason: 'payouts_required' }, { reason: 'photo_required' }],
      });
    }
    await api.db.update(users).set({ verificationLevel: 2 }).where(eq(users.id, owner.id));
    expect((await setAll(staff, [ready], 'live')).json()).toMatchObject({ done: [ready] });
  });

  it('needs a photo and a checked seller', async () => {
    const { owner } = await addSeller();
    const { id } = itemOf(await add(owner, {}));
    const live = { version: 1, visibility: 'live' };
    expect(errorOf(await change(owner, id, live))).toEqual([409, 'photo_required']);
    // At the booth only, it needs neither. Turning shipping on later must not get around that.
    expect((await change(owner, id, { ...live, ships: false })).statusCode).toBe(200);
    const ships = await change(owner, id, { version: 2, ships: true });
    expect(errorOf(ships)).toEqual([409, 'photo_required']);
  });
});

describe('the plan limit', () => {
  it('stops a free seller at 50 published items, and names the rest', async () => {
    const { owner, sellerId } = await addSeller();
    const ids = await Promise.all(Array.from({ length: 51 }, () => api.addItem(sellerId)));
    const bulk = await setAll(owner, ids, 'live');
    expect(bulk.json()).toEqual({
      done: ids.slice(0, 50),
      refused: [{ itemId: ids[50], reason: 'plan_limit' }],
    });
    const last = ids[50] ?? '';
    const publish = { version: 1, visibility: 'teaser' };
    expect(errorOf(await change(owner, last, publish))).toEqual([409, 'plan_limit']);
    // A published item can still move, and taking one down makes room.
    expect((await setAll(owner, [ids[0] ?? ''], 'teaser')).json()).toMatchObject({ refused: [] });
    await setAll(owner, [ids[0] ?? ''], 'private');
    expect((await change(owner, last, publish)).statusCode).toBe(200);
    expect(await countPublished(sellerId)).toBe(50);
  });

  it('holds when many requests come at the same moment', async () => {
    const { owner, sellerId } = await addSeller();
    const ids = await Promise.all(Array.from({ length: 60 }, () => api.addItem(sellerId)));
    await setAll(owner, ids.slice(0, 45), 'live');
    const others = ids.slice(45);
    await Promise.all([
      ...others.slice(0, 8).map((id) => change(owner, id, { version: 1, visibility: 'live' })),
      setAll(owner, others.slice(8), 'next_show'),
      setAll(owner, others.toReversed(), 'live'),
    ]);
    expect(await countPublished(sellerId)).toBe(50);
  });

  it('does not count what is sold, and does not exist on a paid plan', async () => {
    const { owner, sellerId } = await addSeller();
    const sold = { saleState: 'completed', visibility: 'live' } as const;
    await Promise.all(Array.from({ length: 50 }, () => api.addItem(sellerId, sold)));
    const ids = await Promise.all(Array.from({ length: 51 }, () => api.addItem(sellerId)));
    expect((await setAll(owner, ids.slice(0, 50), 'live')).json()).toMatchObject({ refused: [] });
    expect((await setAll(owner, ids, 'live')).json()).toMatchObject({
      refused: [{ reason: 'plan_limit' }],
    });
    await api.db
      .update(sellerAccounts)
      .set({ plan: 'seller' })
      .where(eq(sellerAccounts.id, sellerId));
    expect((await setAll(owner, ids, 'live')).json()).toMatchObject({ refused: [] });
  });
});

describe('the inventory list', () => {
  it('has what is left, what was sold, or both', async () => {
    const { owner, sellerId } = await addSeller();
    const add = (values: Partial<typeof items.$inferInsert>) =>
      api.addItem(sellerId, { visibility: 'live', ...values });
    const left = [await add({}), await add({ visibility: 'private' }), await add({})];
    await api.holdItem(left[2] ?? '');
    const sold = [await add({ saleState: 'completed' }), await add({ saleState: 'shipped' })];
    const idsOf = async (query: string) => {
      const response = await api.call(owner, 'GET', `/v1/items${query}`);
      return response.json<{ items: ItemBody[] }>().items.map((one) => one.id);
    };
    expect((await idsOf('?isSold=false')).toSorted()).toEqual(left.toSorted());
    expect((await idsOf('?isSold=true')).toSorted()).toEqual(sold.toSorted());
    expect(await idsOf('')).toHaveLength(5);
    expect(await idsOf('?isSold=false&visibility=private')).toEqual([left[1]]);
  });

  it('pages through everything once, newest first', async () => {
    const { owner, sellerId } = await addSeller();
    // Several items from the same moment, as after an import.
    const createdAt = new Date('2026-01-01T00:00:00.123Z');
    for (let index = 0; index < 7; index += 1) {
      await api.addItem(sellerId, index < 4 ? { createdAt } : {});
    }
    const seen: string[] = [];
    let after = '';
    for (let page = 0; page < 4; page += 1) {
      const response = await api.call(owner, 'GET', `/v1/items?limit=2${after}`);
      const body = response.json<{ items: ItemBody[]; next: string | null }>();
      seen.push(...body.items.map((one) => one.id));
      after = `&after=${body.next}`;
      expect(body.next === null).toBe(page === 3);
    }
    expect(new Set(seen).size).toBe(7);
  });

  it.each([
    'x',
    Buffer.from('99999999999999999|x').toString('base64url'),
    Buffer.from(`1|${'-'.repeat(36)}`).toString('base64url'),
  ])('refuses the made-up cursor %s', async (cursor) => {
    const { owner } = await addSeller();
    const response = await api.call(owner, 'GET', `/v1/items?after=${cursor}`);
    expect(errorOf(response)).toEqual([400, 'invalid_request', 'not_a_cursor']);
  });

  it('must be told which seller, when someone belongs to two', async () => {
    const [{ sellerId: job }, person] = [await addSeller('team'), await api.addPerson()];
    await api.addStaff(job, person);
    const own = await api.addSeller(person);
    expect(errorOf(await add(person, {}))).toEqual([400, 'seller_required']);
    expect((await add(person, { sellerId: job })).json()).toMatchObject({ sellerId: job });
    expect((await add(person, { sellerId: own })).json()).toMatchObject({ sellerId: own });
    const strange = await add(person, { sellerId: (await addSeller()).sellerId });
    expect(errorOf(strange)).toEqual([404, 'not_found']);
  });
});

describe('looking up cards', () => {
  it('treats % and _ as normal characters', async () => {
    await api.addCard({ player: '100% Real_Name' });
    const count = async (player: string) => {
      const response = await api.call(
        undefined,
        'GET',
        `/v1/cards?player=${encodeURIComponent(player)}`,
      );
      return response.json<{ cards: unknown[] }>().cards.length;
    };
    expect(await count('100% real_')).toBe(1);
    expect(await count('1%Name')).toBe(0);
  });

  it('hides the cards of a suspended seller', async () => {
    const { owner } = await addSeller();
    const card = { ...TROUT, player: 'Suspended Seller Only', cardNumber: 'X1' };
    const item = itemOf(await add(owner, { card }));
    await change(owner, item.id, { version: 1, visibility: 'teaser' });
    const url = `/v1/cards/${item.card?.id}`;
    expect((await api.call(undefined, 'GET', url)).statusCode).toBe(200);
    await api.db.update(users).set({ status: 'suspended' }).where(eq(users.id, owner.id));
    expect((await api.call(undefined, 'GET', url)).statusCode).toBe(404);
  });
});
