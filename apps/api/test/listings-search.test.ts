import { businessConfig } from '@app/config';
import { items, sealedProducts, users } from '@app/db';
import { boxWords } from '@app/domain';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';

import { type ListingFilter, rememberKnownWords } from '../src/listing-search.ts';
import { DAY, startTestApi, type TestApi } from './test-api.ts';

// Small, so that a few listings are enough for every way that a search can take.
Object.assign(businessConfig.search, { countUpTo: 25, walk: 40 });

interface Page {
  listings: { id: string }[];
  total: { count: number; isMore: boolean };
  corrections: { typed: string; used: string[] }[];
  next: string | null;
}
type Filter = Partial<ListingFilter>;
const ID = '00000000-0000-4000-8000-000000000000';

const ask = (api: TestApi, filter: Filter) => {
  const values = Object.entries(filter).map(([key, value]) => [key, String(value)]);
  return api.call(undefined, 'GET', `/v1/listings?${new URLSearchParams(values).toString()}`);
};
const search = async (api: TestApi, filter: Filter) => {
  const response = await ask(api, filter);
  expect(response.statusCode).toBe(200);
  return response.json<Page>();
};
const writeCursor = (text: string) => Buffer.from(text).toString('base64url');
const readCursor = (cursor: string | null) => Buffer.from(cursor ?? '', 'base64url').toString();

type CardValues = NonNullable<Parameters<TestApi['addCard']>[0]>;
type ItemValues = NonNullable<Parameters<TestApi['addItem']>[1]>;

