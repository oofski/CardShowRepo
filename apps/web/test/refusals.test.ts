import { readdirSync, readFileSync } from 'node:fs';

import { expect, test } from 'vitest';

import { ApiError, type Route } from '../src/api/call.ts';
import { issueText, otherText, problemsOf, refusalText, waitText } from '../src/api/refusals.ts';
import texts from '../src/text/problems.json';
import refusals from '../src/text/refusals.json';
import { API } from './api-document.ts';

type Words = string | { text: string; plain?: string; todo?: { label: string; href: string } };
const { codes, fields, ...others } = { ...refusals, ...texts } as Record<
  string,
  Record<string, Words>
>;
const groups = { codes, fields, ...others };
const textOf = (words: Words) => (typeof words === 'string' ? words : words.text);
const plainOf = (words: Words) => (typeof words === 'string' ? undefined : words.plain);
/** The code of an entry, which can stand behind a route or the path of a field. */
const codeOf = (key: string) => key.split(' ').at(-1) ?? '';
const known = new Set(
  Object.values(groups).flatMap((group) => Object.keys(group ?? {}).map(codeOf)),
);

/** Written with an underscore, and no reason for a refusal that a person can read. */
const NOT_FOR_PEOPLE: Record<string, string> = {
  signed_in: 'who may use a route',
  seller_owner: 'who may use a route',
  seller_member: 'who may use a route',
  upc_a: 'a kind of barcode',
  upc_e: 'a kind of barcode',
  invalid_signature: 'only Stripe calls that route',
  web_push: 'a field of a message to a phone',
  signed_out: 'the app forgets the sign-in, and shows nothing',
};
/** What a field can lack, in the words of the library that checks it. For these the text is "Please check this". */
const FALLS_BACK = ['unrecognized_keys', 'invalid_union', 'not_multiple_of', 'custom'];

test('every code that the document of the API names has a text', () => {
  const values = new Set<string>();
  const collect = (node: unknown): void => {
    if (Array.isArray(node)) node.forEach(collect);
    else if (typeof node === 'object' && node !== null) {
      const { enum: choices, const: only, properties } = node as Record<string, unknown>;
      for (const one of [choices, only, Object.keys(properties ?? {})].flat()) {
        if (typeof one === 'string') values.add(one);
      }
      Object.values(node).forEach(collect);
    }
  };
  collect(JSON.parse(readFileSync(new URL('../../api/openapi.json', import.meta.url), 'utf8')));
  const said = [API.description, ...Object.values(API.routes).map((one) => one.description)];
  const words = said.flatMap((text) => text.match(/\b[a-z]+(?:_[a-z]+)+\b/g) ?? []);
  const missing = [...new Set(words)].filter(
    (word) => !known.has(word) && !values.has(word) && !(word in NOT_FOR_PEOPLE),
  );
  expect(missing).toEqual([]);
});

