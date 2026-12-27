import { type cards, items, users } from '@app/db';
import { findWrongListings } from '@app/db/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { type Person, startTestApi, type TestApi } from './test-api.ts';

let api: TestApi;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
});
afterAll(() => api.close());

async function addSeller() {
  const owner = await api.addPerson();
  return { owner, sellerId: await api.addSeller(owner, { plan: 'team' }) };
}

describe('searching the catalog', () => {
  type Card = typeof cards.$inferSelect;
  async function find(q: string, more: Record<string, string> = {}): Promise<Card[]> {
    const query = new URLSearchParams({ q, ...more });
    const response = await api.call(undefined, 'GET', `/v1/cards?${query.toString()}`);
    expect(response.statusCode).toBe(200);
    return response.json<{ cards: Card[] }>().cards;
  }
  const namesOf = (found: Card[]) => found.map(({ setName, parallel }) => `${setName} ${parallel}`);

  it('finds the words in any order, and the card without other words comes first', async () => {
    const card = { player: 'Paul Example', cardNumber: 'BCP-12' };
    for (const parallel of ['Gold Wave Refractor', 'Refractor', 'Gold Refractor', '']) {
      await api.addCard({ ...card, parallel });
    }
    expect(namesOf(await find('refractor GOLD example'))).toEqual([
      'Chrome Gold Refractor',
      'Chrome Gold Wave Refractor',
    ]);
    expect(namesOf(await find('bcp12 paul exam'))).toEqual([
      'Chrome ',
      'Chrome Refractor',
      'Chrome Gold Refractor',
      'Chrome Gold Wave Refractor',
    ]);
    expect(await find('example -refractor')).toHaveLength(1);
    expect(await find('example', { sport: 'golf' })).toEqual([]);
    expect(await find('example', { cardNumber: 'bcp-12', player: 'PAUL' })).toHaveLength(4);
  });

  it('puts real rookie cards and whole words before the rest', async () => {
    const add = (player: string, isRookie: boolean | null, insertName = '') =>
      api.addCard({ sport: 'hockey', player, isRookie, insertName, setName: player });
    // Without this order the one with fewer other words would come first.
    await add('Pat Whole', true, 'Many Other Words Here');
    await add('Pat Wholesale', null, 'Rookie');
    expect(namesOf(await find('hockey rookie whole'))).toEqual(['Pat Whole ', 'Pat Wholesale ']);
  });

  it('takes what is on a slab, and leaves no card out for it', async () => {
    const card = { sport: 'golf', brand: 'Upper Deck', player: 'Lee Slabbed' } as const;
    await api.addCard({ ...card, setName: 'SP Game Used' });
    await api.addCard({ ...card, setName: 'SP Authentic', insertName: 'Signature Marks' });
    for (const copy of [
      '',
      ' psa 10',
      ' psa nm-mt 8',
      ' BGS 9.5 gem mint',
      ' 12/99',
      ' /99',
      ' raw',
      ' numbered',
    ]) {
      expect([copy, (await find(`slabbed sp${copy}`)).length]).toEqual([copy, 2]);
    }
    // It can be the grade or the name of the set.
    expect(namesOf(await find('slabbed sp authentic psa 9'))).toEqual([
      'SP Authentic ',
      'SP Game Used ',
    ]);
    expect(await find('nobody psa 10')).toEqual([]);
  });

  it('puts the card first that has the most of the words which can also mean a slab', async () => {
    const add = (player: string, setName: string, parallel = '') =>
      api.addCard({ sport: 'other', brand: 'Upper Deck', player, setName, parallel });
    // Without this order the two that have the most would come last, because they have other words.
    await add('Josh Beckett', 'SP Authentic', 'Gold');
    await add('Josh Beckett', 'SP Game Used');
    await add('Josh Hamilton', 'SP Authentic');
    await add('Josh Hamilton', 'SP Game Used');
    const cardsOf = async (q: string) =>
      (await find(q, { sport: 'other' })).map(({ player, setName }) => `${player} ${setName}`);
    const found = await cardsOf('beckett sp authentic');
    expect(found).toHaveLength(4);
    expect(found[0]).toBe('Josh Beckett SP Authentic');
    expect(found[3]).toBe('Josh Hamilton SP Game Used');
    // Also while the last word is unfinished, so that no card has all of it.
    expect((await cardsOf('sp authentic josh beck')).slice(0, 1)).toEqual([
      'Josh Beckett SP Authentic',
    ]);
  });

  it('shows every card once on its pages, in one order', async () => {
    const added: string[] = [];
    for (const parallel of ['', '', '', 'Gold', 'Gold', 'Gold Wave', 'Gold Wave']) {
      const player = added.length % 2 === 0 ? 'Kim Paged' : 'Kim Pagedown';
      added.push(await api.addCard({ sport: 'tennis', player, parallel }));
    }
    const all = (await find('tennis paged')).map((card) => card.id);
    expect(all.toSorted()).toEqual(added.toSorted());
    const paged: string[] = [];
    for (let page = await find('tennis paged', { limit: '2' }); page.length > 0;) {
      paged.push(...page.map((card) => card.id));
      page = await find('tennis paged', { limit: '2', after: paged.at(-1) ?? '' });
    }
    expect(paged).toEqual(all);
  });

  it('gives each public card once on small pages, also when others are hidden in between', async () => {
    const { owner, sellerId } = await addSeller();
    const [listed, typed]: [string[], string[]] = [[], []];
    for (let number = 0; number < 30; number += 1) {
      // Every third one is only there because a seller shows it.
      const isTyped = number % 3 === 0;
      const id = await api.addCard({
        year: '1911',
        cardNumber: String(number),
        parallel: ['', 'Gold', 'Gold Wave'][number % 5] ?? '',
        source: isTyped ? 'seller' : 'test list',
      });
      (isTyped ? typed : listed).push(id);
    }
    const shown = typed.slice(0, 6); // the seller has the others at home
    const itemIds = await Promise.all(
      typed.map((cardId) =>
        api.addItem(sellerId, { cardId, visibility: shown.includes(cardId) ? 'live' : 'private' }),
      ),
    );
    for (const q of ['psa 10', 'topps']) {
      const search = { year: '1911', limit: '7' };
      const whole = (await find(q, { ...search, limit: '100' })).map(({ id }) => id);
      expect(whole.toSorted()).toEqual([...listed, ...shown].toSorted());
      const paged: string[] = [];
      let hidden = '';
      for (let page = await find(q, search); page.length > 0;) {
        paged.push(...page.map(({ id }) => id));
        if (hidden === '') {
          // One that is still to come. It is missing then, and no other one moves.
          hidden = whole.slice(paged.length).find((id) => shown.includes(id)) ?? '';
          const itemId = itemIds[typed.indexOf(hidden)];
          await api.call(owner, 'POST', '/v1/items/bulk', {
            itemIds: [itemId],
            visibility: 'private',
          });
        }
        page = await find(q, { ...search, after: paged.at(-1) ?? '' });
      }
      expect(hidden).not.toBe('');
      expect(paged).toEqual(whole.filter((id) => id !== hidden));
      shown.splice(shown.indexOf(hidden), 1);
    }
  });

  it('never tells what a seller has at home, or what a suspended seller had', async () => {
    const { owner } = await addSeller();
    const card = {
      sport: 'boxing',
      brand: 'Leaf',
      year: '1948',
      setName: 'Leaf',
      player: 'Al Secret',
    };
    const added = await api.call(owner, 'POST', '/v1/items', { card });
    const { id } = added.json<{ id: string }>();
    const publish = (version: number, visibility: string) =>
      api.call(owner, 'PATCH', `/v1/items/${id}`, { version, visibility });
    expect(await find('secret')).toEqual([]);
    await publish(1, 'teaser');
    expect(await find('secret')).toHaveLength(1);
    await publish(2, 'private');
    expect(await find('secret')).toEqual([]);
    await publish(3, 'teaser');
    expect(await find('secret')).toHaveLength(1);
    await api.db.update(users).set({ status: 'suspended' }).where(eq(users.id, owner.id));
    expect(await find('secret')).toEqual([]);
  });

  it('does not tell what is on a card that is hidden again to someone who kept its id', async () => {
    const { owner } = await addSeller();
    const card = {
      sport: 'wrestling',
      brand: 'Leaf',
      year: '1948',
      setName: 'Leaf',
      cardNumber: '7', // so that another player corrects the card, and does not make a new one
    };
    const names = ['Any Trout', 'Any Judge'];
    for (const player of names) {
      for (const parallel of ['Gold', 'Gold Wave']) {
        await api.addCard({ sport: 'wrestling', player, parallel });
      }
    }
    const added = await api.call(owner, 'POST', '/v1/items', { card: { ...card, player: 'Typo' } });
    const { id } = added.json<{ id: string }>();
    const change = async (version: number, body: object) => {
      const changed = await api.call(owner, 'PATCH', `/v1/items/${id}`, { version, ...body });
      expect(changed.statusCode).toBe(200);
    };
    await change(1, { visibility: 'teaser' });
    const [seen] = await find('typo');
    await change(2, { visibility: 'private' });
    await change(3, { card: { ...card, player: 'Any Judge' } });
    for (const q of names) expect([q, await find(q, { after: seen?.id ?? '' })]).toEqual([q, []]);
  });

  it('takes any text', async () => {
    for (const q of [
      '',
      ' ',
      "o'neal",
      '\\',
      "'",
      '& | !',
      ':*',
      '<->',
      '\0',
      '🏀',
      '%_',
      'a:b',
      '((',
    ]) {
      await find(q);
    }
    const tooLong = await api.call(undefined, 'GET', `/v1/cards?q=${'x'.repeat(201)}`);
    expect(tooLong.statusCode).toBe(400);
  });
});

