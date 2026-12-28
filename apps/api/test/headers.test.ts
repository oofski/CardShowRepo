import type { AddressInfo } from 'node:net';
import { gunzipSync } from 'node:zlib';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderOpenApi } from '../src/openapi.ts';
import { buildBareApp } from './bare-app.ts';
import { APP_ORIGIN, LOCAL } from './test-api.ts';

const LONG = { text: 'Jordan '.repeat(1_000) };

let app: Awaited<ReturnType<typeof buildBareApp>>['app'];
beforeEach(async () => {
  const limits = { ...LOCAL.limits, address: [{ max: 3, seconds: 60 }] };
  ({ app } = await buildBareApp({ limits }));
  app.get('/long', async () => LONG);
  app.get('/short', async () => ({ text: 'Jordan' }));
  app.get('/packed', (_req, reply) =>
    reply.header('content-encoding', 'br').type('text/plain').send('x'.repeat(5_000)),
  );
  app.get('/broken', () => Promise.reject(new Error('broken')));
  app.delete('/gone', (_req, reply) => reply.code(204).send());
  app.post('/takes-json', async () => ({ ok: true }));
});
afterEach(() => app.close());

const ONLY_DATA = {
  'cache-control': 'no-store',
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'strict-transport-security': 'max-age=31536000',
  vary: 'origin, accept-encoding',
};

