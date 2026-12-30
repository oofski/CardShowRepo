import { describe, expect, it } from 'vitest';

import { businessConfig, businessConfigSchema } from '../src/index.ts';

function withChange(change: (draft: typeof businessConfig) => void): unknown {
  const draft = structuredClone(businessConfig);
  change(draft);
  return draft;
}

describe('business config', () => {
  it.each([
    ['a fractional cent', withChange((c) => (c.processing.fixedCents = 30.5))],
    ['a negative price', withChange((c) => (c.plans.seller.monthlyPriceCents = -1))],
    ['a rate written as a fraction', withChange((c) => (c.plans.free.appFeeBps = 0.04))],
    ['a rate over 100%', withChange((c) => (c.processing.rateBps = 10_001))],
    [
      'a page for a plan that is over too soon',
      withChange((c) => (c.windows.planCheckoutMinutes = 34)),
    ],
    [
      'a typical price that never comes',
      withChange((c) => (c.comps.typicalFromSellers = c.comps.newestSellers + 1)),
    ],
    ['a list of sales without one', withChange((c) => (c.comps.historyPoints = 0))],
    ['a limit of nothing', withChange((c) => (c.limits.routes.offers = [{ max: 0, seconds: 60 }]))],
    ['a kind of request without a limit', withChange((c) => (c.limits.routes.messages = []))],
    [
      'more places for one caller than there are',
      withChange((c) => (c.limits.searchesAtOnce.placesEach = 5)),
    ],
    ['a bar with sold cards of nothing', withChange((c) => (c.feed.bar.fromSales = 0))],
    ['a bar with sold cards of no day', withChange((c) => (c.feed.bar.days = 0))],
    ['a window of zero', withChange((c) => (c.windows.bidMinutes = 0))],
    ['more pages than a sitemap can have', withChange((c) => (c.website.sitemapCards = 41_001))],
    ['a number that shows one person', withChange((c) => (c.watchers.from = 2))],
    ['a number of nine who want a card', withChange((c) => (c.wanted.steps = [9, 20]))],
    ['steps that go down', withChange((c) => (c.wanted.steps = [20, 10]))],
    ['no step', withChange((c) => (c.wanted.steps = []))],
    ['a day that is none', withChange((c) => (c.wanted.since = 'today'))],
    ['a day for the hearts that is none', withChange((c) => (c.watchers.since = '2027-02-30'))],
    ['answers of PSA, which the table refuses', { ...businessConfig, graderAnswersKept: ['PSA'] }],
    ['an unknown key', { ...businessConfig, surcharge: 1 }],
  ])('rejects %s', (_name, value) => {
    expect(businessConfigSchema.safeParse(value).success).toBe(false);
  });

  it('has what the founder decided about age and the trusted level (D8, D9)', () => {
    expect(businessConfig.minimumAge).toBe(18);
    expect(businessConfig.trustedLevel).toEqual({ completedSales: null });
  });

  it('shows the bar with sold cards from 10 sales in 30 days on (D45)', () => {
    expect(businessConfig.feed.bar).toEqual({ isOn: true, fromSales: 10, days: 30 });
  });

  it('may save the answers of no grader yet (Q3)', () => {
    expect(businessConfig.graderAnswersKept).toEqual([]);
  });

  it('has the limits that the founder agrees to (D35, Q82)', () => {
    const [aMinute, anHour, aDay] = [60, 3_600, 86_400];
    const { conversations, messages, offers, payments } = businessConfig.limits.routes;
    expect({ conversations, messages, offers, payments }).toEqual({
      conversations: [
        { max: 20, seconds: anHour },
        { max: 60, seconds: aDay },
      ],
      messages: [
        { max: 30, seconds: aMinute },
        { max: 1_000, seconds: aDay },
      ],
      offers: [{ max: 60, seconds: anHour }],
      payments: [
        { max: 6, seconds: aMinute },
        { max: 60, seconds: anHour },
      ],
    });
    expect(businessConfig.openOffersPerBuyer).toBe(25);
  });

  it('never lets one caller have all places for searches', () => {
    const { places, placesEach } = businessConfig.limits.searchesAtOnce;
    expect(placesEach).toBeLessThan(places);
  });

  it('charges no app fee on any paid plan', () => {
    const { free, ...paid } = businessConfig.plans;
    expect(free.appFeeBps).toBeGreaterThan(0);
    expect(Object.values(paid).map((plan) => plan.appFeeBps)).toEqual([0, 0, 0]);
  });
});
