import { afterEach, expect, test, vi } from 'vitest';

import { forgetAnswers } from '../src/forget-answers.ts';
import {
  readCopied,
  readMe,
  readOwn,
  readSettings,
  writeMe,
  writeOwn,
  writeSettings,
} from '../src/kept.ts';
import { pretendBrowser } from './browser.ts';

const session = '{"userId":"sam"}';
afterEach(() => {
  vi.unstubAllGlobals();
});

// It comes in the background, and somebody opens it for the first time in a hall without reception. Whoever changes the
// number here says that all of them then have no cards on their phones, and cannot sell.
test('a new version of the app goes on with what the one before has kept, and the other way round', () => {
  const kept = pretendBrowser({
    session,
    settings: '{"api":"1.1.0","answer":{"onlinePayments":true}}',
    'u:sam:me': '{"api":"1.1.0","answer":{"handle":"sam"}}',
    'u:sam:copy': '{"api":"1.1.0","answer":{"sellerId":"shop"}}',
  });
  expect(readSettings()).toEqual({ onlinePayments: true });
  expect(readMe()).toEqual({ handle: 'sam' });
  expect(readCopied()).toEqual({ sellerId: 'shop' });
  const before = kept['u:sam:me'];
  writeMe({ handle: 'sam' });
  expect(kept['u:sam:me']).toBe(before);
});

// A new field that the app needs is missing in the answer of an older API, and the page would break at each start.
test('the app does not start with an answer that is too old for it', () => {
  const kept = pretendBrowser({ session });
  writeMe({ handle: 'sam' });
  expect(readMe()).toEqual({ handle: 'sam' });

  kept['u:sam:me'] = '{"api":"1.0.0","answer":{"handle":"sam"}}';
  expect(readMe()).toBeUndefined();
  kept['u:sam:me'] = '{"handle":"sam"}';
  expect(readMe()).toBeUndefined();

  writeMe(undefined);
  expect(kept).toEqual({ session });
});

test('a page that breaks at each start forgets the answers, and nothing that somebody has typed', () => {
  const kept = pretendBrowser({ session, 'u:sam:draft': '"12"', 'phone:show': '"s1"' });
  writeMe({ handle: 'sam' });
  writeSettings({ onlinePayments: true });
  forgetAnswers();
  expect(kept).toEqual({ session, 'u:sam:draft': '"12"', 'phone:show': '"s1"' });
});

test('the app goes on with what a full phone does not keep', () => {
  const kept = pretendBrowser({ session, 'u:sam:draft': '"Is it"' });
  const isFull = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
    throw new DOMException('It is full', 'QuotaExceededError');
  });
  writeOwn('draft', 'Is it real?');
  expect(readOwn('draft')).toBe('Is it real?');
  expect(kept['u:sam:draft']).toBe('"Is it"');
  writeOwn('draft', undefined);
  expect(readOwn('draft')).toBeUndefined();

  // There is room again.
  writeOwn('draft', 'Is it');
  isFull.mockRestore();
  writeOwn('draft', 'Is it real?');
  expect(kept['u:sam:draft']).toBe('"Is it real?"');
  expect(readOwn('draft')).toBe('Is it real?');
});
