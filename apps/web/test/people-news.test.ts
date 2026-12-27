import { readFileSync } from 'node:fs';

import { NEWS } from '@app/domain';
import { expect, test } from 'vitest';

import { findScreen } from '../src/screens.ts';
import { afterNo, mayAsk, NEVER } from '../src/screens/people/asked.ts';
import { type News, newsAddress } from '../src/screens/people/news-address.ts';

const document = JSON.parse(
  readFileSync(new URL('../../api/openapi.json', import.meta.url), 'utf8'),
) as {
  components: {
    schemas: {
      Notification: {
        properties: {
          kind: { enum: string[] };
          opens: { properties: { what: { enum: string[] } } };
        };
      };
    };
  };
};
const { kind, opens: subject } = document.components.schemas.Notification.properties;
const { what: opens } = subject.properties;

/** From the contract. The ones without an id are lists. */
const PLACES: Record<string, { withId: string; withoutId?: string }> = {
  offer: { withId: '/deals/offers/one' },
  sale: { withId: '/deals/sales/one' },
  thread: { withId: '/deals/messages/one' },
  listing: { withId: '/items/one' },
  want_matches: { withId: '/watching?tab=wants', withoutId: '/watching?tab=wants' },
  seller: { withId: '/sellers/one' },
  show: { withId: '/shows/one' },
  booth: { withId: '/seller/tables' },
  invites: { withId: '/sell', withoutId: '/sell' },
  seller_bids: { withId: '/inventory/bids', withoutId: '/inventory/bids' },
  bids: { withId: '/deals' },
  notice: { withId: '/account/notices' },
};

test('the test knows everything that news can open', () => {
  expect(opens.enum.toSorted()).toEqual(Object.keys(PLACES).toSorted());
});

test.each(opens.enum)('news about "%s" leads to a page that is there', (what) => {
  const at = (id: string | null) =>
    newsAddress({ opens: { what: what as News['opens']['what'], id } }); // from the same document
  const place = PLACES[what];
  expect(at('one')).toBe(place?.withId);
  expect(at(null)).toBe(place?.withoutId);
  expect(findScreen(place?.withId.split('?')[0] ?? '')).toBeDefined();
});

test.each(kind.enum)('news of the kind "%s" opens something that this test knows', (one) => {
  expect(Object.keys(PLACES)).toContain(NEWS[one as News['kind']].opens);
});

test('"Not now" is quiet for 30 days, and after three times for ever', () => {
  const DAY = 24 * 60 * 60_000;
  let now = Date.now();
  let asked = NEVER;
  for (let times = 0; times < 3; times += 1) {
    expect(mayAsk(asked, now)).toBe(true);
    asked = afterNo(asked, now);
    expect(mayAsk(asked, now + 30 * DAY - 1)).toBe(false);
    now += 30 * DAY;
  }
  expect(mayAsk(asked, now + 1_000 * DAY)).toBe(false);
});
