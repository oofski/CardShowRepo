import { QueryClientProvider } from '@tanstack/react-query';
import { type ComponentProps, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';

import type { Call } from '../src/api/call.ts';
import { createQueries } from '../src/api/queries.ts';
import { createAuth } from '../src/auth/session.ts';
import { SoldSheet } from '../src/screens/stock/SoldSheet.tsx';
import { type Services, ServicesContext } from '../src/services.tsx';
import { pretendBrowser } from './browser.ts';

type Props = ComponentProps<typeof SoldSheet>;
const never = (() => new Promise(() => {})) as Call;

/** What the sheet says in the moment in which it opens. */
function say(offer?: NonNullable<Props['offer']>): string {
  pretendBrowser();
  const services = { app: {}, auth: createAuth({ url: '', key: '' }), call: never } as Services; // no more is read
  const sold = { item: { itemId: 'a' }, sellerId: 'shop', name: 'A card', photo: null };
  const props: Props = {
    sold: { ...sold, priceCents: 42_000 },
    isOpen: true,
    onClose: () => {},
    ...(offer && { offer }),
  };
  const sheet = createElement(SoldSheet, props);
  const page = createElement(QueryClientProvider, { client: createQueries() }, sheet);
  const text = renderToStaticMarkup(createElement(ServicesContext, { value: services }, page));
  vi.unstubAllGlobals();
  return text;
}

test('opened from an offer it has that buyer and their price, also when the hold is over', () => {
  const offer = {
    id: 'offer',
    itemId: 'a',
    amountCents: 38_000,
    other: { handle: 'jordan_k', displayName: 'Jordan Lee' },
    hold: { isActive: false, expiresAt: '2026-01-01T00:00:00Z' },
  } as Props['offer']; // the sheet reads no more of it
  const text = say(offer);
  expect(text).toMatch(/<input type="radio"[^>]* checked=""[^>]*\/><span><b>Jordan Lee<\/b>/);
  expect(text).toContain('Yes, sold for $380');
  expect(text).not.toContain('aria-busy="true"');
});

test('without one it looks for it first, and nobody can say yes before that', () => {
  const text = say();
  expect(text).toContain('Yes, sold for $420');
  expect(text).toMatch(/<button type="submit"[^>]* aria-busy="true"/);
  expect(text).not.toContain('radio');
});
