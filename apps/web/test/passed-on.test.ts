import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { passOn, peek, take } from '../src/capture/passed-on.ts';
import { pretendBrowser } from './browser.ts';

const SLAB = { grader: 'PSA', certNumber: '41852963' } as const;
const MINUTE = 60_000;

/** What this tab keeps. */
let tab: Record<string, string> = {};
/** What the phone keeps, such as who is signed in. */
let phone: Record<string, string> = {};
beforeEach(() => {
  vi.useFakeTimers();
  tab = pretendBrowser();
  vi.stubGlobal('sessionStorage', tab);
  phone = pretendBrowser();
});
const signIn = (userId: string) => {
  phone['session'] = JSON.stringify({ userId });
};
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test('a slab is given once, and can be looked at before', () => {
  expect(peek()).toBeUndefined();
  passOn(SLAB);
  expect(peek()).toEqual(SLAB);
  expect(peek()).toEqual(SLAB);
  expect(take()).toEqual(SLAB);
  expect(take()).toBeUndefined();
  expect(peek()).toBeUndefined();
  expect(tab).toEqual({});
  expect(phone).toEqual({}); // another tab knows nothing of it
});

test('only the last one waits', () => {
  passOn(SLAB);
  passOn({ grader: 'SGC', certNumber: '1234567-890' });
  expect(take()).toEqual({ grader: 'SGC', certNumber: '1234567-890' });
  expect(take()).toBeUndefined();
});

test('it is gone after an hour, also when nobody has taken it', () => {
  passOn(SLAB);
  vi.advanceTimersByTime(59 * MINUTE);
  expect(peek()).toEqual(SLAB);
  vi.advanceTimersByTime(MINUTE);
  expect(peek()).toBeUndefined();
  expect(take()).toBeUndefined();
  expect(tab).toEqual({});

  // Somebody has set the clock of the phone back.
  passOn(SLAB);
  vi.setSystemTime(Date.now() - 61 * MINUTE);
  expect(peek()).toBeUndefined();
});

test('what makes no sense gives nothing', () => {
  passOn(SLAB);
  const [[key, text]] = Object.entries(tab) as [[string, string]];
  const at = String(Date.now());
  expect(text.split(' ')).toEqual(['PSA', '41852963', at]);
  const wrong = [
    '',
    'PSA',
    'PSA 41852963',
    '{}',
    'null',
    text.replace('PSA', 'XYZ'),
    text.replace('PSA', 'TAG'), // it has no such numbers
    text.replace('41852963', '123'),
    text.replace('41852963', 'https://evil.example/cert/41852963'),
    text.replace(at, 'soon'),
    text.replace(at, '0'),
  ];
  expect(new Set([...wrong, text]).size).toBe(wrong.length + 1);
  for (const one of wrong) {
    tab[key] = one;
    expect({ one, seen: peek(), taken: take(), tab }).toEqual({
      one,
      seen: undefined,
      taken: undefined,
      tab: {},
    });
  }
});

test('it comes back as the grader writes it', () => {
  passOn(SLAB);
  const [[key, text]] = Object.entries(tab) as [[string, string]];
  tab[key] = text.replace('41852963', '0041852963');
  expect(take()).toEqual(SLAB);
});

test('whoever signs in after looking it up finds it, and the next person on this phone does not', () => {
  passOn(SLAB); // as a visitor
  signIn('sam');
  expect(peek()).toEqual(SLAB);

  passOn(SLAB);
  signIn('kim');
  expect(peek()).toBeUndefined();
  expect(take()).toBeUndefined();
});

test('the slab of a visitor belongs to the first person who signs in, for the same hour', () => {
  passOn(SLAB);
  vi.advanceTimersByTime(40 * MINUTE);
  signIn('sam');
  expect(peek()).toEqual(SLAB);

  signIn('kim');
  expect(peek()).toBeUndefined();
  delete phone['session'];
  expect(peek()).toBeUndefined();

  signIn('sam');
  expect(peek()).toEqual(SLAB);
  vi.advanceTimersByTime(20 * MINUTE);
  expect(peek()).toBeUndefined();
});

test('a phone that is full opens the scanner without it', () => {
  vi.spyOn(sessionStorage, 'setItem').mockImplementation(() => {
    throw new DOMException('It is full', 'QuotaExceededError');
  });
  passOn(SLAB);
  expect(take()).toBeUndefined();
});
