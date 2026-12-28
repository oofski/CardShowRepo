import { beforeEach, expect, test, vi } from 'vitest';

import { keyOf, noteAnswered, noteSent } from '../src/api/unanswered.ts';
import { pretendBrowser } from './browser.ts';

const SAM = { session: '{"userId":"sam"}' };
beforeEach(() => {
  vi.useFakeTimers();
  return () => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  };
});
const hello = (clientId: string, body = 'Hello') =>
  keyOf('POST /v1/threads', { body: { clientId, itemId: 'i', body } });

test('the same thing keeps its id until there is an answer, whatever form it comes from', () => {
  const kept = pretendBrowser(SAM);
  expect(hello('a')).toBe(hello('b'));
  expect(noteSent(hello('a'), 'a')).toBe('a');
  expect(noteSent(hello('b'), 'b')).toBe('a');
  expect(noteSent(hello('c', 'Hello!'), 'c')).toBe('c');
  noteAnswered('a');
  expect(noteSent(hello('d'), 'd')).toBe('d');
  noteAnswered('c');
  noteAnswered('d');
  expect(kept).toEqual(SAM);
});

test('an hour later the same words are meant a second time', () => {
  pretendBrowser(SAM);
  noteSent(hello('a'), 'a');
  vi.advanceTimersByTime(3_600_000 - 1);
  expect(noteSent(hello('b'), 'b')).toBe('a');
  vi.advanceTimersByTime(3_600_000);
  expect(noteSent(hello('c'), 'c')).toBe('c');
});

test('it is kept under the name of the person, and nowhere for a stranger', () => {
  const kept = pretendBrowser(SAM);
  noteSent(hello('a'), 'a');
  expect(Object.keys(kept)).toEqual(['session', 'u:sam:unanswered']);
  const nobody = pretendBrowser();
  expect(noteSent(hello('a'), 'a')).toBe('a');
  expect(nobody).toEqual({});
});
