import { describe, expect, it } from 'vitest';

import {
  type CardIdentity,
  cardIdentityKey,
  cleanCardNumber,
  cleanMakerCode,
  cleanSerial,
  cleanSetName,
  cleanYear,
  isSamePlayer,
} from '../src/index.ts';

const OHTANI: CardIdentity = {
  sport: 'baseball',
  brand: 'Topps',
  year: '2026',
  setName: 'Chrome',
  insertName: '',
  cardNumber: '1',
  variation: '',
  parallel: '',
  player: 'Shohei Ohtani',
};
const keyOf = (change: Partial<CardIdentity>) => cardIdentityKey({ ...OHTANI, ...change });
const numberKey = (text: string) => keyOf({ cardNumber: cleanCardNumber(text) });

describe('a year', () => {
  it.each([
    ['2024', '2024'],
    [' 2023-24 ', '2023-24'],
    ['2024/25', '2024-25'],
    ['2018-2019', '2018-19'],
    ['2018–19', '2018-19'],
    ['1999-00', '1999-00'],
    ['1999-2000', '1999-00'],
    ['1909-11', '1909-11'], // T206
  ])('%j is %s', (text, year) => {
    expect(cleanYear(text)).toBe(year);
  });

  it.each(['23-24', "'86", '2024-24', '2024-23', '2016-2024', '1999-2100', '1700', '', 'n/a'])(
    '%j is refused, not guessed',
    (text) => {
      expect(cleanYear(text)).toBeUndefined();
    },
  );
});

describe('a card number', () => {
  it.each([
    [['BCP-12', 'bcp 12', '#BCP12', 'BCP–12']],
    [['C121', 'C-121', 'c121']],
    [['52R-1', '52r-1', '52R1']],
    [['150', '#150', 'No. 150', ' 150 ']],
  ])('is the same in %j', (spellings) => {
    expect(new Set(spellings.map(numberKey)).size).toBe(1);
  });

  it.each([
    [['89B-21', '89B2-1']], // Bichette and Ohtani in 2024 Topps
    [['1-11', '11-1', '111']],
    [['58A', '58B', '58']],
    [['AS-03', 'AS-3']],
    [['U91-3', 'U91-31']],
  ])('is different in %j', (numbers) => {
    expect(new Set(numbers.map(numberKey)).size).toBe(numbers.length);
  });

  it('can be missing', () => {
    for (const text of ['NNO', '', ' ', 'N/A', '#']) expect(cleanCardNumber(text)).toBe('');
    expect(cleanCardNumber('0')).toBe('0');
  });
});