describe('a search', () => {
  let api: TestApi;
  /** The name of each listing by its id. */
  const names = new Map<string, string>();
  const namesFor = async (filter: Filter) =>
    (await search(api, filter)).listings.map((one) => names.get(one.id));

  /** Each one is published a day after the one before. */
  const LISTINGS: Record<string, [CardValues, ItemValues?]> = {
    ohtani: [
      { year: '2018', setName: 'Update', cardNumber: 'US1', isRookie: true },
      { grader: 'PSA', grade: '10', certNumber: '1', priceCents: 90_000 },
    ],
    ohtaniAuto: [
      { year: '2023', insertName: 'Chrome Autographs', cardNumber: 'CPA-SO', isAutograph: true },
      { priceCents: 60_000 },
    ],
    trout: [
      {
        year: '2011',
        setName: 'Update',
        cardNumber: 'US175',
        player: 'Mike Trout',
        isRookie: true,
      },
      { grader: 'PSA', grade: '9', certNumber: '2', priceCents: 80_000 },
    ],
    acuna: [
      { year: '2022', setName: 'Update', cardNumber: 'US-175', player: 'Ronald Acuña Jr.' },
      { priceCents: 700 },
    ],
    wembySilver: [
      {
        sport: 'basketball',
        brand: 'Panini',
        year: '2023-24',
        setName: 'Prizm',
        cardNumber: '136',
        parallel: 'Silver Prizm',
        player: 'Victor Wembanyama',
        isRookie: true,
      },
      { grader: 'PSA', grade: '10', certNumber: '3' },
    ],
    wembyHoops: [
      {
        sport: 'basketball',
        brand: 'Panini',
        year: '2023-24',
        setName: 'Hoops',
        player: 'Victor Wembanyama',
      },
      { visibility: 'teaser', priceCents: 100 },
    ],
    jokic: [
      {
        sport: 'basketball',
        brand: 'Panini',
        year: '2015-16',
        setName: 'Prizm',
        cardNumber: '335',
        player: 'Nikola Jokić',
      },
      { priceCents: 7_500 },
    ],
    mbappe: [
      {
        sport: 'soccer',
        brand: 'Panini',
        year: '2018',
        setName: 'Prizm World Cup',
        cardNumber: '80',
        player: 'Kylian Mbappé',
      },
      { visibility: 'next_show' },
    ],
    lemieux: [
      {
        sport: 'hockey',
        brand: 'O-Pee-Chee',
        year: '1985-86',
        setName: 'O-Pee-Chee',
        cardNumber: '9',
        player: 'Mario Lemieux',
      },
      { priceCents: 30_000, ships: true },
    ],
    judgeGold: [
      { year: '2017', cardNumber: '169', parallel: 'Gold Refractor', player: 'Aaron Judge' },
      { serial: '12/50', priceCents: 50_000 },
    ],
    judgeGoldWave: [
      { year: '2017', cardNumber: '169', parallel: 'Gold Wave Refractor', player: 'Aaron Judge' },
      { serial: '7/50', priceCents: 40_000 },
    ],
    pan: [
      { brand: 'Fleer', year: '1999', setName: 'Ultra', player: 'Andy Pan' },
      { priceCents: 100 },
    ],
  };

  beforeAll(async () => {
    api = await startTestApi(inject('databaseServerUrl'));
    const owner = await api.addPerson({}, { verificationLevel: 2, handle: 'cards_and_more' });
    const sellerId = await api.addSeller(owner);
    const start = Date.now() - 60 * DAY;
    for (const [name, [card, item]] of Object.entries(LISTINGS)) {
      const cardId = await api.addCard(card);
      const firstListedAt = new Date(start + names.size * DAY);
      names.set(
        await api.addItem(sellerId, { cardId, visibility: 'live', firstListedAt, ...item }),
        name,
      );
    }
    const box = {
      sport: 'baseball',
      brand: 'Topps',
      year: '2024',
      name: 'Chrome',
      boxType: 'blaster',
    } as const;
    const [saved] = await api.db
      .insert(sealedProducts)
      .values({ ...box, searchWords: boxWords(box), source: 'test' })
      .returning({ id: sealedProducts.id });
    const firstListedAt = new Date(start + names.size * DAY);
    const boxId = await api.addItem(sellerId, {
      cardId: null,
      sealedProductId: saved?.id ?? null,
      visibility: 'live',
      firstListedAt,
    });
    names.set(boxId, 'box');
    await api.addItem(sellerId, { cardId: await api.addCard({ player: 'Private Zebrowski' }) });
  });
  afterAll(() => api.close());

  it.each<[Filter, string[]]>([
    [{ sport: 'baseball', graded: 'true', sort: 'price_high' }, ['ohtani', 'trout']],
    [{ q: 'ohtani' }, ['ohtani', 'ohtaniAuto']],
    [
      { q: 'topps', sort: 'price_low' },
      ['acuna', 'judgeGoldWave', 'judgeGold', 'ohtaniAuto', 'trout', 'ohtani', 'box'],
    ],
    [{ q: 'topps chrome refractor', sort: 'newest' }, ['judgeGoldWave', 'judgeGold']],
    [{ q: 'wembanyama prizm silver psa 10' }, ['wembySilver']],
    [{ q: 'us175' }, ['acuna', 'trout']],
    [{ q: '#US-175' }, ['acuna', 'trout']],
    [{ q: '2011 update trout' }, ['trout']],
    [{ q: 'wemb' }, ['wembyHoops', 'wembySilver']],
    [{ q: 'acuna' }, ['acuna']],
    [{ q: 'ACUÑA' }, ['acuna']],
    [{ q: 'jokic' }, ['jokic']],
    [{ q: 'mbappe' }, ['mbappe']],
    [{ q: 'zzzzqq' }, []],
    [{ q: 'lemieux', ships: 'true', priced: 'true', sort: 'price_low' }, ['lemieux']],
    [
      { q: 'topps', seller: 'cards_and_more', graded: 'true', sort: 'price_low' },
      ['trout', 'ohtani'],
    ],
    [{ q: 'topps', seller: 'somebody_else' }, []],
    [
      { minPriceCents: 5_000, maxPriceCents: 50_000, minYear: 2015, maxYear: 2020, sort: 'newest' },
      ['judgeGoldWave', 'judgeGold', 'jokic'],
    ],
    [{ minPriceCents: 50_000, maxPriceCents: 50_000 }, ['judgeGold']],
    [{ maxYear: 1985 }, ['lemieux']],
    [{ q: 'a' }, []],
    [
      {
        q: '2018 Topps Update Series Baseball Shohei Ohtani Rookie Card RC #US1 Los Angeles Angels PSA 10 GEM MINT Japanese Superstar',
      },
      [],
    ],
    [{ autograph: 'true', sort: 'newest' }, ['ohtaniAuto']],
    [{ rookie: 'true', sort: 'price_high' }, ['ohtani', 'trout', 'wembySilver']],
    [{ q: 'judge -wave' }, ['judgeGold']],
    [{ q: 'blaster box' }, ['box']],
    [{ priced: 'true', sport: 'basketball' }, ['jokic']],
    [{ priced: 'true', sort: 'price_low', limit: 2 }, ['pan', 'acuna']],
    [{ q: '...', sport: 'soccer' }, ['mbappe']], // says nothing, so everything fits
  ])('for %j finds %j', async (filter, expected) => {
    expect(await namesFor(filter)).toEqual(expected);
  });

  it('shows what fits best first, then what has the fewest words that nobody asked for', async () => {
    expect(await namesFor({ q: 'gold refractor' })).toEqual(['judgeGold', 'judgeGoldWave']);
    expect(await namesFor({ q: 'gold refractor', sort: 'newest' })).toEqual([
      'judgeGoldWave',
      'judgeGold',
    ]);
    expect((await namesFor({ q: 'pan' }))[0]).toBe('pan'); // before Panini, although it is older
  });

  it('corrects a word that nobody has, and says so', async () => {
    const page = await search(api, { q: 'wembenyama prizm' });
    expect(page.listings.map((one) => names.get(one.id))).toEqual(['wembySilver']);
    expect(page).toMatchObject({
      total: { count: 1, isMore: false },
      corrections: [{ typed: 'wembenyama', used: ['wembanyama'] }],
    });
    expect((await search(api, { q: 'acunna' })).corrections).toEqual([
      { typed: 'acunna', used: ['acuna'] },
    ]);
    expect((await search(api, { q: 'jokic' })).corrections).toEqual([]);
  });

  it('keeps the correction on the next page', async () => {
    const first = await search(api, { q: 'wembenyama', limit: 1 });
    const second = await search(api, { q: 'wembenyama', limit: 1, after: first.next ?? '' });
    expect([...first.listings, ...second.listings].map((one) => names.get(one.id))).toEqual([
      'wembyHoops',
      'wembySilver',
    ]);
    expect(second).toMatchObject({
      corrections: first.corrections,
      total: { count: 2 },
      next: null,
    });
  });

  it.each<Filter>([
    { q: 'wembenyama', sport: 'hockey' }, // found nothing after the correction either
    { q: 'zebrowsky' }, // only a private item has a name like this
    { q: 'zzzzqq' },
  ])('has no correction for %j', async (filter) => {
    expect(await search(api, filter)).toEqual({
      listings: [],
      total: { count: 0, isMore: false },
      corrections: [],
      next: null,
    });
  });

  it('refuses a cursor that it did not write for this order', async () => {
    const id = [...names.keys()][0] ?? '';
    const cursors: Record<string, string> = {};
    for (const sort of ['recommended', 'newest', 'price_low', 'price_high'] as const) {
      const { next } = await search(api, { sort, limit: 1 });
      expect(readCursor(next)).toMatch(new RegExp(`^${sort}\\|-?\\d+\\|[0-9a-f-]{36}$`));
      cursors[sort] = next ?? '';
    }
    const wrong: Filter[] = [
      { after: cursors['newest'] },
      { after: cursors['recommended'], q: 'topps' },
      { after: (await search(api, { q: 'topps', limit: 1 })).next ?? '' },
      ...[
        '',
        'x',
        'newest',
        `newest||${id}`,
        `newest|1.5|${id}`,
        `newest|1|2|${id}`,
        `newest|${'9'.repeat(17)}|${id}`,
        'newest|1|1',
        `newest|1|${id}|`,
        `newest|1|${id}'`,
      ].map((text) => ({ sort: 'newest' as const, after: writeCursor(text) })),
    ];
    for (const filter of wrong) {
      const response = await ask(api, filter);
      expect([
        response.statusCode,
        response.json<{ error: { details: unknown } }>().error.details,
      ]).toEqual([400, [{ path: '/after', issue: 'not_a_cursor' }]]);
    }
    // A number that no price has is still a place in the order.
    expect(
      await namesFor({
        sort: 'price_low',
        after: writeCursor(`price_low|${'9'.repeat(16)}|${id}`),
      }),
    ).toEqual([]);
  });

  it.each([
    'color=red',
    'q=a&q=b',
    `q=${'a'.repeat(201)}`,
    'graded=false',
    'graded=',
    'sport=chess',
    'limit=0',
    'limit=101',
    'minPriceCents=-1',
    'minPriceCents=1.5',
    'minPriceCents=',
    'maxPriceCents=%20',
    'maxPriceCents=1000000001',
    'minYear=20',
    'seller=No%20one',
    'showId=1',
    'sort=cost',
    `cardId=${ID}&grader=PSA`,
    `cardId=${ID}&grade=9`,
    `cardId=${ID}&grader=PSA&grade=11`,
    `cardId=${ID}&grader=PSA&grade=9%00`,
    `cardId=${ID}&grader=PSA&grade=9&raw=true`,
    `cardId=${ID}&raw=false`,
    'grader=PSA&grade=9',
    'raw=true',
    'raw=true&seller=somebody_else',
    `sealedProductId=${ID}&raw=true`,
    'cardId=1',
  ])('refuses ?%s', async (query) => {
    expect((await api.call(undefined, 'GET', `/v1/listings?${query}`)).statusCode).toBe(400);
  });

  it('takes any text', async () => {
    const texts = [
      "'",
      "''",
      '\\',
      "a\\' | b",
      '!!',
      ':*',
      "'=live'",
      '=live',
      '=priced',
      'g:10',
      '\u0000',
      '%00',
      '(',
      '&|!',
      '\ud800',
      '-',
      '- -',
      '-ohtani',
      '💥',
      'ß'.repeat(200),
      `${'9'.repeat(150)}/${'9'.repeat(40)}`,
      'a b c d e f g h i j k l m n o p q r s t u v w x y z',
    ];
    for (const q of texts) await search(api, { q });
    expect(await namesFor({ q: "'=live'" })).toEqual([]);
  });
});

