import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { Cut } from '../src/api/schema.ts';
import { formOf, placeOf } from '../src/parts/Cut.tsx';
import { Still, StillStyle } from '../src/public/Still.tsx';

// How a card stands on a page (D82): the form for each kind of photo, and the pages of the web server, which may not give an
// element a style of its own.

const SLAB: NonNullable<Cut> = {
  shape: 'slab',
  left: 0.08472,
  top: 0.05091,
  width: 0.83056,
  height: 0.89818,
  aspect: 0.60526,
  radius: 0.0368,
};
const CARD: NonNullable<Cut> = { ...SLAB, shape: 'card', aspect: 0.7136, radius: 0.00418 };
const WIDE: NonNullable<Cut> = { ...CARD, aspect: 1.40108 };

it('has a form for each kind of photo, also for an answer from before', () => {
  expect([SLAB, CARD, WIDE, null, undefined].map(formOf)).toEqual([
    'cut',
    'cut raw',
    'cut wide',
    'whole',
    'whole',
  ]);
});

describe('a page of the web server', () => {
  const photo = (cut: Cut) => ({ thumbnail: 'https://photos.example.com/t', cut });
  const cards = [
    { photo: photo(SLAB), number: '#1' },
    { photo: photo(CARD), number: '#2' },
    { photo: photo(SLAB), number: '#3' },
    { photo: photo(null), number: '#4' },
    { photo: null, number: '#136' },
    { photo: undefined, number: undefined },
  ];
  const html = renderToStaticMarkup(
    createElement(
      'div',
      null,
      createElement(StillStyle, { cards, nonce: 'the number' }),
      ...cards.map((card, key) => createElement(Still, { key, ...card })),
    ),
  );

  it('gives no element a style, and has one for all cards with the number of the page', () => {
    expect(html).not.toContain(' style=');
    expect(html.match(/<style nonce="the number">/g)).toHaveLength(1);
    const rules = /<style[^>]*>(.*?)<\/style>/.exec(html)?.[1] ?? '';
    expect(rules).toMatch(/^(?:\.[\w-]+\{(?:--[a-z]+:[\d.]+;?)+\})+$/);
    // Two slabs have the same place, so there are three: a slab, a card and a number with four letters.
    expect(rules.match(/\{/g)).toHaveLength(3);
    for (const value of Object.values(placeOf(CARD))) expect(rules).toContain(`:${value}`);
    expect(rules).toContain('--letters:4');
    // Each name in it belongs to a card on the page.
    for (const [, name = ''] of rules.matchAll(/\.([\w-]+)\{/g)) {
      expect(html).toMatch(new RegExp(`class="[^"]* ${name}"`));
    }
  });

  it('shows each card in its form, and says when there is no photo', () => {
    expect(html.match(/<img /g)).toHaveLength(4);
    expect(html.match(/class="cut at-/g)).toHaveLength(2);
    expect(html.match(/class="cut raw at-/g)).toHaveLength(1);
    expect(html.match(/class="whole"/g)).toHaveLength(1);
    expect(html).toContain('<b aria-hidden="true">#136</b> <small>No photo yet</small>');
    expect(html.match(/No photo yet/g)).toHaveLength(2);
    expect(renderToStaticMarkup(createElement(StillStyle, { cards: [], nonce: 'x' }))).toBe('');
  });
});
