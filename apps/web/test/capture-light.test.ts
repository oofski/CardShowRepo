import { expect, it } from 'vitest';

import { lightWarning, NOT_MENDED, whereIsLight } from '../src/screens/capture/photo-text.ts';

it('says in plain words where a light covers the card', () => {
  const at = (...places: [x: number, y: number][]) =>
    whereIsLight(places.map(([x, y]) => ({ x, y })));
  expect(at([0.5, 0.5])).toBe('in the middle');
  expect(at([0.1, 0.5])).toBe('at the left');
  expect(at([0.5, 0.9])).toBe('at the bottom');
  expect(at([0.8, 0.1])).toBe('at the top right');
  // The phone and a lamp of the room. More places than two nobody wants to read, and none twice.
  expect(at([0.47, 0.51], [0.08, 0.6])).toBe('in the middle and at the left');
  expect(at([0.5, 0.5], [0.6, 0.4], [0.1, 0.1], [0.9, 0.9])).toBe(
    'in the middle and at the top left',
  );
});

it('has a sentence for each way in which a second photo cannot help', () => {
  for (const text of Object.values(NOT_MENDED)) expect(text).toMatch(/^[A-Z].*\.$/);
});

it('says one thing about the light of a photo, and nothing when it is good or not known', () => {
  const shadow = (shape: 'card' | 'slab') => lightWarning({ isDark: false, shadow: 'left' }, shape);
  expect(shadow('card')).toBe(
    'There is a shadow on the card. Turn so that the light falls on all of it.',
  );
  expect(shadow('slab')).toMatch(/^There is a shadow on the slab\./);
  // Whoever goes to a brighter place sees a shadow better, too.
  expect(lightWarning({ isDark: true, shadow: 'left' }, 'card')).toBe(
    'The photo is too dark. Go to a brighter place.',
  );
  for (const light of ['none', 'lightened'] as const) {
    expect(lightWarning({ isDark: false, shadow: light }, 'card')).toBeUndefined();
  }
  expect(lightWarning(undefined, 'card')).toBeUndefined();
});
