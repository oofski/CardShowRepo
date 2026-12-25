import { expect, it } from 'vitest';

import { cleanUpc, printedUpc } from '../src/index.ts';

// 2024 Topps Series 1, hobby box
const PRINTED = '887521124350';

it.each([
  PRINTED,
  `0${PRINTED}`,
  `00${PRINTED}`,
  '8 87521 12435 0',
  `(01)00${PRINTED}`,
  `0100${PRINTED}`,
])('reads %j, one of the forms that scanners give', (text) => {
  expect(cleanUpc(text)).toBe(`00${PRINTED}`);
});

it.each([
  ['a box of Upper Deck', '053334147002'],
  ['a tin from Europe', '5053307065437'],
  ['a case', '10887521124357'],
])('accepts and prints %s', (_, text) => {
  const code = cleanUpc(text);
  expect(code).toHaveLength(14);
  expect(printedUpc(code ?? '')).toBe(text);
});

it.each(['887521124351', '88752112435', '8.87521E+11', '000000000000', '142911085', 'abc', ''])(
  'refuses %j',
  (text) => {
    expect(cleanUpc(text)).toBeUndefined();
  },
);
