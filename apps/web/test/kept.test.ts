import { afterEach, expect, test, vi } from 'vitest';

import { API_VERSION } from '../src/api/schema.ts';
import { forgetAnswers, readMe, readOwn, writeMe, writeOwn, writeSettings } from '../src/kept.ts';
import { pretendBrowser } from './browser.ts';

const session = '{"userId":"sam"}';
afterEach(() => {
  vi.unstubAllGlobals();
});

// A new field that the app needs is missing in the answer of an older API, and the page would break at each start.
test('the app starts with what the same version of the API has said about the person', () => {
  const kept = pretendBrowser({ session });
  writeMe({ handle: 'sam' });
  expect(readMe()).toEqual({ handle: 'sam' });

  kept['u:sam:me'] = JSON.stringify({ api: `${API_VERSION}-old`, answer: { handle: 'sam' } });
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