describe('every page together', () => {
  let api: TestApi;
  beforeAll(async () => {
    api = await startTestApi(inject('databaseServerUrl'));
  });
  afterAll(() => api.close());

  // The same numbers each time, so that a failure can be repeated.
  let seed = 7;
  const random = (below: number) => {
    seed = (Math.imul(seed, 48_271) >>> 0) % 2_147_483_647;
    return seed % below;
  };
  const pick = <T>(list: readonly T[]): T => {
    const one = list[random(list.length)];
    if (one === undefined) throw new Error('an empty list');
    return one;
  };

  /** A text, and what it means for the real tables. The second says which of these fit better. */
  const TEXTS: Record<string, [fits: string, fitsBetter?: string]> = {
    topps: [`brand = 'Topps'`],
    pan: [`brand = 'Panini' or player ~* '\\mpan'`, `player ~* '\\mpan\\M'`],
    'gold refractor': [`parallel like 'Gold%Refractor'`],
    rookie: [`is_rookie or insert_name like 'Rookie%'`, 'is_rookie'],
    'chrome trout': [`set_name = 'Chrome' and player = 'Mike Trout'`],
    'psa 10': [`grader = 'PSA' and grade = '10'`],
    '/99': [`serial like '%/99'`],
    '-topps': [`brand <> 'Topps'`],
    'trout panini -gold': [
      `player = 'Mike Trout' and brand = 'Panini' and parallel not like 'Gold%'`,
    ],
    tropps: [`brand = 'Topps'`],
  };

  it('have what a plain query over the real tables finds, in the right order', async () => {
    const cardIds: string[] = [];
    for (let i = 0; i < 60; i += 1) {
      cardIds.push(
        await api.addCard({
          sport: pick(['baseball', 'baseball', 'football']),
          brand: pick(['Topps', 'Topps', 'Panini', 'Bowman']),
          year: pick(['1999', '2011', '2018', '2023-24']),
          setName: pick(['Chrome', 'Update', 'Select']),
          insertName: pick(['', '', 'Rookie Ticket']),
          parallel: pick(['', '', 'Gold', 'Refractor', 'Gold Refractor', 'Gold Wave Refractor']),
          player: pick(['Shohei Ohtani', 'Mike Trout', 'Mike Trout', 'Andy Pan', 'Panfilo Cruz']),
          isAutograph: pick([true, false, null]),
          isRookie: pick([true, false, null]),
        }),
      );
    }
    const now = Date.now();
    const inDays = (start: number, end: number) => ({
      startsAt: new Date(now + start * DAY),
      endsAt: new Date(now + end * DAY),
    });
    const showIds = [
      await api.addShow(inDays(-1, 1)),
      await api.addShow(inDays(5, 7)),
      await api.addShow(inDays(6, 8)),
      await api.addShow(inDays(-9, -8)),
    ];
    const handles: string[] = [];
    for (let i = 0; i < 9; i += 1) {
      const owner = await api.addPerson({}, { verificationLevel: i % 3 === 0 ? 1 : 2 });
      const sellerId = await api.addSeller(owner);
      handles.push(owner.handle);
      for (const showId of showIds)
        if (random(2) === 0)
          await api.addBooth(showId, sellerId, {
            status: pick(['claimed', 'confirmed', 'invited']),
          });
      await api.db.insert(items).values(
        Array.from({ length: 60 }, () => ({
          sellerId,
          cardId: pick(cardIds),
          serial: pick([null, null, '5/99', '/99', '1/10']),
          priceCents: pick([null, 100, 100, 2_500, 9_900, 50_000]),
          visibility: pick(['private', 'live', 'live', 'live', 'next_show', 'teaser'] as const),
          saleState: pick([
            'available',
            'available',
            'available',
            'reserved',
            'completed',
          ] as const),
          ships: pick([true, false]),
          firstListedAt: new Date(now - random(4) * 5 * DAY), // often the same time
          ...pick([
            {},
            { grader: 'PSA', grade: '10', certNumber: '1' },
            { grader: 'PSA', grade: '9', certNumber: '2' },
            { grader: 'PSA', grade: '9 OC', certNumber: '3' },
          ] as const),
        })),
      );
      if (i === 8)
        await api.db.update(users).set({ status: 'suspended' }).where(eq(users.id, owner.id));
    }
    const boothRows = await api.database.query('select id from app.booths');
    const boothIds = boothRows.map((row) => String(row['id']));

    const maybe = <T>(value: T, oneIn = 4) => (random(oneIn) === 0 ? value : undefined);
    const makeFilter = (): Filter => {
      const cardId = maybe(pick(cardIds));
      const copy = pick([{}, { grader: 'PSA', grade: '9' }, { raw: 'true' }] as const);
      const filter: Filter = {
        cardId,
        ...(cardId !== undefined && copy),
        q: random(3) === 0 ? undefined : pick(Object.keys(TEXTS)),
        sport: maybe(pick(['baseball', 'football', 'hockey'] as const)),
        graded: maybe('true'),
        autograph: maybe('true', 6),
        rookie: maybe('true', 6),
        ships: maybe('true'),
        priced: maybe('true'),
        minPriceCents: maybe(pick([0, 100, 101, 9_900])),
        maxPriceCents: maybe(pick([100, 9_900, 1_000_000])),
        minYear: maybe(pick([1999, 2000, 2018]), 6),
        maxYear: maybe(pick([1999, 2011, 2023]), 6),
        seller: maybe(pick(handles), 6),
        showId: maybe(pick(showIds), 6),
        boothId: maybe(pick(boothIds), 8),
        sort: pick(['recommended', 'recommended', 'newest', 'price_low', 'price_high']),
        limit: pick([7, 20, 100]),
      };
      return Object.fromEntries(Object.entries(filter).filter(([, value]) => value !== undefined));
    };

    /** The rules as directly as possible. It knows nothing of app.listings. */
    async function findPlainly(filter: Filter): Promise<string[]> {
      const { q, sort, seller, showId, boothId } = filter;
      const price = `case when visibility = 'teaser' then null else price_cents end`;
      const [fits, fitsBetter = 'true'] = TEXTS[q ?? ''] ?? ['true'];
      const place = [showId && `s.id = '${showId}'`, boothId && `b.id = '${boothId}'`].filter(
        Boolean,
      );
      const where = [
        `visibility <> 'private' and sale_state in ('available', 'reserved') and status = 'active'`,
        fits,
        filter.cardId && `c.id = '${filter.cardId}'`,
        filter.grade && `grader = '${filter.grader}' and grade = '${filter.grade}'`,
        filter.raw && 'grader is null',
        filter.sport && `sport = '${filter.sport}'`,
        filter.graded && 'grader is not null',
        filter.autograph && 'is_autograph',
        filter.rookie && 'is_rookie',
        filter.ships && `visibility = 'live' and ships and verification_level >= 2`,
        filter.priced && `${price} is not null`,
        filter.minPriceCents !== undefined && `${price} >= ${filter.minPriceCents}`,
        filter.maxPriceCents !== undefined && `${price} <= ${filter.maxPriceCents}`,
        filter.minYear && `left(year, 4)::int >= ${filter.minYear}`,
        filter.maxYear && `left(year, 4)::int <= ${filter.maxYear}`,
        seller && `handle = '${seller}'`,
        place.length > 0 &&
          `exists (
            select from app.booths b join app.shows s on s.id = b.show_id
            where b.seller_id = i.seller_id and ${place.join(' and ')}
              and b.status in ('claimed', 'confirmed') and s.ends_at > now()
              and (i.visibility <> 'next_show' or not exists (
                select from app.booths o join app.shows e on e.id = o.show_id
                where o.seller_id = i.seller_id and o.status in ('claimed', 'confirmed')
                  and e.ends_at > now() and e.ends_at <= s.starts_at)))`,
      ];
      const recommended = `first_listed_at
        + case visibility when 'live' then interval '14 days' when 'next_show' then interval '7 days' else interval '0' end
        + case when ${price} is null then interval '0' else interval '7 days' end desc, i.id desc`;
      const orders = {
        recommended:
          q === undefined || q.startsWith('-')
            ? recommended
            : `(${fitsBetter}) is true desc, extra_words, ${recommended}`,
        newest: 'first_listed_at desc, i.id desc',
        price_low: `${price} asc nulls last, i.id asc`,
        price_high: `${price} desc nulls last, i.id desc`,
      };
      const rows = await api.database.query(`
        select i.id from app.items i join app.cards c on c.id = i.card_id
        join app.seller_accounts a on a.id = i.seller_id join app.users u on u.id = a.owner_user_id
        where ${where
          .filter(Boolean)
          .map((one) => `(${one})`)
          .join(' and ')} order by ${orders[sort ?? 'recommended']}`);
      return rows.map((row) => String(row['id']));
    }

    const seen = { nothing: 0, many: 0, corrected: 0, ofOneCard: 0 };
    for (let round = 0; round < 150; round += 1) {
      const filter = makeFilter();
      const expected = await findPlainly(filter);
      const isCorrected = filter.q === 'tropps' && expected.length > 0;
      const found: string[] = [];
      for (let after: string | null = ''; after !== null;) {
        const page = await search(api, after === '' ? filter : { ...filter, after });
        found.push(...page.listings.map((one) => one.id));
        expect({ filter, ...page.total }).toEqual({
          filter,
          count: Math.min(expected.length, 25),
          isMore: expected.length > 25,
        });
        expect(page.corrections).toEqual(isCorrected ? [{ typed: 'tropps', used: ['topps'] }] : []);
        after = page.next;
      }
      expect({ filter, found }).toEqual({ filter, found: expected });
      if (expected.length === 0) seen.nothing += 1;
      if (expected.length > 25) seen.many += 1;
      if (isCorrected) seen.corrected += 1;
      if (filter.cardId !== undefined && expected.length > 0) seen.ofOneCard += 1;
    }
    // Otherwise this test says little.
    expect(Math.min(...Object.values(seen))).toBeGreaterThan(4);
  });
});

