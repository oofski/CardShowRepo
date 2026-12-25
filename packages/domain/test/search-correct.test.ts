import { describe, expect, it } from 'vitest';

import { closeWords, correctSearch, readSearch, toTsQuery } from '../src/index.ts';

describe('the words that are close to one', () => {
  it.each([
    ['otani', 'ohtani'], // one letter missing
    ['ohtanni', 'ohtani'], // one too many
    ['ohtami', 'ohtani'],
    ['ohtnai', 'ohtani'], // swapped
    ['htoani', undefined], // two mistakes, and only 6 letters
    ['wmebanyana', 'wembanyama'], // swapped and wrong
    ['wambenyana', undefined], // three
    ['wit', undefined], // too short
    ['witz', undefined],
    ['b0wman', undefined], // never something with a digit
    ['2024a', undefined],
  ])('for %j is %j', (typed, meant) => {
    const words = ['ohtani', 'wembanyama', 'witt', 'bowman', '2024', '2024b', 'g:9.5', 'y:2024'];
    expect(closeWords(typed, words)).toEqual(meant === undefined ? [] : [meant]);
  });

  it('are only the nearest', () => {
    const words = ['andersen', 'anderson', 'andersson', 'sanderson'];
    expect(closeWords('andersom', words)).toEqual(['anderson']);
    expect(closeWords('anderton', words)).toEqual(['anderson']);
    expect(closeWords('jovik', ['jovic', 'jokic', 'novik'])).toEqual(['jovic', 'novik']);
  });
});

describe('a corrected search', () => {
  const WORDS = ['jokic', 'jovic', 'marsh', 'ohtani', 'marshall', 'prizm', 'is:auto', 'g:graded'];
  const correct = (typed: string) => correctSearch(readSearch(typed), WORDS);

  it('has the new word, and says which one it was', () => {
    const { needs } = correct('otani prizm');
    expect(needs[0]).toEqual({ anyOf: ['ohtani'], word: 'otani', isCorrected: true });
    expect(needs.map(({ isCorrected = false }) => isCorrected)).toEqual([true, false]);
    expect(toTsQuery(correct('otani 10'))).toBe(
      "('ohtani') & ('n:10' | '10' | 'y:1910' | 'y:2010')",
    );
  });

  it.each([
    'jovic', // one letter from Jokić, but a real player
    'marsha', // can still become Marshall
    'rookies', // asks for a field
    '20245',
    'gradet',
    'ruth',
    'yastrzemski', // nothing is close, so it stays and finds nothing
    'prizm -otani',
  ])('leaves %j as it is', (typed) => {
    expect(correct(typed)).toEqual(readSearch(typed));
  });
});
