import { describe, expect, it } from 'vitest';

import {
  cardWords,
  type Copy,
  copyWords,
  type Grader,
  GRADERS,
  GRADES,
  boxWords,
  readSearch,
  type SearchableCard,
  toBetterTsQuery,
  toTsQuery,
} from '../src/index.ts';
import { fits, HOSTILE, isBetter } from './search-in-memory.ts';

/** The words of one copy of a card. */
function listing(change: Partial<SearchableCard & Copy>): string[] {
  const card: SearchableCard & Copy = {
    sport: 'baseball',
    brand: 'Topps',
    year: '2022',
    setName: 'Chrome',
    insertName: '',
    cardNumber: '',
    variation: '',
    parallel: '',
    player: 'Aaron Judge',
    isAutograph: null,
    isRookie: null,
    serial: null,
    grader: null,
    grade: null,
    ...change,
  };
  return [...cardWords(card), ...copyWords(card)];
}
const slab = (grader: Grader, grade: string) => listing({ grader, grade });
const finds = (typed: string, words: string[]) => fits(readSearch(typed), words);

describe('a grade', () => {
  it('finds itself, and never another number or grader', () => {
    const slabs = GRADERS.flatMap((grader) => GRADES[grader].map((grade) => ({ grader, grade })));
    for (const { grader, grade } of slabs) {
      const found = slabs.filter((one) => finds(`${grader} ${grade}`, slab(one.grader, one.grade)));
      expect(found).toContainEqual({ grader, grade });
      const numberOf = (text: string) => text.split(' ')[0];
      expect(new Set(found.map((one) => `${one.grader} ${numberOf(one.grade)}`))).toEqual(
        new Set([`${grader} ${numberOf(grade)}`]),
      );
    }
  });

  it.each([
    ['PSA 9 MINT', 'PSA', '9'], // the end of many titles
    ['PSA 8 NM-MT (OC)', 'PSA', '8 OC'],
    ['sgc 8 nm/mt', 'SGC', '8'],
    ['psa ex-mt 6', 'PSA', '6'],
    ['PSA 10.', 'PSA', '10'],
    ['GEM MT 10 PSA', 'PSA', '10'],
    ['bgs 10', 'BGS', '10 Pristine'],
    ['pristine 10 bgs', 'BGS', '10 Pristine'],
    ['beckett black label', 'BGS', '10 Black Label'],
    ['cgc gem mint', 'CGC', '9.5 Gem Mint'],
    ['9.5', 'CGC', '9.5'],
    ['tag', 'TAG', '9'],
  ] as const)('%j finds %s %s', (typed, grader, grade) => {
    expect(finds(typed, slab(grader, grade))).toBe(true);
  });

  it.each([
    ['cgc 9.5 gem mint', 'CGC', '9.5'], // worth less than a Gem Mint
    ['bgs 10 pristine', 'BGS', '10 Black Label'],
    ['psa pristine 10', 'PSA', '10'], // PSA has no such grade
    ['psa 9 oc', 'PSA', '9'],
    ['psa 100', 'PSA', '10'],
    ['judge black', 'BGS', '10 Black Label'], // asks for a parallel
    ['10', 'PSA', '10'], // the number of a card
  ] as const)('%j does not find %s %s', (typed, grader, grade) => {
    expect(finds(typed, slab(grader, grade))).toBe(false);
  });
});

describe('numbers next to each other', () => {
  const judge5 = listing({ cardNumber: '5', grader: 'PSA', grade: '10' });
  const luka = listing({
    player: 'Luka Dončić',
    year: '2018-19',
    cardNumber: '280',
    serial: '7/10',
  });

  it.each<[string, string[]]>([
    ['judge 5 psa 10', judge5],
    ['psa 10 judge 5', judge5],
    ['luka 280 2018-19', luka],
    ['luka 2018-19 280', luka],
    ['luka 7/10 #280', luka],
    ['doncic 18-19', luka],
    ['wemby rc 136', listing({ player: 'Victor Wembanyama', cardNumber: '136', isRookie: true })],
    ['t206 1909-11', listing({ year: '1909-11', setName: 'T206' })],
    ["'99-00", listing({ year: '1999-00' })],
    ['#us 175', listing({ cardNumber: 'US175' })],
    ['series-2', listing({ setName: 'Series 2' })],
    ['1987 topps', listing({ year: '2022', insertName: '1987 Topps' })],
  ])('%j finds the card', (typed, words) => {
    expect(finds(typed, words)).toBe(true);
  });

  it.each<[string, string[]]>([
    ['judge 10 psa 5', judge5],
    ['judge #10', judge5],
    ['2019 luka', luka],
    ['#7/10', judge5],
    ['1-11', listing({ cardNumber: '111' })],
    ['psa 9.8', listing({ cardNumber: '8', grader: 'PSA', grade: '9' })],
  ])('%j does not find it', (typed, words) => {
    expect(finds(typed, words)).toBe(false);
  });
});

describe('a serial number', () => {
  const one = listing({ serial: '1/99' });
  it.each<[string, string[], boolean]>([
    ["#'d /99", one, true],
    ['numbered to 99', one, true],
    ['01/99', one, true],
    ['1 of 99', one, true],
    ['judge/99', one, true],
    ['/9', one, false],
    ['2/99', one, false],
    ['1/1', one, false],
    ['100/99', one, false],
    ['1/1', listing({ serial: '1/1' }), true],
    ['one of one', listing({ serial: '/1' }), true],
    ['99', one, false],
    ['12/15', listing({ year: '2012' }), false], // not a season
  ])('%j for %j', (typed, words, isFound) => {
    expect(finds(typed, words)).toBe(isFound);
  });
});