describe('every answer', () => {
  it('says that it is only data, and that nobody may keep it', async () => {
    const post = (type: string, payload: string) =>
      app.inject({
        method: 'POST',
        url: '/takes-json',
        headers: { 'content-type': type },
        payload,
      });
    const answers = [
      await app.inject('/health'),
      await app.inject('/v1/me'),
      await app.inject('/nowhere'),
      await app.inject('/v1/nowhere'),
      await app.inject('/%zz'),
      await app.inject('/broken'),
      await app.inject({ method: 'DELETE', url: '/gone' }),
      await post('text/plain', 'hello'),
      await post('application/json', JSON.stringify('x'.repeat(70_000))),
      await app.inject('/v1/me'),
      await app.inject('/v1/me'),
      await app.inject('/v1/me'),
    ];
    expect(answers.map(({ statusCode }) => statusCode)).toEqual([
      200, 401, 404, 404, 400, 500, 204, 415, 413, 401, 401, 429,
    ]);
    for (const { headers } of answers) {
      expect(headers).toMatchObject(ONLY_DATA);
      expect(headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    }
  });

  it('is the same for robots, who are told to read nothing here', async () => {
    const answer = await app.inject('/robots.txt');
    expect([answer.statusCode, answer.body]).toEqual([200, 'User-agent: *\nDisallow: /\n']);
    expect(answer.headers).toMatchObject({
      ...ONLY_DATA,
      'content-type': 'text/plain; charset=utf-8',
    });
    expect(await renderOpenApi(app)).not.toContain('robots');
    // The website shares its address with /v1 alone, and answers this one itself.
    expect((await app.inject('/v1/robots.txt')).statusCode).toBe(404);
  });

  it('leaves the page of the documentation as it is', async () => {
    const page = await app.inject('/documentation/');
    expect(page.statusCode).toBe(200);
    expect(page.headers).toMatchObject({ 'x-content-type-options': 'nosniff' });
    expect(page.headers['content-security-policy']).toBeUndefined();
    // An address that only looks like it is unknown like all others.
    expect((await app.inject('/documentation-of-something')).headers).toMatchObject(ONLY_DATA);
  });
});

it('gives nobody minutes to send a request, or to read an answer', () => {
  const { headersTimeout, requestTimeout, timeout } = app.server;
  expect([headersTimeout, requestTimeout, timeout]).toEqual([10_000, 30_000, 60_000]);
});

it('refuses reading while unread answers take too much memory, and never a write', async () => {
  const statusOf = async (method: 'GET' | 'POST', url: string) =>
    (await app.inject({ method, url })).statusCode;
  const memory = vi.spyOn(process, 'memoryUsage');
  memory.mockReturnValue({ ...process.memoryUsage(), arrayBuffers: 300 * 1024 * 1024 });
  // Without a token this write gets to the next question, which is who asks.
  expect([await statusOf('GET', '/v1/settings'), await statusOf('POST', '/v1/me/terms')]).toEqual([
    503, 401,
  ]);
  memory.mockRestore();
  expect(await statusOf('GET', '/v1/settings')).toBe(200);
});

describe('a page that calls the API from a browser', () => {
  const ask = (origin: string, method: 'OPTIONS' | 'GET' = 'OPTIONS', url = '/v1/me') =>
    app.inject({
      method,
      url,
      headers: {
        origin,
        ...(method === 'OPTIONS' && {
          'access-control-request-method': 'POST',
          'access-control-request-headers': 'authorization,content-type',
        }),
      },
    });
  const allowed = (headers: Record<string, unknown>) =>
    Object.keys(headers).filter((name) => name.startsWith('access-control-'));

  it('may do so when it is the web app', async () => {
    const answer = await ask(APP_ORIGIN);
    expect([answer.statusCode, answer.body]).toEqual([204, '']);
    expect(answer.headers).toMatchObject({
      ...ONLY_DATA,
      'access-control-allow-origin': APP_ORIGIN,
      'access-control-allow-headers': 'authorization, content-type',
      'access-control-max-age': '7200',
    });
    // Nobody signs in with a cookie, so a browser must not send any.
    expect(answer.headers['access-control-allow-credentials']).toBeUndefined();
    const { paths } = JSON.parse(await renderOpenApi(app)) as { paths: Record<string, object> };
    const methods = new Set(Object.values(paths).flatMap((path) => Object.keys(path)));
    const mayUse = String(answer.headers['access-control-allow-methods']).toLowerCase().split(', ');
    expect([...methods].filter((method) => !mayUse.includes(method))).toEqual([]);

    // Also a refusal, or the app could not read why.
    for (const url of ['/v1/me', '/nowhere', '/broken', '/%zz']) {
      const { headers } = await ask(APP_ORIGIN, 'GET', url);
      expect(headers).toMatchObject({
        'access-control-allow-origin': APP_ORIGIN,
        'access-control-expose-headers': 'date, retry-after, x-request-id',
      });
    }
  });

  it('may not when it is any other page', async () => {
    for (const origin of [
      'https://evil.example',
      `${APP_ORIGIN}.evil.example`,
      `${APP_ORIGIN}:8443`,
      'http://app.example.com',
      'null',
    ]) {
      const asked = await ask(origin);
      expect([asked.statusCode, allowed(asked.headers)]).toEqual([404, []]);
      expect(allowed((await ask(origin, 'GET', '/health')).headers)).toEqual([]);
    }
  });

  it('is not counted for asking whether it may', async () => {
    const answers = await Promise.all(Array.from({ length: 20 }, () => ask(APP_ORIGIN)));
    expect(answers.filter(({ statusCode }) => statusCode !== 204)).toEqual([]);
    expect((await ask(APP_ORIGIN, 'GET')).statusCode).toBe(401);
  });
});

describe('a long answer', () => {
  it('is packed for whoever can read it', async () => {
    const plain = await app.inject('/long');
    expect(plain.headers['content-encoding']).toBeUndefined();
    expect(plain.json()).toEqual(LONG);
    for (const accepted of ['gzip', 'br, gzip;q=0.5', 'deflate,GZIP ; q=1']) {
      const packed = await app.inject({ url: '/long', headers: { 'accept-encoding': accepted } });
      expect(packed.headers).toMatchObject({
        ...ONLY_DATA,
        'content-encoding': 'gzip',
        'content-length': String(packed.rawPayload.length),
      });
      expect(packed.rawPayload.length).toBeLessThan(200);
      expect(JSON.parse(gunzipSync(packed.rawPayload).toString())).toEqual(LONG);
    }
    for (const accepted of ['br', 'gzip;q=0', 'gzip; q=0.0, br', 'xgzip', '']) {
      const { headers } = await app.inject({
        url: '/long',
        headers: { 'accept-encoding': accepted },
      });
      expect(headers['content-encoding']).toBeUndefined();
    }
  });

  it('is never packed twice, and what is short or empty stays as it is', async () => {
    const ask = async (url: string, method: 'GET' | 'DELETE' | 'HEAD' = 'GET') =>
      app.inject({ method, url, headers: { 'accept-encoding': 'gzip' } });
    const twice = await ask('/packed');
    expect([twice.headers['content-encoding'], twice.body.length]).toEqual(['br', 5_000]);
    expect((await ask('/short')).headers['content-encoding']).toBeUndefined();
    const gone = await ask('/gone', 'DELETE');
    expect([gone.headers['content-encoding'], gone.rawPayload.length]).toEqual([undefined, 0]);
    const [head, get] = [await ask('/long', 'HEAD'), await ask('/long')];
    expect(head.rawPayload.length).toBe(0);
    expect(head.headers['content-length']).toBe(get.headers['content-length']);
  });

  it('arrives over a real connection, also the document that the page of the documentation reads', async () => {
    await app.listen({ host: '127.0.0.1', port: 0 });
    const url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
    for (const path of ['/long', '/documentation/json']) {
      const response = await fetch(url + path); // asks for gzip and reads it by itself
      expect(response.headers.get('content-encoding')).toBe('gzip');
      expect(Object.keys((await response.json()) as object)).not.toEqual([]);
    }
  });
});