test('and so has every code in the source of the API', () => {
  const folder = new URL('../../api/src/', import.meta.url);
  const found = new Set<string>();
  const thrown =
    /(?:HttpError\(\s*\d+,\s*|conflict\(\s*|refused\(\s*|denied\(\s*|bad(?:Field|Query)\(\s*[^,]+,\s*|issue: )'([a-z_]+)'/g;
  for (const file of readdirSync(folder, { recursive: true, encoding: 'utf8' })) {
    if (!file.endsWith('.ts')) continue;
    for (const [, code] of readFileSync(new URL(file, folder), 'utf8').matchAll(thrown)) {
      found.add(code ?? '');
    }
  }
  expect(found.size).toBeGreaterThan(80); // or the pattern above finds nothing any more
  // Two that are also codes of an offer have another name in our list.
  const names: Record<string, string> = { too_big: 'field_too_big', too_small: 'field_too_small' };
  const missing = [...found].filter(
    (code) => !known.has(names[code] ?? code) && !(code in NOT_FOR_PEOPLE),
  );
  expect(missing).toEqual([]);
});

test('an entry for a route or a field names one that exists', () => {
  const routes = Object.keys(codes ?? {}).filter((key) => key.includes(' '));
  expect(routes.length).toBeGreaterThan(10);
  expect(
    routes.map((key) => key.slice(0, key.lastIndexOf(' '))).filter((one) => !(one in API.routes)),
  ).toEqual([]);
});

/** Numbers that do not come from packages/config/src/business.ts, so they cannot become wrong there. */
const MAY_HAVE_NUMBERS = [
  '/handle invalid_format',
  '/postalCode invalid_format',
  'not_a_year',
  'not_a_serial',
  'not_a_maker_code',
  'not_a_table',
  'too_many_tables',
  'excel_file', // UTF-8
  'not_an_amount',
  'looks_like_a_serial',
  'one_copy_only',
];

test('no text has a limit, a price or a time that stands in the configuration', () => {
  const withNumbers = Object.values(groups).flatMap((group) =>
    Object.entries(group ?? {})
      .filter(([, words]) => /\d/.test(textOf(words) + (plainOf(words) ?? '')))
      .map(([key]) => key),
  );
  expect(withNumbers.filter((key) => !MAY_HAVE_NUMBERS.includes(key))).toEqual([]);
});

test('every text reads well without the words that the app may not know', () => {
  const withGaps = [codes, fields]
    .flatMap((group) => Object.values(group ?? {}))
    .filter((words) => textOf(words).includes('{'));
  expect(withGaps.length).toBeGreaterThan(10);
  for (const words of withGaps) expect(plainOf(words)).toMatch(/^[A-Z][^{]+[.?]$/);
});

test('the texts are plain: no code, no shouting, no excuses', () => {
  for (const words of Object.values(groups).flatMap((group) => Object.values(group ?? {}))) {
    const text = textOf(words).replaceAll(/\{\w+\}/g, '');
    expect(text).not.toMatch(/\w_\w|!|\b(?:sorry|unfortunately|invalid)\b/i);
    expect(text.length).toBeLessThan(190);
  }
});

const ROUTE: Route = 'POST /v1/items/{itemId}/offers';
const refuse = (
  code: string,
  more: { route?: Route; status?: number; details?: ApiError['details']; waitMs?: number } = {},
) => {
  const { route = ROUTE, status = 409, details, waitMs } = more;
  const error = new ApiError(
    route,
    status,
    { code, message: 'From the API', requestId: 'req-42', ...(details && { details }) },
    waitMs,
  );
  return refusalText(route, error);
};

test('the text for the route comes first, then the one for the code, then what the API says', () => {
  expect(refuse('on_hold').text).toBe('Somebody has this card on hold right now.');
  expect(refuse('on_hold', { route: 'POST /v1/offers/{offerId}/accept' }).text).toBe(
    'This card is on hold for another buyer already.',
  );
  expect(refuse('a_code_from_next_year')).toEqual({ text: 'From the API' });
});

test('fills in what is known, and says it without that otherwise', () => {
  const error = new ApiError(ROUTE, 409, { code: 'above_price' });
  expect(refusalText(ROUTE, error).text).toBe('An offer cannot be higher than the price.');
  expect(refusalText(ROUTE, error, { price: '$420' }).text).toBe(
    'The price is $420. An offer cannot be higher.',
  );
  const details = [{ path: '/card/player', issue: 'other_player', known: 'Dre Holloway' }];
  expect(refuse('catalog_conflict', { details }).text).toBe(
    'This number belongs to another card: Dre Holloway. Is it that one?',
  );
});

test('the number for our support is only there when something is broken', () => {
  expect(refuse('internal_error', { status: 500 }).text).toContain('req-42');
  for (const code of ['on_hold', 'not_found', 'forbidden', 'unavailable']) {
    expect(refuse(code).text).not.toContain('req-42');
  }
});

test('a long wait has a time of day, and a short one counts down', () => {
  const wait = { status: 429, waitMs: 72 * 60_000 };
  expect(refuse('too_many_requests', wait).text).toMatch(
    /^That was a lot in a short time\. You can go on at (?:\w{3} )?\d{1,2}:\d{2} [AP]M\.$/,
  );
});

test.each([
  [429, 'too_many_requests', 'Too many at once. We go on by ourselves in 12 s.'],
  [0, 'offline', 'No connection. We try again in 12 s.'],
  [503, 'unavailable', 'The app is very busy. We try again in 12 s.'],
  [500, 'internal_error', 'The app is very busy. We try again in 12 s.'],
])('while the app waits after %i %s it says so', (status, code, text) => {
  expect(waitText({ status, code }, 12)).toBe(text);
  expect(waitText({ status, code })).toBe(text.replace(' in 12 s', '')); // for a screen reader
});

test('what is only read has no fields, so its refusal says what to do', () => {
  const details = (path: string) => [{ path, issue: 'too_big' }];
  const read = (route: Route, path: string) =>
    refuse('invalid_request', { route, status: 400, details: details(path) });
  expect(read('GET /v1/listings', '/q')).toEqual({
    text: 'We cannot search for that. Change it, or start again.',
    todo: { label: 'Start again', href: '' },
  });
  expect(read('GET /v1/listings/{itemId}', '/itemId').text).toBe('This is not here any more.');
  expect(read('POST /v1/threads', '/itemId').text).toBe('Please check what you typed.');
});

test('says what nobody knows after a lost answer', () => {
  expect(refuse('offline', { status: 0 }).text).toBe(
    'No connection. Try again when you are back online.',
  );
  expect(refuse('offline', { status: 0, route: 'POST /v1/shows' }).text).toBe(
    'We do not know whether that arrived. Look at the list before you try again.',
  );
});

test('a refusal that has a way out names it', () => {
  expect(refuse('plan_limit').todo).toEqual({ label: 'See the plan', href: '/seller/plan' });
  expect(refuse('account_suspended', { status: 403 }).todo?.href).toBe('/account/notices');
});

test('a full plan has the word of the button in the inventory, also with its number', () => {
  const error = new ApiError(ROUTE, 409, { code: 'plan_limit' });
  expect(refusalText(ROUTE, error, { limit: 50 }).text).toBe(
    'Your plan has room for 50 published cards. Take one down, or sell one.',
  );
  expect(refusalText(ROUTE, error).text).toBe(
    'Your plan has no room for one more card. Take one down, or sell one.',
  );
});

test('puts the text of each issue under its field', () => {
  const error = new ApiError('POST /v1/me', 400, {
    code: 'invalid_request',
    details: [
      { path: '/handle', issue: 'invalid_format' },
      { path: '/displayName', issue: 'reserved_name' },
      { path: '/priceCents', issue: 'too_big' },
      { path: '/note', issue: 'too_big' },
      { path: '/other', issue: 'an_issue_from_next_year' },
    ],
  });
  const problems = problemsOf(error);
  expect(problems('/handle')).toBe('3 to 20 small letters, numbers and _');
  expect(problems('/displayName')).toMatch(/^This name looks like one of ours/);
  expect(problems('/priceCents')).toBe('This is more than $10,000,000.');
  expect(problems('/note')).toBe('This is too long.');
  expect(problems('/other')).toBe('Please check this.');
  expect(problems('/nothing')).toBeUndefined();
  expect(
    problemsOf(new ApiError('POST /v1/me', 409, { code: 'handle_taken' }))('/handle'),
  ).toBeUndefined();
  for (const issue of FALLS_BACK) expect(issueText('/any', issue)).toBe('Please check this.');
});

test('has words for a list of cards and for photos', () => {
  expect(otherText('file', 'wrong_quote', { row: 14 })).toBe(
    'There is a quote mark too many in row 14.',
  );
  expect(otherText('photo', 'heic')).toMatch(/camera in the app/);
  expect(otherText('cells', 'a_new_one')).toBe('Please check this.');
});
