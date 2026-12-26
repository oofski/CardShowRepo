import { describe, expect, it } from 'vitest';

import {
  DEAL_STATES,
  type DealState,
  DISPUTE_DECISIONS,
  DISPUTE_STATES,
  disputeAfter,
  feesOf,
  isRunning,
  SALE_CHANGES,
  saleAfter,
  type SaleStates,
} from '../src/index.ts';

const key = ({ state, paymentState }: SaleStates) => `${state}/${paymentState}`;

/** Written by hand from the rules in docs/DECISIONS.md D28, not from the code. */
const STEPS: Record<string, [change: string, to: string, item: string | undefined][]> = {
  'reserved/processing': [
    ['paid', 'sold/paid', 'sold'],
    ['given_up', 'cancelled/cancelled', 'available'],
    ['cancelled_by_buyer', 'cancelled/cancelling', 'available'],
    ['cancelled_by_seller', 'cancelled/cancelling', 'available'],
    ['sold_at_booth', 'cancelled/cancelling', 'completed'],
    ['not_paid', 'reserved/failed', undefined],
  ],
  'reserved/failed': [
    ['paid', 'sold/paid', 'sold'],
    ['given_up', 'cancelled/cancelled', 'available'],
    ['cancelled_by_buyer', 'cancelled/cancelling', 'available'],
    ['cancelled_by_seller', 'cancelled/cancelling', 'available'],
    ['sold_at_booth', 'cancelled/cancelling', 'completed'],
  ],
  'sold/paid': [
    ['cancelled_by_seller', 'refunded/refund_pending', 'available'],
    ['sold_at_booth', 'refunded/refund_pending', 'completed'],
    ['not_shipped', 'refunded/refund_pending', 'available'],
    ['shipped', 'shipped/paid', 'shipped'],
    ['money_went_back', 'refunded/refunded', 'available'],
  ],
  'shipped/paid': [
    ['delivered', 'delivered/paid', 'delivered'],
    ['dispute_opened', 'disputed/paid', 'disputed'],
    ['money_went_back', 'refunded/refunded', 'refunded'],
  ],
  'delivered/paid': [
    ['dispute_opened', 'disputed/paid', 'disputed'],
    ['inspection_over', 'completed/payout_pending', 'completed'],
    ['money_went_back', 'refunded/refunded', 'refunded'],
  ],
  'disputed/paid': [
    ['dispute_rejected', 'completed/payout_pending', 'completed'],
    ['dispute_refunded', 'refunded/refund_pending', 'refunded'],
    ['money_went_back', 'refunded/refunded', 'refunded'],
  ],
  'completed/payout_pending': [
    ['money_went_back', 'refunded/refunded', 'refunded'],
    ['transferred', 'completed/paid_out', undefined],
  ],
  'completed/paid_out': [['money_went_back', 'refunded/refunded', 'refunded']],
  'refunded/refund_pending': [
    ['money_went_back', 'refunded/refunded', undefined],
    ['refund_done', 'refunded/refunded', undefined],
  ],
  'refunded/refunded': [['refund_failed', 'refunded/refund_pending', undefined]],
  'cancelled/cancelling': [
    ['nothing_taken', 'cancelled/cancelled', undefined],
    ['was_taken', 'cancelled/refund_pending', undefined],
  ],
  'cancelled/cancelled': [['was_taken', 'cancelled/refund_pending', undefined]],
  'cancelled/refund_pending': [
    ['money_went_back', 'cancelled/refunded', undefined],
    ['refund_done', 'cancelled/refunded', undefined],
  ],
  'cancelled/refunded': [['refund_failed', 'cancelled/refund_pending', undefined]],
};

