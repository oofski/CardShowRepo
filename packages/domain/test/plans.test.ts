import { describe, expect, it } from 'vitest';

import {
  cancelWhen,
  type Plan,
  planOf,
  type SubscriptionAnswer,
  subscriptionAfter,
  type SubscriptionState,
} from '../src/index.ts';

describe('a subscription after a look at the provider', () => {
  const ANSWERS = ['incomplete', 'active', 'past_due', 'stopped', 'ended'] as const;

  it.each<[SubscriptionState, (SubscriptionState | undefined)[]]>([
    ['checkout', ['checkout', 'active', 'past_due', 'stopped', 'ended']],
    ['active', [undefined, 'active', 'past_due', 'stopped', 'ended']],
    ['past_due', [undefined, 'active', 'past_due', 'stopped', 'ended']],
    ['stopped', [undefined, 'active', 'past_due', 'stopped', 'ended']],
    ['ended', [undefined, undefined, undefined, undefined, 'ended']],
  ])('%s', (state, expected) => {
    const after = ANSWERS.map((answer: SubscriptionAnswer) => subscriptionAfter(state, answer));
    expect(after).toEqual(expected);
  });
});

describe('the plan', () => {
  it.each<[Plan | null, SubscriptionState | undefined, Plan, Plan]>([
    // granted, state of the subscription, the plan when it is for "seller", and for "team"
    [null, undefined, 'free', 'free'],
    [null, 'checkout', 'free', 'free'],
    [null, 'active', 'seller', 'team'],
    [null, 'past_due', 'seller', 'team'],
    [null, 'stopped', 'free', 'free'],
    [null, 'ended', 'free', 'free'],
    ['seller', undefined, 'seller', 'seller'],
    ['seller', 'active', 'seller', 'team'],
    ['seller', 'stopped', 'seller', 'seller'],
    ['team', 'past_due', 'team', 'team'],
    ['corporate', undefined, 'corporate', 'corporate'],
    ['corporate', 'active', 'corporate', 'corporate'],
  ])('given %s and subscription %s', (granted, state, forSeller, forTeam) => {
    const plans = (['seller', 'team'] as const).map((plan) =>
      planOf(granted, state === undefined ? undefined : { plan, state }),
    );
    expect(plans).toEqual([forSeller, forTeam]);
  });
});

describe('a subscription is cancelled', () => {
  const day = new Date('2027-01-31');
  const goesOn = { endsAt: null, isOverdue: false, isUnwanted: false };
  const unwanted = { ...goesOn, isUnwanted: true };

  it.each<[string, Parameters<typeof cancelWhen>[0], ReturnType<typeof cancelWhen>]>([
    ['not while it is paid', { ...goesOn, state: 'active' }, undefined],
    ['not at once when a renewal fails', { ...goesOn, state: 'past_due' }, undefined],
    ['when the time to pay is over', { ...goesOn, state: 'past_due', isOverdue: true }, 'now'],
    ['not when it was paid after all', { ...goesOn, state: 'active', isOverdue: true }, undefined],
    ['at the end of the paid month', { ...unwanted, state: 'active' }, 'period_end'],
    ['only once', { ...unwanted, state: 'active', endsAt: day }, undefined],
    ['at once when it is not paid', { ...unwanted, state: 'past_due' }, 'now'],
    ['at once when it stands still', { ...unwanted, state: 'stopped', endsAt: day }, 'now'],
    ['not before it has begun', { ...unwanted, state: 'checkout' }, undefined],
    ['not when it is over', { ...unwanted, state: 'ended' }, undefined],
  ])('%s', (_name, subscription, expected) => {
    expect(cancelWhen(subscription)).toBe(expected);
  });
});
