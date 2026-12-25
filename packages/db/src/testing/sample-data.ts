import { createHash } from 'node:crypto';

import type { DatabaseConfig } from '@app/config';
import {
  BOX_TYPES,
  boxWords,
  cardIdentityKey,
  cardWords,
  cleanCertNumber,
  countExtraWords,
  type Grader,
  GRADERS,
  GRADES,
} from '@app/domain';
import { Client } from 'pg';

import {
  CITIES,
  FIRST_NAMES,
  INSERTS,
  LAST_NAMES,
  NUMBER_PREFIXES,
  PARALLELS,
  SAMPLE_SPORTS,
  SHOP_NAMES,
  VARIATIONS,
} from './sample-words.ts';

export interface SampleSize {
  sellers: number;
  cards: number;
  boxes: number;
  /** Published and not sold. */
  listings: number;
  privateItems: number;
  shows: number;
  boothsPerShow: number;
}

type Row = Record<string, unknown>;
const DAY = 24 * 60 * 60 * 1000;

/**
 * Fills a migrated database with made-up data. The same size gives the same rows, except that all times
 * count from today, because a show that is over cannot be seen. Nothing has a photo.
 *
 * A few sellers have much of the inventory and popular cards are listed more often, as in reality. One seller
 * in a hundred is suspended, and a third of the cards was typed in by sellers.
 */
export async function addSampleData(
  { url, tls }: Pick<DatabaseConfig, 'url' | 'tls'>,
  size: SampleSize,
): Promise<void> {
  const client = new Client({ connectionString: url, ssl: tls, application_name: 'sample data' });
  await client.connect();
  try {
    await client.query('begin');
    // Building an index once is much faster than adding 100,000 rows to it one after the other.
    const { rows: indexes } = await client.query<{ name: string; definition: string }>(
      `select indexname as name, indexdef as definition from pg_indexes
       where schemaname = 'app' and tablename in ('items', 'listings') and indexname not like '%_pkey'`,
    );
    for (const { name } of indexes) await client.query(`drop index app.${name}`);
    for (const [table, make] of Object.entries(makeRows(size))) {
      await insertRows(client, table, make());
      // Without it Postgres takes the table for an empty one, and reads all of it for each foreign key.
      await client.query(`analyze app.${table}`);
    }
    for (const { definition } of indexes) await client.query(definition);
    await client.query('commit');
    // As a database that has been running for a while. A search reads much less then.
    await client.query('vacuum analyze app.cards, app.items, app.listings');
  } finally {
    await client.end();
  }
}

/** With the triggers, so the listings are made as they always are. */
async function insertRows(client: Client, table: string, rows: Row[]): Promise<void> {
  const columns = Object.keys(rows[0] ?? {}).join(', ');
  for (let at = 0; at < rows.length; at += 5_000) {
    await client.query(
      `insert into app.${table} (${columns})
       select ${columns} from json_populate_recordset(null::app.${table}, $1)`,
      [JSON.stringify(rows.slice(at, at + 5_000))],
    );
  }
}

