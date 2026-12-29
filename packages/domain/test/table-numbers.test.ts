import { describe, expect, it } from 'vitest';

import { cleanTableNumber, compareTables, tablesClash, tablesIn } from '../src/index.ts';

const clash = (a: string | null, b: string | null) => tablesClash(tablesIn(a), tablesIn(b));

describe('a table number that a person typed', () => {
  it.each([
    ['214', '214'],
    [' Table 214 ', '214'],
    ['Booth #14', '14'],
    ['No. 14', '14'],
    ['Booth214', '214'],
    ['no5', '5'],
    ['Table: 214', '214'],
    ['Table-214', '214'],
    ['Table #: 214.', '214'],
    // The app says "booth", and shows say one or the other.
    ['Booth 214', '214'],
    ['booth #214', '214'],
    ['BOOTH No. 214', '214'],
    ['Tables 214-216', '214-216'],
    ['Booths 214 - 216', '214-216'],
    ['Booth A12, Booth A13', 'A12, A13'],
    ['Booth number 214', '214'], // the label of the field
    ['Table numbers 214-216', '214-216'],
    ['Booth 12-a', '12-A'],
    ['Booths 12-A, 12-B', '12-A, 12-B'],
    ['214\u200b', '214'], // looks like 214 to everyone
    ['a12', 'A12'],
    ['b-14', 'B-14'],
    ['12a', '12A'],
    ['214 \u2013 216', '214-216'],
    ['A12 - A14', 'A12-A14'],
    ['214#-216#', '214-216'],
    ['#537 #533', '537, 533'],
    ['533,537', '533, 537'],
    ['1264, 1265, 1266, 1267', '1264, 1265, 1266, 1267'],
    ['Booths 14 & 15', '14, 15'],
    ['14 and 15', '14, 15'],
    ['14/15', '14, 15'],
    ['\uff12\uff11\uff14', '214'], // wide digits of a Japanese keyboard
    // Words stay as they are: what they mean only the show knows.
    ['Lobby', 'Lobby'],
    ['North 5', 'North 5'],
    ['Booth North 5', 'Booth North 5'],
    ['Hall  2,  Table 14', 'Hall 2, Table 14'],
    ['2.14', '2.14'],
    ['2:14', '2:14'],
  ])('%j is %j', (typed, clean) => {
    expect(cleanTableNumber(typed)).toBe(clean);
    expect(cleanTableNumber(clean)).toBe(clean);
  });

  it.each(['', '  ', '#', 'Table', 'Booth no.', ', &'])('%j says nothing', (typed) => {
    expect(cleanTableNumber(typed)).toBeUndefined();
  });
});

describe('two table numbers', () => {
  it.each([
    ['214', '214'],
    ['214-216', '215'],
    ['214-216', '216-220'],
    ['533, 537', '537'],
    ['537, 533', '530-534'],
    ['A12-A14', 'A13'],
    ['A12-14', 'A13'],
    ['B-14', 'B14'],
    ['014', '14'],
    ['1-99999', '500'],
    ['Lobby', 'LOBBY'],
    ['Hall 2, Table 14', 'Hall 2, booth 14'], // the same place, whatever its seller calls it
    ['Table North 5', 'Booth North 5'],
    ['North 5', 'Booth North 5'],
    ['north 5', 'Table no. #North 5'],
    ['Lobby', 'Booth Lobby'],
    ['12-A', 'Booth 12-A'],
    ['12-A', '12A'],
    ['12-B', 'Booths 12-A, 12-B'],
    ['214', 'Booth number 214'],
  ])('%s and %s clash', (a, b) => {
    expect([clash(a, b), clash(b, a)]).toEqual([true, true]);
  });

  it.each([
    ['214', '21'],
    ['214-216', '217'],
    ['533, 537', '535'],
    ['A12-A14', '13'],
    ['A12-A14', 'B13'],
    ['12A', '12B'],
    ['12-A', '12'],
    ['Booth North 5', '5'],
    ['Tabletop 5', 'Top 5'],
    ['216-214', '215'], // not a range, so nobody knows what it means
    ['Lobby', '14'],
    ['Hall 2, Table 14', 'Hall 2, Table 15'],
    ['Hall 2, Table 14', '14'],
    ['214', null],
    [null, null],
  ])('%s and %s do not', (a, b) => {
    expect([clash(a, b), clash(b, a)]).toEqual([false, false]);
  });

  it('are sorted as people read them, and unknown ones come last', () => {
    const sorted = ['3', '22', '214', '214-216', '1000', 'A2', 'A12', 'Lobby'];
    sorted.push('North 5', 'Booth North 6', 'North 12');
    const all = [...sorted, null, null];
    expect(all.toReversed().sort(compareTables)).toEqual(all);
  });
});
