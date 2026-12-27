import { readFileSync } from 'node:fs';

import { afterEach, expect, test, vi } from 'vitest';

import { changesOf, isSavedElsewhere } from '../src/screens/admin/changes.ts';
import { draftOf, EMPTY_SHOW, isMoved, toShow, ZONES } from '../src/screens/admin/show-draft.ts';
import { toHandle } from '../src/screens/admin/handle.ts';
import { daysOf, phoneZone, today } from '../src/screens/shop/days.ts';
import { NOTE_LENGTH } from '../src/screens/admin/Tell.tsx';
import { SAYS } from '../src/screens/shop/stripe-pages.tsx';
import { API } from './api-document.ts';

afterEach(() => vi.restoreAllMocks());

test('the app knows what Stripe adds to our address', () => {
  const file = new URL('../../../packages/providers/src/stripe.ts', import.meta.url);
  const found = [...readFileSync(file, 'utf8').matchAll(/Page\}\?(\w+=\w+)`/g)];
  expect(new Set(found.map(([, says]) => says))).toEqual(new Set(Object.values(SAYS)));
});

test('the periods of the report are those of the calendar', () => {
  expect(daysOf('month', '2026-12-27')).toEqual({ from: '2026-12-01' });
  expect(daysOf('last_month', '2026-12-27')).toEqual({ from: '2026-11-01', to: '2026-11-30' });
  expect(daysOf('last_month', '2027-01-01')).toEqual({ from: '2026-12-01', to: '2026-12-31' });
  expect(daysOf('last_month', '2028-03-31')).toEqual({ from: '2028-02-01', to: '2028-02-29' });
  expect(daysOf('year', '2026-12-27')).toEqual({ from: '2026-01-01' });
  expect(daysOf('all', '2026-12-27')).toEqual({});
});

function phoneIn(timeZone: string): void {
  const options = Intl.DateTimeFormat().resolvedOptions();
  vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({
    ...options,
    timeZone,
  });
}

test('today is the day of the phone, not the one in London', () => {
  const night = Date.parse('2027-01-01T05:30:00Z');
  phoneIn('America/Chicago');
  expect(today(night)).toBe('2026-12-31');
});

test('a phone that knows a time and no place gets days that the API takes', () => {
  phoneIn('UTC');
  expect(phoneZone()).toMatch(/^\w+\/\w+$/);
});

test.each([
  ['@Dallas_Cards ', 'dallas_cards'],
  ['sam', 'sam'],
  ['sam@example.com', ''],
  ['../admin', ''],
  ['', ''],
])('reads the short name %j as %j', (typed, handle) => {
  expect(toHandle(typed)).toBe(handle);
});

const SHOW = {
  ...EMPTY_SHOW,
  name: 'Dallas Card Show',
  days: [{ date: '2027-01-02', opens: '09:00', closes: '17:00' }],
};

test('a form sends only what somebody has changed in it', () => {
  const draft = { ...SHOW, name: 'Plano Card Show' };
  expect(changesOf(draft, SHOW)).toEqual({ name: 'Plano Card Show' });
  expect(changesOf({ ...SHOW }, SHOW)).toEqual({});
  const present = { ...SHOW, venue: 'Hall B', name: 'Plano Card Show' };
  const all = { before: SHOW, draft, present };
  expect(isSavedElsewhere('venue', all)).toBe(true);
  expect(isSavedElsewhere('name', all)).toBe(false); // both have typed the same
  expect(isSavedElsewhere('city', all)).toBe(false);
});

test('only a new day asks the sellers again', () => {
  const [day] = SHOW.days;
  if (day === undefined) throw new Error('The show has a day');
  expect(isMoved([{ ...day, opens: '10:00' }], SHOW.days)).toBe(false);
  expect(isMoved([], SHOW.days)).toBe(false);
  expect(isMoved([day, { ...day, date: '2027-01-03' }], SHOW.days)).toBe(true);
});

test('what is empty in the form is nothing for the API', () => {
  expect(toShow({ ...SHOW, organizer: '@Sam', website: ' ' })).toMatchObject({
    website: null,
    organizerHandle: 'sam',
  });
  expect(toShow(SHOW).organizerHandle).toBeNull();
  // Somebody who runs the show would else lose it without a word.
  expect(toShow({ ...SHOW, organizer: 'Sam Field' }).organizerHandle).toBe('Sam Field');
});

test('a show comes into the form without what the form does not have', () => {
  const day = { date: '2027-01-02', opens: '09:00', closes: '17:00' };
  const show = {
    id: 'a',
    name: 'A',
    venue: 'B',
    city: 'C',
    region: 'TX',
    timeZone: 'America/Denver',
    website: null,
    startsAt: '',
    endsAt: '',
    isOn: false,
    isOver: false,
    isCancelled: false,
    boothCount: 0,
    version: 3,
    organizer: { handle: 'sam', displayName: 'Sam' },
    days: [{ ...day, opensAt: 'x', closesAt: 'y' }],
  };
  expect(draftOf(show)).toEqual({
    name: 'A',
    venue: 'B',
    city: 'C',
    region: 'TX',
    timeZone: 'America/Denver',
    website: '',
    days: [day],
    organizer: 'sam',
  });
});

test('every time zone of the list is one that the API takes', () => {
  for (const zone of Object.keys(ZONES)) {
    expect(new Intl.DateTimeFormat('en', { timeZone: zone }).resolvedOptions().timeZone).toBe(zone);
  }
});

test.each([
  'POST /v1/admin/reports/{reportId}/decision',
  'POST /v1/admin/items/{itemId}/removal',
  'POST /v1/admin/notices/{noticeId}/decision',
  'POST /v1/admin/disputes/{disputeId}/decision',
])('what an admin writes can be as long as the API takes: %s', (route) => {
  expect(API.routes[route]?.body).toContain(`"maxLength":${NOTE_LENGTH}`);
});