/** The rows of each table, in an order in which the foreign keys fit. */
function makeRows(size: SampleSize): Record<string, () => Row[]> {
  const today = Math.floor(Date.now() / DAY) * DAY;
  const daysFromToday = (days: number) => new Date(today + days * DAY).toISOString();

  let state = 1;
  const random = () => {
    state = (state * 48_271) % 2_147_483_647;
    return state / 2_147_483_647;
  };
  const isOneIn = (count: number) => random() * count < 1;
  /** A place in a list. With a higher slope the first ones come more often. */
  const place = (length: number, slope = 1) => Math.floor(random() ** slope * length);
  const pick = <T>(list: readonly T[], slope?: number): T => {
    const one = list[place(list.length, slope)];
    if (one === undefined) throw new Error('A list for the sample data is empty');
    return one;
  };
  const each = (count: number, make: (index: number) => Row) =>
    Array.from({ length: count }, (_, index) => make(index));

  function makeCards(): Row[] {
    const cards = new Map<string, Row>();
    while (cards.size < size.cards) {
      const { sport, hasSeasons, players, releases } = pick(SAMPLE_SPORTS, 1.5);
      const [brand, setName] = pick(releases, 1.5);
      const card = {
        sport,
        brand,
        year: yearText(2025 - place(70, 2.5), hasSeasons),
        setName,
        insertName: pick(INSERTS),
        cardNumber: `${isOneIn(3) ? pick(NUMBER_PREFIXES) : ''}${1 + place(700)}`,
        variation: pick(VARIATIONS),
        parallel: pick(PARALLELS),
        player: isOneIn(2) ? pick(players, 1.8) : `${pick(FIRST_NAMES)} ${pick(LAST_NAMES)}`,
      };
      const key = cardIdentityKey(card);
      if (cards.has(key)) continue;
      const { setName: set_name, insertName: insert_name, cardNumber: card_number, ...rest } = card;
      cards.set(key, {
        ...rest,
        set_name,
        insert_name,
        card_number,
        id: idOf('card', cards.size),
        identity_key: key,
        search_words: cardWords(card),
        extra_words: countExtraWords(card),
        // null = nobody has said.
        is_autograph: card.insertName.includes('Autographs') || null,
        is_rookie: card.insertName.includes('Rookie') || isOneIn(10) || null,
        source: isOneIn(3) ? 'seller' : 'sample list',
      });
    }
    return [...cards.values()];
  }

  const makeBox = (index: number): Row => {
    const { sport, hasSeasons, releases } = pick(SAMPLE_SPORTS, 1.5);
    const [brand, name] = pick(releases, 1.5);
    const year = yearText(2015 + (index % 10), hasSeasons);
    const boxType = pick(BOX_TYPES, 1.5);
    return {
      id: idOf('box', index),
      sport,
      brand,
      year,
      name,
      box_type: boxType,
      search_words: boxWords({ sport, brand, year, name, boxType }),
      source: 'sample list',
    };
  };

  const makeItem = (index: number): Row => {
    const isBox = size.boxes > 0 && isOneIn(30);
    const isSlab = !isBox && random() < 0.55;
    const grader = pick(GRADERS, 2);
    const run = pick([5, 10, 25, 50, 75, 99, 150, 199, 299, 499]);
    const age = place(200 * 24 * 60, 1.5) / 24 / 60;
    const isListed = index < size.listings;
    return {
      id: idOf('item', index),
      seller_id: idOf('seller', place(size.sellers, 2.2)),
      card_id: isBox ? null : idOf('card', place(size.cards, 1.5)),
      sealed_product_id: isBox ? idOf('box', place(size.boxes)) : null,
      serial: !isBox && isOneIn(5) ? `${1 + place(run)}/${run}` : null,
      grader: isSlab ? grader : null,
      grade: isSlab ? pick(GRADES[grader].slice(0, 12), 2) : null,
      cert_number: isSlab ? certNumber(grader, index) : null,
      price_cents: isOneIn(8) ? null : makePrice(),
      visibility: isListed
        ? pick(['live', 'live', 'live', 'live', 'next_show', 'teaser'])
        : 'private',
      ships: random() < 0.6,
      created_at: daysFromToday(-age),
      first_listed_at: isListed ? daysFromToday(-age) : null,
    };
  };
  /** Many cards for some dollars, and few for thousands. It has nothing to do with the card. */
  const makePrice = () => {
    const normal = Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
    return Math.max(1, Math.round(Math.exp(3.4 + 1.5 * normal))) * 100;
  };

  /** One show every five days. A fifth of them is over. */
  const makeShow = (index: number): Row => {
    const { city, region, timeZone } = pick(CITIES);
    const first = (index - Math.floor(size.shows / 5)) * 5;
    const days = Array.from({ length: 1 + place(3) }, (_, day) => ({
      opensAt: daysFromToday(first + day + 16 / 24),
      closesAt: daysFromToday(first + day + 23 / 24),
    }));
    return {
      id: idOf('show', index),
      name: `Sample Card Show ${city} ${index + 1}`,
      venue: `Sample Hall ${index + 1}`,
      city,
      region,
      time_zone: timeZone,
      days,
      starts_at: days[0]?.opensAt,
      ends_at: days.at(-1)?.closesAt,
      cancelled_at: index % 10 === 9 ? daysFromToday(0) : null,
    };
  };
  const makeBooths = (_: unknown, show: number): Row[] => {
    const first = place(size.sellers);
    return each(Math.min(size.boothsPerShow, size.sellers), (index) => {
      const table_number = isOneIn(10) ? null : String(index + 1);
      const status = pick(['confirmed', 'claimed', 'invited', 'refused'], 3);
      return {
        show_id: idOf('show', show),
        seller_id: idOf('seller', (first + index) % size.sellers),
        table_number,
        status,
        show_agrees: status !== 'claimed',
      };
    });
  };

  return {
    users: () =>
      each(size.sellers, (index) => ({
        id: idOf('user', index),
        email: `sample${index + 1}@example.com`,
        handle: `sample_${index + 1}`,
        display_name: `${pick(SHOP_NAMES)} Cards ${index + 1}`,
        verification_level: 2,
        status: index % 100 === 99 ? 'suspended' : 'active',
        age_confirmed: 18,
        age_confirmed_at: daysFromToday(-300),
      })),
    seller_accounts: () =>
      each(size.sellers, (index) => ({
        id: idOf('seller', index),
        owner_user_id: idOf('user', index),
        plan: 'seller',
      })),
    seller_members: () =>
      each(size.sellers, (index) => ({
        seller_id: idOf('seller', index),
        user_id: idOf('user', index),
        role: 'owner',
      })),
    cards: makeCards,
    sealed_products: () => each(size.boxes, makeBox),
    items: () => each(size.listings + size.privateItems, makeItem),
    shows: () => each(size.shows, makeShow),
    booths: () => Array.from({ length: size.shows }).flatMap(makeBooths),
  };
}

/** 2023, or 2023-24. */
const yearText = (year: number, isSeason: boolean) =>
  isSeason ? `${year}-${String((year + 1) % 100).padStart(2, '0')}` : String(year);

/** In the form of each grader, but far above the numbers that they have reached as far as we know. */
const certNumber = (grader: Grader, index: number) =>
  cleanCertNumber(grader, CERT_STARTS[grader] + String(index).padStart(7, '0'));
const CERT_STARTS: Record<Grader, string> = {
  PSA: '99',
  BGS: '999',
  SGC: '999',
  CGC: '999',
  TAG: 'Z',
};

/** Looks like a random UUID, and is the same each time. */
function idOf(kind: string, index: number): string {
  const hash = createHash('md5').update(`${kind} ${index}`).digest('hex');
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20)}`;
}