describe('one card', () => {
  it.each<[string, Partial<CardIdentity>, Partial<CardIdentity>]>([
    [
      '"and" and plurals',
      { parallel: 'Red White and Blue Refractor' },
      { parallel: 'Red, White & Blue Refractors' },
    ],
    ['dashes', { parallel: 'X-Fractor' }, { parallel: 'Xfractor' }],
    ['capitals', { parallel: 'SuperFractor' }, { parallel: 'superfractor' }],
    ['trademarks', { brand: 'TOPPS®' }, {}],
    ['the word base', { insertName: 'Base Set', variation: 'Base', parallel: 'Base Cards' }, {}],
    ['plurals of fractors', { parallel: 'SuperFractors' }, { parallel: 'Superfractor' }],
    ['a season written as one year', { year: '2018' }, { year: '2018-19' }],
    [
      'accents, without a number',
      { cardNumber: '', player: 'Luka Dončić' },
      { cardNumber: '', player: 'luka doncic' },
    ],
  ])('keeps its key with another spelling: %s', (_, a, b) => {
    expect(keyOf(a)).toBe(keyOf(b));
  });

  it('is never joined with a different one', () => {
    const different: Partial<CardIdentity>[] = [
      {},
      { sport: 'football' }, // 2026 Topps #AK-1 is Giannis and Ashton Jeanty
      { insertName: 'Class of 2026 Cooperstown Calls', cardNumber: 'CC-1' },
      { insertName: 'Class of 2025 Cooperstown Calls', cardNumber: 'CC-1' },
      { variation: 'Image Variation' },
      { variation: 'Image Variation', parallel: 'Gold Refractor' },
      { variation: 'Super Short Print' },
      { parallel: 'Refractor' },
      { parallel: 'Gold' },
      { parallel: 'Gold Refractor' },
      { parallel: 'Gold Wave Refractor' },
      { parallel: 'Gold RayWave Refractor' },
      { parallel: 'Gold X-Fractor' },
      { parallel: 'Printing Plate Cyan' },
      { parallel: 'Printing Plate Black' },
      { parallel: 'Pink Foil' },
      { parallel: 'Pink Holo Foil' },
      { cardNumber: '', player: 'Chase Utley' },
      { cardNumber: '', player: 'Nick Kurtz' },
    ];
    expect(new Set(different.map(keyOf)).size).toBe(different.length);
  });

  it('cannot hide a separator in a name', () => {
    expect(keyOf({ setName: 'Chrome|', insertName: 'x' })).toBe(keyOf({ insertName: 'x' }));
  });

  it('notices another player with the same number', () => {
    expect(isSamePlayer(OHTANI, { player: 'SHOHEI  OHTANI' })).toBe(true);
    expect(isSamePlayer({ player: 'Ken Griffey Jr.' }, { player: 'Ken Griffey Sr.' })).toBe(false);
    expect(isSamePlayer(OHTANI, { player: 'Ohtani, Shohei' })).toBe(true);
    expect(isSamePlayer({ player: 'Ken Griffey, Jr.' }, { player: 'Ken Griffey Jr.' })).toBe(true);
    const both = { player: 'Mike Trout / Shohei Ohtani' };
    expect(isSamePlayer(both, { player: 'Mike Trout, Shohei Ohtani' })).toBe(true);
    expect(isSamePlayer({ player: 'Griffey, Jr.' }, { player: 'Jr. Griffey' })).toBe(false);
  });

  it.each([
    ['2020 Panini Prizm', '2020', 'Panini', 'Prizm'],
    ['2019-20 Panini Prizm', '2019-20', 'Panini', 'Prizm'],
    ['Topps Update', '2011', 'topps', 'Update'],
    ['1989 Upper Deck', '1989', 'Upper Deck', 'Upper Deck'],
    ['1952 Topps', '1952', 'Topps', 'Topps'],
    ['Topps', '1952', 'Topps', 'Topps'],
    ['2020\u00a0Panini\u00a0Prizm', '2020', 'Panini', 'Prizm'],
    ['2020 - Panini Prizm', '2020', 'Panini', 'Prizm'],
    ['Upper  Deck Series 1', '2023', 'Upperdeck', 'Series 1'],
    ['O-Pee-Chee Platinum', '2023', 'O Pee Chee', 'Platinum'],
    ["Bowman's Best", '2023', 'Bowman', "Bowman's Best"],
    ['1987 Topps', '2022', 'Topps', '1987 Topps'], // a design from another year is another set
    ['Prizm', '2020', 'Panini', 'Prizm'],
  ])('has one name for the set %j', (setName, year, brand, name) => {
    expect(cleanSetName(setName, year, brand)).toBe(name);
  });
});

describe('a serial number', () => {
  it.each([
    ['12/99', '12/99'],
    ['012/099', '12/99'],
    ['#12/99', '12/99'],
    ['1 of 1', '1/1'],
    ['One of One', '1/1'],
    ['/99', '/99'],
    ['#/99', '/99'],
    ['1,234/2,026', '1234/2026'],
    ['-5/0', '-5/0'], // Topps FrozenFractor
  ])('%j is %s', (text, serial) => {
    expect(cleanSerial(text)).toBe(serial);
  });

  it.each(['100/99', '0/99', '-6/0', '5/0', '-1/5', '/0', '12', '12/', 'Dec-99', '12/99/1', ''])(
    '%j is refused',
    (text) => {
      expect(cleanSerial(text)).toBeUndefined();
    },
  );
});

it('reads the code that Topps prints on the back', () => {
  for (const text of ['CODE#CMP071029', 'cmp 071029'])
    expect(cleanMakerCode(text)).toBe('CMP071029');
  for (const text of ['029', '36211356', 'CMP07102', 'CMP0710299']) {
    expect(cleanMakerCode(text)).toBeUndefined();
  }
});
