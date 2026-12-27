import { expect, it } from 'vitest';

import { hintFor } from '../src/capture/hints.ts';
import { type Key, typeKey } from '../src/capture/pad.ts';
import { readMoney } from '../src/text/money.ts';

const type = (keys: string) =>
  Array.from(keys, (key) => (key === '<' ? 'back' : key) as Key).reduce(typeKey, '');

it.each([
  ['420', '420', 42_000],
  ['0', '0', 0],
  ['05', '5', 500],
  ['12.5', '12.5', 1_250],
  ['12.505', '12.50', 1_250],
  ['1.2.3', '1.23', 123],
  ['.5', '0.5', 50],
  ['42<<', '', null],
  ['12.<', '12', 1_200],
  ['123456789', '1234567', 123_456_700],
])('the keys %s give %s', (keys, text, cents) => {
  expect(type(keys)).toBe(text);
  expect(readMoney(type(keys))).toBe(cents);
});

it('says one thing at a time, the most important first', () => {
  const good = { hasSlab: true, glare: 0, sharpness: 0.3 };
  const bad = { hasSlab: true, glare: 0.2, sharpness: 0.01 };
  expect(hintFor({ ...bad, hasSlab: false }).text).toBe('Fit the slab into the frame.');
  expect(hintFor(bad).text).toBe('Light is on the label. Tilt the slab a little.');
  expect(hintFor({ ...good, sharpness: 0.05 }).text).toBe('Hold still.');
  expect(hintFor(good)).toEqual({ text: 'Good. Take the photo.', isGood: true });
});
