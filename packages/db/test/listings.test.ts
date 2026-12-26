import { randomUUID } from 'node:crypto';

import {
  boxWords,
  type CardIdentity,
  cardWords,
  cleanCertNumber,
  type Copy,
  copyWords,
  countExtraWords,
  factWords,
  GRADERS,
  GRADES,
  type SearchableBox,
} from '@app/domain';
import type { Pool, PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { createPool } from '../src/index.ts';
import {
  addSampleData,
  createTestDatabase,
  findWrongListings,
  type TestDatabase,
} from '../src/testing.ts';

let database: TestDatabase;
let pool: Pool;
beforeAll(async () => {
  database = await createTestDatabase(inject('databaseServerUrl'));
  pool = createPool(
    { ...database.config, poolMax: 14 },
    { applicationName: 'test', onConnectionError: () => {} },
  );
});
afterAll(async () => {
  await pool.end();
  await database.drop();
});

const TROUT: CardIdentity = {
  sport: 'baseball',
  brand: 'Topps',
  year: '2011',
  setName: 'Update',
  insertName: '',
  cardNumber: 'US175',
  variation: '',
  parallel: '',
  player: 'Mike Trout',
};
const BOX: SearchableBox = {
  sport: 'basketball',
  brand: 'Panini',
  year: '2023-24',
  name: 'Prizm',
  boxType: 'hobby_box',
};

type Client = Pick<PoolClient, 'query'>;
type Values = Record<string, unknown>;

async function insert(table: string, values: Values, client: Client = pool): Promise<string> {
  const row = { id: randomUUID(), ...values };
  const places = Object.keys(row).map((_, index) => `$${index + 1}`);
  await client.query(
    `insert into app.${table} (${Object.keys(row).join(', ')}) values (${places.join(', ')})`,
    Object.values(row),
  );
  return row.id;
}

async function update(table: string, ids: string[], values: Values, client: Client = pool) {
  const columns = Object.keys(values).map((name, index) => `${name} = $${index + 2}`);
  await client.query(`update app.${table} set ${columns.join(', ')} where id = any ($1)`, [
    ids,
    ...Object.values(values),
  ]);
}

/** The columns that follow from the texts of a card. */
const textsOf = (change: Partial<CardIdentity>) => {
  const card = { ...TROUT, ...change };
  return {
    sport: card.sport,
    year: card.year,
    parallel: card.parallel,
    player: card.player,
    search_words: cardWords(card),
    extra_words: countExtraWords(card),
  };
};
const { brand, setName, insertName, cardNumber, variation } = TROUT;
const addCard = (change: Partial<CardIdentity> = {}, columns: Values = {}) =>
  insert('cards', {
    ...textsOf(change),
    brand,
    set_name: setName,
    insert_name: insertName,
    card_number: cardNumber,
    variation,
    identity_key: randomUUID(),
    source: 'test list',
    ...columns,
  });

const boxTexts = (change: Partial<SearchableBox> = {}) => {
  const { boxType, ...box } = { ...BOX, ...change };
  return { ...box, box_type: boxType, search_words: boxWords({ ...box, boxType }) };
};
const addBox = (change: Partial<SearchableBox> = {}) =>
  insert('sealed_products', { ...boxTexts(change), source: 'test list' });

async function addSeller(): Promise<string> {
  const ownerId = await insert('users', {
    handle: `u_${randomUUID().slice(0, 13).replace('-', '_')}`,
    display_name: 'Test Person',
    age_confirmed_at: new Date(),
    age_confirmed: 18,
  });
  return insert('seller_accounts', { owner_user_id: ownerId });
}

const SLAB = { grader: 'PSA', cert_number: '12345678', grade: '10' };

interface Listing {
  words: string[];
  extraWords: number;
  year: number;
  priceCents: number | null;
}
async function listingOf(itemId: string): Promise<Listing | undefined> {
  const { rows } = await pool.query<Listing>(
    `select tsvector_to_array(words) as words, extra_words as "extraWords", year,
       price_cents as "priceCents" from app.listings where item_id = $1`,
    [itemId],
  );
  return rows[0];
}

it('has the words of copyWords(), for every grade and every form of a serial number', async () => {
  const sellerId = await addSeller();
  const cardId = await addCard({}, { is_autograph: true, is_rookie: true });
  const serials = [null, '1/1', '12/99', '/99', '-5/0', '25/2500', '100000/100000'];
  const slabs = GRADERS.flatMap((grader) => GRADES[grader].map((grade) => ({ grader, grade })));
  const copies: Copy[] = [
    ...serials.map((serial) => ({ serial, grader: null, grade: null })),
    ...slabs.map((slab, index) => ({ ...slab, serial: serials[index % serials.length] ?? null })),
  ];
  for (const copy of copies) {
    const itemId = await insert('items', {
      ...copy,
      seller_id: sellerId,
      card_id: cardId,
      cert_number: copy.grader && SLAB.cert_number,
      visibility: 'live',
    });
    const words = [
      ...cardWords(TROUT),
      ...factWords({ isAutograph: true, isRookie: true }),
      ...copyWords(copy),
      '=baseball',
      '=live',
      '=ships',
      `=s${sellerId.replaceAll('-', '')}`,
    ];
    expect((await listingOf(itemId))?.words.toSorted()).toEqual(words.toSorted());
  }
  expect(await findWrongListings(database)).toEqual([]);
});

describe('a listing', () => {
  it('follows every change of its item, its card and its box', async () => {
    const sellerId = await addSeller();
    const [trout, ohtani] = [await addCard(), await addCard({ player: 'Shohei Ohtani' })];
    const [box, otherBox] = [await addBox(), await addBox({ name: 'Select' })];
    const itemId = await insert('items', { seller_id: sellerId, card_id: trout });
    const item = (values: Values) => () => update('items', [itemId], values);
    const card = (values: Values) => () => update('cards', [ohtani], values);

    const has = (part: Partial<Listing>): unknown => expect.objectContaining(part);
    const hasWord = (word: string): unknown =>
      expect.objectContaining({ words: expect.arrayContaining([word]) as unknown });
    // What is done, and one thing of the listing that says that it arrived. undefined = no listing.
    const steps: [string, () => Promise<unknown>, unknown][] = [
      ['a private item', item({ price_cents: 500 }), undefined],
      ['teased', item({ visibility: 'teaser' }), has({ priceCents: null })],
      ['at the next show', item({ visibility: 'next_show' }), has({ priceCents: 500 })],
      ['live', item({ visibility: 'live' }), hasWord('=ships')],
      ['only at the booth', item({ ships: false }), hasWord('=priced')],
      ['another price', item({ price_cents: 700 }), has({ priceCents: 700 })],
      ['ask me', item({ price_cents: null }), has({ priceCents: null })],
      ['a slab', item(SLAB), hasWord('g:10')],
      ['another grade', item({ grade: '9' }), hasWord('g:9')],
      ['another grader', item({ grader: 'SGC' }), hasWord('g:sgc')],
      ['a serial number', item({ serial: '7/99' }), hasWord('s:/99')],
      ['reserved', item({ sale_state: 'reserved' }), hasWord('s:7/99')],
      ['given back', item({ sale_state: 'available' }), hasWord('s:7/99')],
      ['sold', item({ sale_state: 'sold' }), undefined],
      ['refunded', item({ sale_state: 'refunded' }), undefined],
      ['for sale again', item({ sale_state: 'available' }), hasWord('trout')],
      ['another card', item({ card_id: ohtani }), hasWord('ohtani')],
      ['the card corrected', card(textsOf({ player: 'Aaron Judge' })), hasWord('judge')],
      ['another season', card({ year: '2018-19' }), has({ year: 2018 })],
      ['another sport', card({ sport: 'cricket' }), hasWord('=cricket')],
      ['more extra words', card({ extra_words: 2 }), has({ extraWords: 2 })],
      ['an autograph', card({ is_autograph: true }), hasWord('is:auto')],
      ['a rookie card', card({ is_rookie: true }), hasWord('is:rookie')],
      ['raw again', item({ grader: null, grade: null, cert_number: null }), hasWord('is:raw')],
      [
        'a box',
        item({ card_id: null, serial: null, sealed_product_id: box }),
        hasWord('is:sealed'),
      ],
      [
        'the box corrected',
        () => update('sealed_products', [box], boxTexts({ name: 'Mosaic' })),
        hasWord('mosaic'),
      ],
      [
        'another seller',
        async () => item({ seller_id: await addSeller() })(),
        hasWord('=basketball'),
      ],
      ['another box', item({ sealed_product_id: otherBox }), hasWord('select')],
      ['another date', item({ first_listed_at: new Date(0) }), hasWord('=basketball')],
      ['taken down', item({ visibility: 'private' }), undefined],
      ['published again', item({ visibility: 'teaser' }), hasWord('=teaser')],
      ['deleted', () => pool.query('delete from app.items where id = $1', [itemId]), undefined],
    ];
    for (const [step, change, expected] of steps) {
      await change();
      expect([step, await listingOf(itemId)]).toEqual([step, expected]);
      expect([step, await findWrongListings(database)]).toEqual([step, []]);
    }
  });
});

describe('many changes', () => {
  /** The same numbers each time, so that a mistake can be found again. */
  const random = (seed: number) => () => {
    seed = (seed * 48_271) % 2_147_483_647;
    return seed / 2_147_483_647;
  };

  /** Few cards and many items, so that the changes meet. Each change is a transaction like one of the API. */
  async function startWorld(next: () => number) {
    const several = <T>(count: number, make: (index: number) => Promise<T>) =>
      Promise.all(Array.from({ length: count }, (_, index) => make(index)));
    const pick = <T>(list: readonly T[]): T => {
      const one = list[Math.floor(next() * list.length)];
      if (one === undefined) throw new Error('Nothing to pick from');
      return one;
    };
    const some = (list: string[], count: number) => [
      ...new Set(Array.from({ length: count }, () => pick(list))),
    ];
    const sellers = await several(3, addSeller);
    const cards = await several(8, () => addCard());
    const boxes = await several(2, () => addBox());
    const newItem = () => ({ seller_id: pick(sellers), card_id: pick(cards) });
    const items = await several(40, () => insert('items', newItem()));

    const players = ['Mike Trout', 'Shohei Ohtani', 'Ronald Acuña Jr.', 'Ichiro'];
    const texts = () => textsOf({ player: pick(players), year: pick(['2011', '2023-24']) });
    /** Gives those that it found. An item that is being added is not there yet, and it is a moment later. */
    const lockItems = async (client: Client, ids: string[]) => {
      const { rows } = await client.query<{ id: string }>(
        'select id from app.items where id = any ($1) order by id for update',
        [ids],
      );
      return rows.map(({ id }) => id);
    };

    const changes: Record<string, (client: Client) => Promise<unknown>> = {
      visibility: async (client) => {
        const ids = await lockItems(client, some(items, 15));
        const visibility = pick(['private', 'private', 'teaser', 'next_show', 'live', 'live']);
        await update('items', ids, { visibility }, client);
      },
      sale: async (client) => {
        const ids = await lockItems(client, some(items, 4));
        const state = pick(['available', 'available', 'reserved', 'completed']);
        await update('items', ids, { sale_state: state }, client);
      },
      terms: (client) =>
        update('items', [pick(items)], { price_cents: pick([null, 100]), serial: null }, client),
      otherCard: (client) =>
        update('items', [pick(items)], { card_id: pick(cards), sealed_product_id: null }, client),
      toBox: (client) =>
        update(
          'items',
          [pick(items)],
          { card_id: null, serial: null, sealed_product_id: pick(boxes) },
          client,
        ),
      added: async (client) => {
        items.push(await insert('items', newItem(), client));
      },
      deleted: (client) => client.query('delete from app.items where id = $1', [pick(items)]),
      // The form of an item can correct its card, and then it changes the item too.
      correction: async (client) => {
        const itemId = pick(items);
        const { rows } = await client.query<{ card_id: string | null }>(
          'select card_id from app.items where id = $1 for update',
          [itemId],
        );
        const cardId = rows[0]?.card_id;
        if (!cardId) return;
        await client.query('select from app.cards where id = $1 for update', [cardId]);
        await update('cards', [cardId], texts(), client);
        await update('items', [itemId], { price_cents: pick([300, 400]) }, client);
      },
      boxCorrection: (client) =>
        update(
          'sealed_products',
          [pick(boxes)],
          boxTexts({ name: pick(['Prizm', 'Mosaic']) }),
          client,
        ),
      // One checklist after the other. It takes all cards first, and then changes each one once in the order
      // of the file.
      checklist: async (client) => {
        await client.query('select pg_advisory_xact_lock(5203377145019264)');
        const ids = some(cards, 5);
        await client.query(
          'select from app.cards where id = any ($1) order by identity_key for no key update',
          [ids],
        );
        for (const id of ids.slice(2)) await update('cards', [id], texts(), client);
        await update('cards', ids.slice(0, 2), { is_rookie: pick([true, false]) }, client);
      },
    };
    const change = async () => {
      const kind = pick(Object.keys(changes));
      const client = await pool.connect();
      try {
        await client.query('begin');
        await changes[kind]?.(client);
        await client.query('commit');
        return [];
      } catch (error) {
        await client.query('rollback');
        return [kind, error];
      } finally {
        client.release();
      }
    };
    return { change };
  }

  it(
    'leave every listing right when they come one after the other',
    { timeout: 60_000 },
    async () => {
      const { change } = await startWorld(random(7));
      for (let round = 0; round < 250; round += 1) {
        expect(await change()).toEqual([]);
        expect(await findWrongListings(database)).toEqual([]);
      }
    },
  );

  it('never show a wrong listing when they come at the same moment, and none fails', async () => {
    const { change } = await startWorld(random(8));
    const failures: unknown[] = [];
    let left = 1_000;
    const work = async () => {
      while (left > 0 && failures.length === 0) {
        left -= 1;
        failures.push(...(await change()));
      }
    };
    let looks = 0;
    const watch = async () => {
      for (; left > 0 && failures.length === 0; looks += 1) {
        failures.push(...(await findWrongListings(database)));
      }
    };
    await Promise.all([watch(), ...Array.from({ length: 12 }, work)]);
    expect(failures).toEqual([]);
    expect(looks).toBeGreaterThan(10);
    expect(await findWrongListings(database)).toEqual([]);
  });
});

it('has sample data of any size, the same each time and with right listings', async () => {
  const size = { sellers: 100, cards: 300, boxes: 10, listings: 400, privateItems: 80, shows: 10 };
  const [first, second] = await Promise.all(
    [1, 2].map(async () => {
      const sample = await createTestDatabase(inject('databaseServerUrl'));
      await addSampleData(sample.config, { ...size, boothsPerShow: 7 });
      const [counts] = await sample.query(`select
        (select count(*)::int from app.users where email like '%@example.com') as sellers,
        (select count(*)::int from app.cards) as cards,
        (select count(*)::int from app.sealed_products) as boxes,
        (select count(*)::int from app.listings) as listings,
        (select count(*)::int from app.items where visibility = 'private') as "privateItems",
        (select count(*)::int from app.shows where jsonb_array_length(days) > 0) as shows`);
      expect(counts).toEqual(size);
      expect(await sample.query('select from app.public_booths where is_next')).not.toEqual([]);
      expect(await findWrongListings(sample)).toEqual([]);
      for (const grader of GRADERS) {
        const slabs = await sample.query('select cert_number from app.items where grader = $1', [
          grader,
        ]);
        const numbers = slabs.map((slab) => String(slab['cert_number']));
        expect(numbers.length).toBeGreaterThan(5);
        expect(numbers.map((number) => cleanCertNumber(grader, number))).toEqual(numbers);
        expect(numbers.filter((number) => number.startsWith('0'))).toEqual([]); // real old slabs
      }
      const rows = await sample.query(
        'select item_id, words::text, price_cents from app.listings order by item_id',
      );
      await sample.drop();
      return rows;
    }),
  );
  expect(first).toEqual(second);
});