describe('a word with two meanings', () => {
  it.each<[string, string[]]>([
    ['josh beckett', listing({ player: 'Josh Beckett' })],
    ['josh beckett 10', listing({ player: 'Josh Beckett', cardNumber: '10' })],
    ['tag team', listing({ insertName: 'Tag Team' })],
    ['pristine', listing({ setName: 'Pristine' })],
    ['black label', listing({ parallel: 'Black Label' })],
    ['rc owens', listing({ player: 'R.C. Owens' })],
    ['junior caminero', listing({ player: 'Junior Caminero' })],
    ['short prints', listing({ variation: 'SP' })],
    ['sp', listing({ variation: 'Short Print' })],
    ['super short print', listing({ variation: 'SSP' })],
    ['facsimile autographs', listing({ insertName: 'Base Facsimile Autographs' })],
    ['constructor', listing({ player: 'Constructor' })], // a name that every object has
  ])('%j finds the name', (typed, words) => {
    expect(finds(typed, words)).toBe(true);
  });

  it('puts real rookies before the word Rookie', () => {
    const search = readSearch('judge rookies');
    const real = listing({ isRookie: true });
    const named = listing({ insertName: 'Super Rookies' });
    expect([real, named].map((words) => fits(search, words))).toEqual([true, true]);
    expect([real, named].map((words) => isBetter(search, words))).toEqual([true, false]);
  });

  it('knows that a box is a box, and boxing a sport', () => {
    const boxing = listing({ sport: 'boxing', player: 'Muhammad Ali' });
    expect(finds('box', boxing)).toBe(false);
    expect(finds('boxi', boxing)).toBe(true);
    const box = { sport: 'baseball', brand: 'Topps', year: '2024', name: 'Chrome' } as const;
    const blaster = boxWords({ ...box, boxType: 'blaster' });
    const typed = ['value box', 'blaster', 'sealed chrome', 'wax boxes', 'raw', 'hobby box'];
    expect(typed.filter((one) => finds(one, blaster))).toEqual(typed.slice(0, 4));
    expect(finds('hta', boxWords({ ...box, boxType: 'jumbo_box' }))).toBe(true);
  });
});

describe('the last word', () => {
  it.each([
    ['wan', true],
    ['judge wan', false],
    ['jean-l', true],
    ['jeanlu', true],
    ['wa', false],
    ['wan ', false], // the space says that it is finished
    ['wan luc', false],
  ])('may be unfinished from three letters on: %j', (typed, isFound) => {
    expect(finds(typed, listing({ player: 'Jean-Luc Wanderson' }))).toBe(isFound);
  });

  it('is never the beginning of a number, a grade or another fact', () => {
    const card = listing({ year: '2023-24', cardNumber: 'NNO175', isRookie: true });
    const words = [...card, ...copyWords({ serial: '10/50', grader: 'SGC', grade: '9' })];
    const typed = ['gra', 'grade', 'run', 'cop', 'nno', 'num', 'sgc1', '202', '17'];
    expect(typed.filter((one) => finds(one, words))).toEqual([]);
  });

  it('puts whole words before beginnings', () => {
    const search = readSearch('will');
    expect(isBetter(search, listing({ player: 'Will Smith' }))).toBe(true);
    expect(isBetter(search, listing({ player: 'Caleb Williams' }))).toBe(false);
    expect(toBetterTsQuery(search)).toBe("('will')");
    expect(toBetterTsQuery(readSearch('will 10'))).toBeUndefined();
  });
});

describe('a minus', () => {
  const judge = listing({ grader: 'PSA', grade: '9', isRookie: true });
  it.each([
    ['-psa', false],
    ['judge -psa10', true],
    ['judge -psa9', false],
    ['judge -rookies', false],
    ['judge -2022', false],
    ['judge -2023', true],
    ['judge -top', true], // only the whole word
    ['judge - psa', true], // only a dash
    ['chrome-judge', true],
    ['judge -the', true],
    ['judge –psa', false], // what a phone makes of it
  ])('%j finds a PSA 9: %s', (typed, isFound) => {
    expect(finds(typed, judge)).toBe(isFound);
  });
});

describe('any text', () => {
  it.each(['', ' ', 'the card of', '#', '-', '.', '\0', '❤️', '!?&|', '\ud800'])(
    '%j asks for nothing',
    (typed) => {
      expect(toTsQuery(readSearch(typed))).toBeUndefined();
    },
  );

  it('ignores what is not a word next to one', () => {
    const typed = ['𝐎𝐡𝐭𝐚𝐧𝐢', 'ohtani ❤️', '"ohtani"', 'ohtani\0', '*ohtani*', '\u200bohtani'];
    expect(typed.map((one) => readSearch(one).needs[0]?.anyOf)).toEqual(
      typed.map(() => ['ohtani']),
    );
  });

  it('looks at a limited number of words', () => {
    expect(readSearch('1 '.repeat(100)).needs).toHaveLength(20);
    expect(readSearch('-a '.repeat(60)).not).toHaveLength(20);
    const longest = Math.max(
      ...HOSTILE.flatMap((typed) => (toTsQuery(readSearch(typed)) ?? '').split(' ')).map(
        (word) => new TextEncoder().encode(word).length,
      ),
    );
    expect(longest).toBeLessThan(2_046);
  });

  it('is read quickly, also when it is made to be slow', () => {
    const more = ['gem mint ', 'psa mint ', '1/', 'a.b ', 'super short ', 'fractor-', 'が', 'a-'];
    const start = performance.now();
    for (const piece of more) listing({ player: piece.repeat(20_000 / piece.length) });
    for (const piece of [...HOSTILE, ...more]) {
      const long = piece.repeat(100_000 / (piece.length || 1));
      readSearch(long);
      readSearch(`${long}!`);
    }
    expect(performance.now() - start).toBeLessThan(10_000);
  });
});
