import { beforeEach, expect, test, vi } from 'vitest';

import { ApiError } from '../src/api/call.ts';
import first from '../src/text/first-refusals.json';
import refusals from '../src/text/refusals.json';

beforeEach(() => vi.resetModules());

const refused = (status: number, code: string) =>
  new ApiError('GET /v1/listings', status, { code, message: 'From the API', requestId: 'req-42' });

test('the few texts of the first page are the same as in the whole list', () => {
  expect(refusals).toMatchObject(first);
});

test('the first page knows what to say without a connection, and all the rest once it is here', async () => {
  const { loadTexts, refusalText, waitText } = await import('../src/api/refusal-text.ts');
  const textOf = (status: number, code: string) =>
    refusalText('GET /v1/listings', refused(status, code)).text;
  expect(textOf(0, 'offline')).toBe('No connection. Try again when you are back online.');
  expect(textOf(503, 'unavailable')).toBe('It still does not work. Try again.');
  expect(textOf(400, 'invalid_request')).toMatch(/^We cannot search for that\./);
  expect(textOf(500, 'internal_error')).toContain('req-42');
  expect(waitText({ status: 0, code: 'offline' }, 12)).toBe('No connection. We try again in 12 s.');
  expect(textOf(409, 'show_over')).toBe('From the API');
  await loadTexts();
  expect(textOf(409, 'show_over')).toBe('This show is over.');
});
