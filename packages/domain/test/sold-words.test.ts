import { expect, it } from 'vitest';

import { SOLD_SITES, typedCompsWords } from '../src/index.ts';

const PSA_10 = { grader: 'PSA', grade: '10' } as const;

it.each([
  ['what somebody typed', '1986 Fleer Michael Jordan 57', '1986 Fleer Michael Jordan 57 PSA 10'],
  ['a minus, which would leave a word out', '-Jordan − – Fleer 86-87', 'Jordan Fleer 86-87 PSA 10'],
  ['quotes', `"Jordan" 'Air' “Fleer” ‘86’ O'Neal`, "Jordan Air' Fleer 86’ O'Neal PSA 10"],
  ['brackets and lists', '(Jordan, Pippen) [RC] {57} <a> *+@', 'Jordan Pippen RC 57 a PSA 10'],
  ['a word that stands there twice', 'Topps topps Chrome TOPPS', 'Topps Chrome PSA 10'],
  ['a number that stands there twice', 'Prizm 10 10', 'Prizm 10 10 PSA 10'],
  ['much room between the words', '  Prizm \t\n Silver  ', 'Prizm Silver PSA 10'],
  ['the grader too', 'Jordan psa', 'Jordan psa 10'],
])('takes typed words for a search: %s', (_, typed, words) => {
  expect(typedCompsWords(typed, PSA_10)).toBe(words);
});

it.each(['', '   ', '"" - ( )', '—'])(
  'has nothing to look for in %j, whatever the grade',
  (typed) => {
    expect(typedCompsWords(typed, PSA_10)).toBe('');
  },
);

it('leads to what was sold at eBay, and to the first page of Fanatics Collect', () => {
  const words = typedCompsWords('A & B #1 50% &LH_Sold=0 é', { grader: 'BGS', grade: '9.5' });
  const [ebay, fanatics, ...others] = SOLD_SITES.map(({ name, linkFor }) => ({
    name,
    ...linkFor(words),
  }));
  expect(ebay).toEqual({
    name: 'eBay',
    url: 'https://www.ebay.com/sch/i.html?_nkw=A+%26+B+%231+50%25+%26LH_Sold%3D0+%C3%A9+BGS+9.5&LH_Sold=1&LH_Complete=1',
    hasSearch: true,
  });
  expect(fanatics).toEqual({
    name: 'Fanatics Collect',
    url: 'https://sales-history.fanaticscollect.com/',
    hasSearch: false,
  });
  expect(others).toEqual([]);
});