describe('a sale', () => {
  it('takes these steps from the states that it can reach, and no others', () => {
    const first: SaleStates = { state: 'reserved', paymentState: 'processing' };
    const reached = new Map([[key(first), first]]);
    for (const [name, states] of reached) {
      const steps = SALE_CHANGES.flatMap((change) => {
        const to = saleAfter(states, change);
        if (to === undefined) return [];
        reached.set(key(to), { state: to.state, paymentState: to.paymentState });
        return [[change, key(to), to.item]];
      });
      expect([name, new Set(steps)]).toEqual([name, new Set(STEPS[name])]);
    }
    expect(new Set(reached.keys())).toEqual(new Set(Object.keys(STEPS)));
  });

  it('at a booth is final', () => {
    for (const change of SALE_CHANGES) {
      expect(saleAfter({ state: 'completed', paymentState: 'none' }, change)).toBeUndefined();
    }
  });

  it('is never paid out once the money goes back, and only the bank takes back what was paid out', () => {
    const steps = Object.entries(STEPS).flatMap(([from, list]) =>
      list.map(([change, to]) => ({ change, from, to })),
    );
    const isBack = (states: string) => states.includes('/refund');
    const isPayout = (states: string) => /pa(yout|id_out)/.test(states);
    expect(steps.filter(({ from, to }) => isBack(from) && isPayout(to))).toEqual([]);
    const taken = steps.filter(({ from, to }) => isPayout(from) && isBack(to));
    expect(taken.map(({ change }) => change)).toEqual(['money_went_back', 'money_went_back']);
  });

  it('waits for someone until it is over', () => {
    const over: DealState[] = ['completed', 'refunded', 'cancelled'];
    expect(DEAL_STATES.filter((state) => !isRunning(state))).toEqual(over);
  });
});

describe('the fees of an online sale', () => {
  const processing = { rateBps: 290, fixedCents: 30 };
  const taken = (priceCents: number, shippingCents: number, appFeeBps: number) => {
    const fees = feesOf({ priceCents, shippingCents }, { processing, appFeeBps });
    return [fees.processingCents, fees.appFeeCents];
  };

  // The first three are in AGENTS.md section 7.
  it.each([
    ['$10', 1_000, 0, 59, 0],
    ['$100', 10_000, 0, 320, 80],
    ['$500', 50_000, 0, 1_480, 520],
    ['$5', 500, 0, 45, 0],
    ['$40', 4_000, 0, 146, 14],
    ['$40 and $5 for shipping', 4_000, 500, 161, 0],
    ['$5,000', 500_000, 0, 14_530, 5_470],
    ['the least', 50, 0, 31, 0],
  ])('are the larger of 4%% and processing on the free plan: %s', (_, price, shipping, ...fees) => {
    expect(taken(price, shipping, 400)).toEqual(fees);
  });

  it('are only processing on a paid plan', () => {
    expect(taken(500_000, 0, 0)).toEqual([14_530, 0]);
    expect(taken(500_000, 1_200, 0)).toEqual([14_565, 0]);
  });

  it('round half a cent up, and never use fractions', () => {
    // 2.9% of $1.50 is 4.35 cents, of $5.00 is 14.5 and of $5.17 is 14.993.
    expect([150, 500, 517].map((price) => taken(price, 0, 0)[0])).toEqual([34, 45, 45]);
    // 4% of $1,000.12 is 4000.48 cents, and of $1,000.13 is 4000.52.
    const total = (price: number) => taken(price, 0, 400).reduce((sum, fee) => sum + fee, 0);
    expect([total(100_012), total(100_013)]).toEqual([4_000, 4_001]);
  });

  it('never take more than the buyer paid, from the least that can be charged on', () => {
    for (let price = 50; price < 3_000; price += 1) {
      const [cost = 0, fee = 0] = taken(price, 0, 400);
      expect(cost + fee).toBeLessThan(price);
    }
  });
});

describe('a dispute', () => {
  it('takes these steps and no others', () => {
    const events = [
      'contested',
      'not_answered',
      'return_agreed',
      'return_sent',
      'locked_out',
    ] as const;
    const steps = DISPUTE_STATES.map((state) => [
      state,
      [...events, ...DISPUTE_DECISIONS].flatMap((event) => {
        const to = disputeAfter(state, event);
        return to === undefined ? [] : [`${event}: ${to}`];
      }),
    ]);
    expect(Object.fromEntries(steps)).toEqual({
      seller: [
        'contested: admin',
        'not_answered: admin',
        'return_agreed: return',
        'refunded: closed',
        'withdrawn: closed',
        'money_went_back: closed',
      ],
      admin: [
        'return_agreed: return',
        'refunded: closed',
        'rejected: closed',
        'withdrawn: closed',
        'money_went_back: closed',
      ],
      return: [
        'return_sent: returning',
        'locked_out: admin',
        'refunded: closed',
        'withdrawn: closed',
        'not_returned: closed',
        'money_went_back: closed',
      ],
      returning: [
        'contested: admin',
        'locked_out: admin',
        'refunded: closed',
        'money_went_back: closed',
      ],
      closed: [],
    });
  });
});
