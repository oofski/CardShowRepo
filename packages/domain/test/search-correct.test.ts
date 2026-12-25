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
    ['andxrsxn', 'anderson'], // two wrong, and 8 letters
    ['mxhomxs', undefined], // only 7
    ['isauto', undefined], // never a word that we made
    ['bowman', undefined], // b0wman has a digit
  ])('for %j is %j', (typed, meant) => {
    const words = 'ohtani wembanyama witt b0wman anderson mahomes 2024 2024b g:9.5 is:auto'.split(
      ' ',
    );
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
    expect(needs[0]).toEqual({ anyOf: ['ohtani'], word: 'otani', correctedTo: ['ohtani'] });
    expect(needs.map(({ correctedTo }) => correctedTo)).toEqual([['ohtani'], undefined]);
    expect(toTsQuery(correct('otani 10'))).toBe(
      "('ohtani') & ('n:10' | '10' | 'y:1910' | 'y:2010')",
    );
  });

  it.each([
    ['rookei', 'rookie'],
    ['autogrpah', 'autograph'], // never the name of a printed insert
    ['bekcett', 'beckett'],
    ['autentic', 'authentic'],
  ])('asks for the same with %j as with %j', (typed, meant) => {
    const [corrected] = correctSearch(readSearch(typed), [meant]).needs;
    expect(corrected).toEqual({ ...readSearch(meant).needs[0], word: typed, correctedTo: [meant] });
  });

  it('takes a shortened name for the whole one, when nobody has the short one', () => {
    const { needs } = correctSearch(readSearch('steph curry'), ['curry', 'stephen', 'stephon']);
    expect(needs[0]).toMatchObject({ word: 'steph', correctedTo: ['stephen', 'stephon'] });
    const known = correctSearch(readSearch('steph curry'), ['curry', 'steph', 'stephen']);
    expect(known.needs[0]?.correctedTo).toBeUndefined();
    const many = Array.from({ length: 11 }, (_, index) => `mar${'abcdefghijk'[index]}`);
    expect(correctSearch(readSearch('mar curry'), many).needs[0]?.correctedTo).toBeUndefined();
  });

  it('is a typing mistake too, although another word begins like it', () => {
    const { needs } = correctSearch(readSearch('stephan curry'), ['curry', 'stephen', 'stephanie']);
    expect(needs[0]?.correctedTo).toEqual(['stephanie', 'stephen']);
  });

  it('is only looked for in a few words, because each one takes time', () => {
    const { needs } = correct('jokik marhs otani prizn marshal rookei');
    const isCorrected = needs.map(({ correctedTo }) => correctedTo !== undefined);
    expect(isCorrected).toEqual([true, true, true, true, false, false]);
  });

  it('corrects each part of a word with a dash, and keeps the whole as it was', () => {
    const words = ['gilgeous', 'alexander'];
    const { needs } = correctSearch(readSearch('gilgeous-alexandr'), words);
    expect(needs.map(({ correctedTo }) => correctedTo)).toEqual([undefined, ['alexander']]);
    expect(needs[1]?.anyOf).toEqual(['n:gilgeousalexandr', 'gilgeousalexandr', 'alexander']);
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
