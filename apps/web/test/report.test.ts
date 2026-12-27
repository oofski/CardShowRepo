import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type * as reports from '../src/report.ts';

const ORIGIN = 'https://app.example.com';
const SAFARI =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1';

let sent: { url: string; init: RequestInit & { body: string } }[];
let ours: typeof reports;
const report = (error: unknown) => ours.report(error);

beforeEach(async () => {
  sent = [];
  vi.stubGlobal('location', { origin: ORIGIN, href: `${ORIGIN}/items/4711?q=secret` });
  vi.stubGlobal('navigator', { userAgent: SAFARI });
  vi.stubGlobal('addEventListener', () => {});
  vi.stubGlobal('fetch', async (url: string, init: RequestInit & { body: string }) => {
    sent.push({ url, init });
    return new Response();
  });
  vi.resetModules();
  ours = await import('../src/report.ts');
  ours.startReports({
    settings: {
      appEnv: 'production',
      release: 'abc',
      sentryDsn: 'https://key@sentry.example.com/sub/42',
    },
    screen: () => '/items/{itemId}',
  });
});
afterEach(() => vi.unstubAllGlobals());

function errorWith(name: string, message: string, stack: string, more: object = {}): Error {
  return Object.assign(new Error(message), { name, stack, ...more });
}
const eventOf = () =>
  JSON.parse(sent[0]?.init.body.split('\n')[2] ?? '') as Record<string, unknown> & {
    exception: { values: { type: string; value: string; stacktrace: { frames: object[] } }[] };
    tags: Record<string, string>;
  };

it('sends facts about the code to our project, and nothing of the page or the person', () => {
  const secret = 'jordan@example.com paid $380';
  report(
    errorWith(
      'TypeError',
      `${secret}\n    at read (${ORIGIN}/_next/static/chunks/in-the-message.js?${secret}:1:1)`,
      `TypeError: ${secret}
    at load (${ORIGIN}/_next/static/chunks/0a~b_c-d.js:1:2345)
    at async ${ORIGIN}/_next/static/chunks/main.js:7:8
    at https://other.example.com/x.js:1:1
    at ${ORIGIN}/items/4711?q=${secret}:3:4`,
      { cause: new Error(secret), userId: 'u-4711' },
    ),
  );
  expect(sent).toHaveLength(1);
  expect(sent[0]?.url).toBe(
    'https://sentry.example.com/sub/api/42/envelope/?sentry_version=7&sentry_key=key',
  );
  // A type that needs no question first, and that works while the page closes.
  expect(sent[0]?.init).toMatchObject({ method: 'POST', keepalive: true });
  expect(eventOf()).toMatchObject({
    platform: 'javascript',
    environment: 'production',
    release: 'abc',
    sdk: { settings: { infer_ip: 'never' } },
    tags: { service: 'web', screen: '/items/{itemId}' },
    contexts: { browser: { name: 'Safari', version: '26.1' } },
  });
  const [value] = eventOf().exception.values;
  expect(value).toEqual({
    type: 'TypeError',
    value: '[message removed]',
    stacktrace: {
      // The last one is where it happened.
      frames: [
        expect.objectContaining({ filename: `${ORIGIN}/_next/static/chunks/main.js`, lineno: 7 }),
        {
          filename: `${ORIGIN}/_next/static/chunks/0a~b_c-d.js`,
          function: 'load',
          lineno: 1,
          colno: 2345,
          in_app: true,
        },
      ],
    },
  });
  const all = JSON.stringify(sent);
  for (const part of ['jordan', '$380', '4711', 'secret', 'in-the-message']) {
    expect(all).not.toContain(part);
  }
});

it('reads the stack of Safari, and keeps the wordings that quote no value', () => {
  report(
    errorWith(
      'TypeError',
      "undefined is not an object (evaluating 'e.price.cents')",
      `render@${ORIGIN}/_next/static/chunks/main.js:1:22\n@${ORIGIN}/_next/static/chunks/main.js:3:4`,
    ),
  );
  const [value] = eventOf().exception.values;
  expect(value?.value).toBe("undefined is not an object (evaluating 'e.price.cents')");
  expect(value?.stacktrace.frames).toMatchObject([{ function: '?' }, { function: 'render' }]);
});

it('names an error of React by its number only', () => {
  const message = 'Minified React error #418; visit https://react.dev/errors/418?args[]=Jordan';
  report(errorWith('Error', message, ''));
  expect(eventOf().exception.values[0]?.value).toBe('Minified React error #418');
  expect(JSON.stringify(sent)).not.toContain('Jordan');
});

it('says nothing about refusals and lost connections, and sends the number of a 500 along', () => {
  report(errorWith('ApiError', 'x', '', { status: 409, requestId: 'r1' }));
  report(errorWith('ApiError', 'x', '', { status: 0 }));
  report(errorWith('AuthError', 'x', '', { status: 400 }));
  report(new DOMException('x', 'AbortError'));
  expect(sent).toHaveLength(0);
  report(errorWith('ApiError', 'x', '', { status: 500, requestId: 'r-500' }));
  expect(eventOf().tags).toMatchObject({ requestId: 'r-500' });
});

it('sends each problem once, and ten at most', () => {
  for (let line = 1; line <= 20; line += 1) {
    const stack = `x@${ORIGIN}/_next/static/chunks/main.js:${line}:1`;
    report(errorWith('Error', 'x', stack));
    report(errorWith('Error', 'x', stack));
  }
  expect(sent).toHaveLength(10);
  report('a text that somebody has thrown');
  expect(JSON.stringify(sent)).not.toContain('somebody');
});

it('is silent without an address at Sentry', async () => {
  vi.resetModules();
  const fresh = await import('../src/report.ts');
  fresh.report(new Error('x'));
  const settings = { appEnv: 'local', release: 'local', sentryDsn: undefined } as const;
  fresh.startReports({ settings, screen: () => '' });
  fresh.report(new Error('x'));
  expect(sent).toHaveLength(0);
});

it.each([
  ['Chrome/143.0.0.0 Mobile Safari/537.36', 'Chrome', '143.0'],
  ['SamsungBrowser/28.0 Chrome/130.0.0.0 Mobile Safari/537.36', 'SamsungBrowser', '28.0'],
  ['Chrome/143.0.0.0 Safari/537.36 Edg/143.1.2.3', 'Edg', '143.1'],
  ['CriOS/143.0.1 Mobile/15E148 Safari/604.1', 'CriOS', '143.0'],
  ['Gecko/20100101 Firefox/140.0', 'Firefox', '140.0'],
  // The app on the home screen of an iPhone.
  ['(iPhone; CPU iPhone OS 26_1 like Mac OS X) Mobile/15E148', 'iOS', '26.1'],
  ['my name is Jordan', 'Other', ''],
])('knows the browser of %s', (agent, name, version) => {
  expect(ours.browserOf(`Mozilla/5.0 ${agent}`)).toEqual({ name, version });
});