describe('a card that changes while its items are published', () => {
  const NUMBERS = ['1', '2', '3', '4', '5'];
  const SAME = 'Same Player';
  const cardOf = (round: number, cardNumber: string, player = SAME) => ({
    sport: 'golf',
    brand: 'Topps',
    year: '2024',
    setName: `Race ${round}`,
    cardNumber,
    player,
  });

  it('never leaves a listing wrong, and nobody is refused by the database', async () => {
    const admin = await api.addPerson({}, { isAdmin: true });
    const [a, b, staff] = [await addSeller(), await addSeller(), await api.addPerson()];
    await api.addStaff(a.sellerId, staff);
    const setAll = (who: Person, itemIds: string[], visibility: string) =>
      api.call(who, 'POST', '/v1/items/bulk', { itemIds, visibility });
    const addAll = (who: Person, round: number) =>
      Promise.all(
        NUMBERS.map(async (number) => {
          const added = await api.call(who, 'POST', '/v1/items', { card: cardOf(round, number) });
          return added.json<{ id: string }>().id;
        }),
      );
    const wrong: unknown[] = [];
    const succeeded = [0, 0, 0, 0, 0, 0, 0];

    for (let round = 0; round < 25; round += 1) {
      // A seller can only correct a card that nobody else uses and that is in no list. So in every other round
      // the others start with the second one.
      const start = round % 2;
      const [own, others] = [await addAll(a.owner, round), await addAll(b.owner, round)];
      const [first = '', second = '', third = '', ...rest] = own;
      const checklist = [
        'Sport,Brand,Year,Set,Card #,Player,RC',
        ...NUMBERS.slice(start)
          .toReversed()
          .map((number) => `Golf,Topps,2024,Race ${round},${number},${SAME},yes`),
      ].join('\n');
      const otherCard = await api.addCard({ player: 'Another Card' });
      await setAll(a.owner, own, 'teaser');
      const answers = await Promise.all([
        // Cards of another seller with the same numbers are merged with these.
        setAll(b.owner, others.slice(start), 'live'),
        setAll(a.owner, rest, round % 3 === 0 ? 'private' : 'next_show'),
        setAll(staff, [third, ...rest].toReversed(), 'live'),
        api.call(admin, 'POST', '/v1/admin/cards/import?source=race', checklist),
        api.call(a.owner, 'PATCH', `/v1/items/${first}`, {
          version: 2,
          card: cardOf(round, '1', 'Corrected'),
        }),
        api.call(a.owner, 'PATCH', `/v1/items/${second}`, { version: 2, cardId: otherCard }),
        api.call(a.owner, 'DELETE', `/v1/items/${third}`),
        // Selling follows in M4. It will change the item like this.
        api.db
          .update(items)
          .set({ saleState: 'completed' })
          .where(eq(items.id, rest[0] ?? '')),
        findWrongListings(api.database).then((found) => wrong.push(...found)),
      ]);
      for (const [index, answer] of answers.slice(0, succeeded.length).entries()) {
        const code = typeof answer === 'object' && 'statusCode' in answer ? answer.statusCode : 0;
        expect(code).toBeLessThan(500);
        if (code < 300) succeeded[index] = (succeeded[index] ?? 0) + 1;
      }
      expect([...wrong, ...(await findWrongListings(api.database))]).toEqual([]);
    }
    expect(Math.min(...succeeded)).toBeGreaterThan(0);
    expect(api.reportError).not.toHaveBeenCalled();
  });

  it('lets two sellers with the same box go on, while one of them gives it another name', async () => {
    const [a, b] = [await addSeller(), await addSeller()];
    const add = async (who: Person, product: object) => {
      const added = await api.call(who, 'POST', '/v1/items', { ...product, ships: false });
      return added.json<{ id: string; sealedProduct: { id: string } | null }>();
    };
    for (let round = 0; round < 10; round += 1) {
      // Without a barcode the other name makes it a new box, which is added to the catalog for everyone.
      const box = { sport: 'golf', brand: 'Topps', year: '2024', name: 'Old', boxType: 'tin' };
      const own = await add(a.owner, { sealedProduct: box });
      await api.call(a.owner, 'POST', '/v1/items/bulk', { itemIds: [own.id], visibility: 'live' });
      const same = await add(b.owner, { sealedProductId: own.sealedProduct?.id });
      const typed = await add(b.owner, { card: cardOf(round, '99') });
      const answers = await Promise.all([
        api.call(a.owner, 'PATCH', `/v1/items/${own.id}`, {
          version: 2,
          sealedProduct: { ...box, name: 'Corrected' },
        }),
        api.call(b.owner, 'POST', '/v1/items/bulk', {
          itemIds: [same.id, typed.id],
          visibility: 'live',
        }),
      ]);
      expect(answers.map((answer) => answer.statusCode)).toEqual([200, 200]);
      expect(answers[1]?.json()).toMatchObject({ refused: [] });
    }
    expect(await findWrongListings(api.database)).toEqual([]);
  });
});
