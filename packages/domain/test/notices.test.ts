import { expect, it } from 'vitest';

import {
  BID_STATES,
  bidAfter,
  isReasonFor,
  isRemovable,
  NOTICE_STATES,
  noticeAfter,
  REPORT_REASONS,
  REPORT_SUBJECTS,
} from '../src/index.ts';

it('a notice is answered once, decided once, and can always be withdrawn', () => {
  const events = ['answered', 'kept', 'withdrawn'] as const;
  const steps = NOTICE_STATES.flatMap((state) =>
    events.flatMap((event) => (noticeAfter(state, event) === undefined ? [] : `${state} ${event}`)),
  );
  expect(steps).toEqual([
    'sent answered',
    'sent withdrawn',
    'answered kept',
    'answered withdrawn',
    'kept withdrawn',
  ]);
});

it('a bid can only change while it is open', () => {
  for (const state of BID_STATES) {
    for (const event of ['accepted', 'withdrawn', 'expired'] as const) {
      expect(bidAfter(state, event)).toBe(state === 'open' ? event : undefined);
    }
  }
});

it('some reasons are only for items or people, and only items and ratings can be taken down', () => {
  const reasonsFor = (subject: (typeof REPORT_SUBJECTS)[number]) =>
    REPORT_REASONS.filter((reason) => isReasonFor(reason, subject));
  const always = ['scam', 'fake', 'stolen', 'abuse', 'spam', 'other'];
  expect(reasonsFor('item')).toEqual([
    'scam',
    'fake',
    'stolen',
    'wrong_card',
    'gone',
    'abuse',
    'spam',
    'other',
  ]);
  expect(reasonsFor('person')).toEqual([
    'scam',
    'fake',
    'stolen',
    'impersonation',
    'abuse',
    'spam',
    'other',
  ]);
  expect(reasonsFor('message')).toEqual(always);
  expect(reasonsFor('rating')).toEqual(always);
  expect(REPORT_SUBJECTS.filter(isRemovable)).toEqual(['item', 'rating']);
});
