import { beforeEach, expect, test, vi } from 'vitest';

import { endSignIn, readSignIn, saveSignIn, signInFirst, takeWish } from '../src/auth/steps.ts';
import { pretendBrowser } from './browser.ts';

const MINUTE = 60_000;
let kept: Record<string, string> = {};
beforeEach(() => {
  kept = pretendBrowser();
  vi.useFakeTimers();
  return () => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  };
});

test('a step of the sign-in is forgotten after half an hour', () => {
  const step = { next: '/deals', to: { email: 'a@example.com' }, sentAt: 1 };
  saveSignIn(step);
  vi.advanceTimersByTime(30 * MINUTE - 1);
  expect(readSignIn()).toEqual(step);
  vi.advanceTimersByTime(1);
  expect(readSignIn()).toBeUndefined();
  expect(kept).toEqual({});
  // Somebody has set the clock back.
  saveSignIn(step);
  vi.setSystemTime(Date.now() - MINUTE);
  expect(readSignIn()).toBeUndefined();
});

test('what a stranger wanted to do outlives the sign-in, is done once, and not for another card', () => {
  const wish = { what: 'offer', itemId: 'i', amountCents: 38_000 } as const;
  expect(signInFirst('/items/i', wish)).toBe('/sign-in?next=%2Fitems%2Fi');
  saveSignIn({ next: '/items/i', ...readSignIn(), to: { email: 'a@example.com' } });
  endSignIn();
  expect(JSON.stringify(kept)).not.toContain('example');
  expect(takeWish('follow')).toBeUndefined();
  expect(takeWish('offer', 'another')).toBeUndefined();
  expect(takeWish('offer', 'i')).toEqual(wish);
  expect(takeWish('offer', 'i')).toBeUndefined();
});

test('nobody makes an offer that they typed yesterday', () => {
  signInFirst('/items/i', { what: 'offer', itemId: 'i', amountCents: 38_000 });
  vi.advanceTimersByTime(30 * MINUTE);
  expect(takeWish('offer', 'i')).toBeUndefined();
  expect(kept).toEqual({});
});

test('whoever has a full phone still comes to the sign-in', () => {
  vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
    throw new DOMException('It is full', 'QuotaExceededError');
  });
  const wish = { what: 'offer', itemId: 'i', amountCents: 38_000 } as const;
  expect(signInFirst('/items/i', wish)).toBe('/sign-in?next=%2Fitems%2Fi');
  expect(readSignIn()).toBeUndefined();
});