describe('the known words', () => {
  let api: TestApi;
  beforeAll(async () => {
    api = await startTestApi(inject('databaseServerUrl'));
    for (const [player, status] of [
      ['Live Player', 'active'],
      ['Suspended Person', 'suspended'],
    ] as const) {
      const owner = await api.addPerson({}, { status });
      const cardId = await api.addCard({ player });
      const slab = { grader: 'PSA', grade: '10', certNumber: '84512277' } as const;
      const sellerId = await api.addSeller(owner);
      await api.addItem(sellerId, {
        cardId,
        visibility: 'live',
        priceCents: 100,
        serial: '1/10',
        ...slab,
      });
      await api.addItem(sellerId, { cardId: await api.addCard({ player: 'Private Someone' }) });
    }
  });
  afterAll(() => {
    vi.useRealTimers();
    return api.close();
  });

  it('are plain words of what is public, loaded once for all who ask, and again some minutes later', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const execute = vi.spyOn(api.db, 'execute');
    const knownWords = rememberKnownWords(api.db);
    const [words] = await Promise.all([knownWords(), knownWords(), knownWords()]);
    expect([...(words ?? [])].sort((a, b) => (a < b ? -1 : 1))).toEqual([
      'baseball',
      'chrome',
      'live',
      'player',
      'topps',
    ]);
    expect(execute).toHaveBeenCalledTimes(1);

    vi.setSystemTime(Date.now() + businessConfig.search.knownWordsMinutes * 60_000);
    await knownWords();
    expect(execute).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + 1);
    await knownWords();
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it('are asked for again after an error', async () => {
    const execute = vi.spyOn(api.db, 'execute').mockRejectedValueOnce(new Error('no connection'));
    const knownWords = rememberKnownWords(api.db);
    await expect(knownWords()).rejects.toThrow('no connection');
    expect(await knownWords()).toContain('player');
    execute.mockRestore();
  });
});
