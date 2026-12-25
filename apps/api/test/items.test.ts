import { randomUUID } from 'node:crypto';

import { auditLog, items, sellerAccounts, users } from '@app/db';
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
  card: { id: string; player: string } | null;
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

  it('finds the card that exists, whatever the spelling, also at the same moment', async () => {
    const sellers = await Promise.all([addSeller(), addSeller(), addSeller(), addSeller()]);
    const spellings = ['ANTHONY VOLPE', 'Anthony Volpe', 'anthony  volpe', 'Anthony Volpé'];
    const responses = await Promise.all(
      sellers.map(({ owner }, index) =>
        add(owner, {
          card: { ...TROUT, year: '2023', cardNumber: '#460', player: spellings[index] },
        }),
      ),
    );
    expect(new Set(responses.map((response) => itemOf(response).card?.id)).size).toBe(1);
  });

  it('asks when the number belongs to another player', async () => {
    const { owner } = await addSeller();
    const first = await add(owner, {
      card: { ...TROUT, year: '1961', cardNumber: '463', player: 'Jack Fisher' },
    });
    const cardId = itemOf(first).card?.id;
    const other = { ...TROUT, year: '1961', cardNumber: '463', player: 'Braves Team' };
    const refused = await add(owner, { card: other });
    expect(errorOf(refused)).toEqual([409, 'catalog_conflict', 'other_player', cardId]);
    const added = await add(owner, { card: { ...other, variation: '463B' } });
    expect(added.statusCode).toBe(201);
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
    const other = await addBox({ ...box, name: 'Chrome' });
    expect(errorOf(other)).toEqual([409, 'catalog_conflict', 'other_product', id]);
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

  it('can be repeated with the same id by a phone that was offline', async () => {
    const [{ owner, sellerId }, stranger] = [await addSeller(), await addSeller()];
    const id = randomUUID();
    const responses = await Promise.all([
      add(owner, { id }),
      add(owner, { id }),
      add(owner, { id }),
    ]);
    expect(responses.map((one) => one.statusCode).toSorted((a, b) => a - b)).toEqual([
      200, 200, 201,
    ]);
    expect(await api.db.$count(items, eq(items.sellerId, sellerId))).toBe(1);
    expect(errorOf(await add(stranger.owner, { id }))).toEqual([409, 'id_taken']);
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
    const item = itemOf(await add(owner, { costCents: 4_321 }));
    expect(item.costCents).toBe(4_321);
    const answers = await Promise.all([
      api.call(staff, 'GET', `/v1/items/${item.id}`),
      api.call(staff, 'GET', '/v1/items'),
      change(staff, item.id, { version: 1, priceCents: 9_900 }),
    ]);
    for (const answer of answers) {
      expect(answer.statusCode).toBe(200);
      expect(answer.body).not.toMatch(/cost|4321/i);
    }
    const cost = await change(staff, item.id, { version: 2, costCents: 1 });
    expect(errorOf(cost)).toEqual([403, 'owner_only']);
    expect(errorOf(await add(staff, { costCents: 1 }))).toEqual([403, 'owner_only']);
    // What staff changed has not touched it.
    const after = await api.call(owner, 'GET', `/v1/items/${item.id}`);
    expect(after.json()).toMatchObject({ costCents: 4_321, priceCents: 9_900 });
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
  });

  it('is over once the item is reserved or sold, except for its cost', async () => {
    const { owner, sellerId } = await addSeller();
    const id = await api.addItem(sellerId, { saleState: 'reserved', visibility: 'live' });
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

describe('selling online', () => {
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
