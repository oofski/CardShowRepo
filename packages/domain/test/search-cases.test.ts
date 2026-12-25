import { readFileSync } from 'node:fs';

// Not in package.json, because @app/db needs this package. Only tests may do this.
import { createEmptyTestDatabase, type TestDatabase } from '@app/db/testing';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import {
  type Copy,
  boxWords,
  cardWords,
  copyWords,
  correctSearch,
  countExtraWords,
  readSearch,
  type Search,
  type SearchableBox,
  type CardFacts,
  type CardIdentity,
  factWords,
  toBetterTsQuery,
  toTsQuery,
} from '../src/index.ts';
import { fits, HOSTILE, isBetter } from './search-in-memory.ts';

interface Case {
  query: string;
  mustFind: string[];
  mustNotFind: string[];
  /** The one that has to come first. */
  first?: string;
  why: string;
}
type Row = { key: string; boxName?: string } & Partial<
  CardIdentity & CardFacts & SearchableBox & Copy
>;

// We wrote both files ourselves, so the types hold.
const read = (name: string) =>
  JSON.parse(readFileSync(new URL(name, import.meta.url), 'utf8')) as unknown;
const CASES = read('search-cases.json') as Case[];
const EMPTY: CardIdentity & CardFacts & Copy = {
  sport: 'other',
  brand: '',
  year: '',
  setName: '',
  insertName: '',
  cardNumber: '',
  variation: '',
  parallel: '',
  player: '',
  isAutograph: null,
  isRookie: null,
  serial: null,
  grader: null,
  grade: null,
};
const LISTINGS = (read('search-listings.json') as Row[]).map((row) => {
  const card = { ...EMPTY, ...row };
  const { key, boxName = '', boxType } = row;
  if (boxType !== undefined) {
    const titles = [`${card.year} ${card.brand} ${boxName} ${boxType.replace('_', ' ')}`];
    return { key, titles, words: boxWords({ ...card, name: boxName, boxType }), extraWords: 0 };
  }
  const { year, brand, setName, insertName, cardNumber, variation, parallel, player } = card;
  const names = [insertName, variation, parallel].join(' ');
  const rookie = card.isRookie ? 'RC' : '';
  const slab = [card.grader, card.grade].join(' ');
  const run = card.serial?.replace(/^\d+/, '') ?? '';
  return {
    key,
    // Each number once next to each other one, because they can be read as one.
    titles: [
      `${year} ${brand} ${setName} ${names} #${cardNumber} ${player} ${rookie} ${card.serial ?? ''} ${slab}`,
      `${player} ${names} ${slab} ${card.serial ?? ''} ${brand} ${setName} ${slab} #${cardNumber} ${run}`,
      `${brand} ${setName} ${run} ${player} ${cardNumber} ${run} ${slab} ${year} ${run}`,
      `${brand} ${setName} ${slab} ${year} ${player} #${cardNumber} ${card.serial ?? ''}`,
    ],
    words: [...cardWords(card), ...factWords(card), ...copyWords(card)],
    extraWords: countExtraWords(card),
  };
});
const EVERY_WORD = [...new Set(LISTINGS.flatMap(({ words }) => words))];

function find(search: Search): string[] {
  return LISTINGS.filter((listing) => fits(search, listing.words))
    .toSorted(
      (a, b) =>
        Number(isBetter(search, b.words)) - Number(isBetter(search, a.words)) ||
        a.extraWords - b.extraWords,
    )
    .map(({ key }) => key);
}

/** What is wrong with the answer to a search. */
function problemsOf({ mustFind, mustNotFind, first }: Case, found: string[]): string[] {
  return [
    ...mustFind.filter((key) => !found.includes(key)).map((key) => `misses ${key}`),
    ...mustNotFind.filter((key) => found.includes(key)).map((key) => `finds ${key}`),
    ...(first !== undefined && found[0] !== first ? [`${found[0]} comes first`] : []),
  ];
}

describe('a search', () => {
  it.each(CASES)('$query: $why', (one) => {
    const search = correctSearch(readSearch(one.query), EVERY_WORD);
    expect(problemsOf(one, find(search))).toEqual([]);
  });

  it('needs the correction of typing mistakes in exactly five cases', () => {
    const failed = CASES.filter((one) => problemsOf(one, find(readSearch(one.query))).length > 0);
    expect(failed.map(({ query }) => query)).toEqual([
      'otani',
      'wembenyama prizm',
      'mahommes',
      'skeens',
      'prism wembanyama',
    ]);
  });

  it('finds each listing by its whole title, as pasted from another site', () => {
    const lost = LISTINGS.flatMap(({ key, titles }) =>
      titles.filter((title) => !find(readSearch(title)).includes(key)),
    );
    expect(lost).toEqual([]);
  });
});

describe('Postgres', () => {
  let database: TestDatabase;
  beforeAll(async () => {
    database = await createEmptyTestDatabase(inject('databaseServerUrl'));
    await database.query('create table listings (key text, words tsvector)');
    await add(LISTINGS);
  });
  afterAll(async () => {
    await database.drop();
  });

  async function add(listings: { key: string; words: string[] }[]): Promise<void> {
    await database.query(
      `insert into listings select one->>'key', array_to_tsvector(array(
         select jsonb_array_elements_text(one->'words')))
       from jsonb_array_elements($1) one`,
      [JSON.stringify(listings)],
    );
  }

  /** The keys that each search finds. */
  async function ask(queries: (string | undefined)[]): Promise<unknown[]> {
    const rows = await database.query(
      `select array(select key from listings where query is null or words @@ query::tsquery
         order by key collate "C") as keys
       from unnest($1::text[]) with ordinality as asked(query, place) order by place`,
      [queries],
    );
    return rows.map(({ keys }) => keys);
  }

  it('finds the same as these tests do in memory', async () => {
    const searches = CASES.map(({ query }) => correctSearch(readSearch(query), EVERY_WORD));
    const keysOf = (isFound: (search: Search, words: string[]) => boolean) =>
      searches.map((search) =>
        LISTINGS.filter(({ words }) => isFound(search, words))
          .map(({ key }) => key)
          .toSorted(),
      );
    expect(await ask(searches.map(toTsQuery))).toEqual(keysOf(fits));
    const better = searches.map((search) => {
      const both = [toTsQuery(search), toBetterTsQuery(search)].filter((one) => one !== undefined);
      return both.length === 0 ? undefined : both.join(' & ');
    });
    expect(await ask(better)).toEqual(
      keysOf((search, words) => fits(search, words) && isBetter(search, words)),
    );
  });

  it('reads every sign in a word as it is', async () => {
    const words = ["o'neal", "''", '\\', "\\'", 'a\\\\b', '&|!()<->:*', '"', '%', '大谷', "x':*"];
    await add(words.map((word) => ({ key: `sign ${word}`, words: [word] })));
    const searches = words.map((word) => ({ needs: [{ anyOf: [word] }], not: [] }));
    expect(await ask(searches.map(toTsQuery))).toEqual(words.map((word) => [`sign ${word}`]));
  });

  it('can read whatever someone types', async () => {
    const queries = HOSTILE.flatMap((text) => {
      const search = readSearch(text);
      return [toTsQuery(search), toBetterTsQuery(search)];
    });
    await expect(ask(queries)).resolves.toHaveLength(2 * HOSTILE.length);
  });
});
