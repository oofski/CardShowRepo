import { once } from 'node:events';
import { readdir, readFile } from 'node:fs/promises';
import { Agent, request as httpRequest } from 'node:http';
import { type AddressInfo, connect } from 'node:net';
import { setTimeout } from 'node:timers/promises';

import { PaymentsOffError, ProviderUnavailableError } from '@app/providers';
import { DrizzleQueryError } from 'drizzle-orm/errors';
import { DatabaseError } from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { DENIALS } from '../src/access.ts';
import { BusyError, errorBodySchema, HttpError, TooManyRequestsError } from '../src/errors.ts';
import { renderOpenApi } from '../src/openapi.ts';
import { buildBareApp } from './bare-app.ts';

let app: Awaited<ReturnType<typeof buildBareApp>>['app'];
let reportError: Awaited<ReturnType<typeof buildBareApp>>['reportError'];
let logs: () => string;
let isDatabaseReady: boolean;

beforeEach(async () => {
  isDatabaseReady = true;
  ({ app, reportError, logs } = await buildBareApp({
    isDatabaseReady: async () => isDatabaseReady,
  }));
});
afterEach(async () => {
  await app.close();
});

describe('health checks', () => {
  it('GET /health answers without looking at the database', async () => {
    isDatabaseReady = false;
    const response = await app.inject('/health');
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ok' });
  });

  it('GET /ready follows the database', async () => {
    isDatabaseReady = false;
    const notReady = await app.inject('/ready');
    expect(notReady.statusCode).toBe(503);
    expect(notReady.json()).toEqual({ status: 'not_ready', reason: 'database' });
  });

  it('logs only the checks that fail', async () => {
    await app.inject('/health');
    expect(logs()).toBe('');
    isDatabaseReady = false;
    await app.inject('/ready');
    expect(logs()).toContain('the database does not answer');
  });
});

describe('errors', () => {
  /** Every error has this body, and its request id is in the header and in the log. */
  function expectError(
    response: Awaited<ReturnType<typeof app.inject>>,
    status: number,
    code: string,
  ) {
    expect(response.statusCode).toBe(status);
    const { error } = errorBodySchema.strict().parse(response.json());
    expect(error.code).toBe(code);
    expect(response.headers['x-request-id']).toBe(error.requestId);
    expect(logs()).toContain(error.requestId);
    return error;
  }

  beforeEach(() => {
    app.post(
      '/items/:id',
      { schema: { body: z.strictObject({ priceCents: z.int().nonnegative() }) } },
      async () => ({ ok: true }),
    );
    app.get(
      '/broken-response',
      { schema: { response: { 200: z.record(z.string(), z.uuid()) } } },
      () => Promise.resolve({ 'SECRET-key': 'SECRET' }),
    );
    app.get('/throw/:what', async (req) => {
      const { what } = req.params as { what: string };
      if (what === 'conflict') throw new HttpError(409, 'item_reserved', 'The item is reserved');
      if (what === 'null') throw null; // oxlint-disable-line typescript/only-throw-error
      if (what === 'busy') throw new BusyError();
      if (what === 'often') throw new TooManyRequestsError(7);
      if (what === 'away') throw new ProviderUnavailableError('Supabase', new Error('SECRET'));
      if (what === 'off') throw new PaymentsOffError();
      if (what === 'locked') {
        const error = new DatabaseError('SECRET', 6, 'error');
        throw new DrizzleQueryError('SECRET', [], Object.assign(error, { code: '55P03' }));
      }
      // Shaped like an error from a payment provider's library.
      throw Object.assign(new Error('SECRET'), { statusCode: 402, code: 'card_declined' });
    });
  });

  it('returns 404 for an unknown route', async () => {
    expectError(await app.inject('/nowhere?token=SECRET'), 404, 'not_found');
  });

  it('says which field of a request is wrong', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/items/1',
      payload: { priceCents: -1 },
    });
    const error = expectError(response, 400, 'invalid_request');
    expect(error.details).toEqual([{ path: '/priceCents', issue: 'too_small' }]);
    expect(reportError).not.toHaveBeenCalled();
  });

  it('returns 400 for a body that is not JSON', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/items/1',
      headers: { 'content-type': 'application/json' },
      payload: '{"priceCents": SECRET',
    });
    expect(expectError(response, 400, 'invalid_request').message).toContain('not valid JSON');
  });

  it('returns 400 for a malformed URL without repeating it', async () => {
    const response = await app.inject('/%zz?token=SECRET');
    expectError(response, 400, 'invalid_request');
    expect(response.body).not.toContain('SECRET');
  });

  it('passes our own errors on to the client', async () => {
    const response = await app.inject('/throw/conflict');
    const { requestId } = expectError(response, 409, 'item_reserved');
    expect(response.json()).toEqual({
      error: { code: 'item_reserved', message: 'The item is reserved', requestId },
    });
    expect(reportError).not.toHaveBeenCalled();
  });

  it.each([
    ['busy', 503, 'unavailable', '2', 0],
    ['often', 429, 'too_many_requests', '7', 0],
    ['off', 409, 'payments_off', undefined, 0],
    ['away', 503, 'unavailable', '5', 1],
    ['locked', 503, 'unavailable', '5', 1],
  ])('says when to try again: %s', async (what, status, code, seconds, reports) => {
    const response = await app.inject(`/throw/${what}`);
    expectError(response, status, code);
    expect(response.headers['retry-after']).toBe(seconds);
    expect(reportError).toHaveBeenCalledTimes(reports);
    expect(response.body + logs()).not.toContain('SECRET');
  });

  it.each([
    [1, '1 second'],
    [59, '59 seconds'],
    [60, '1 minute'],
    [61, '2 minutes'],
    [4_320, '72 minutes'], // a report too much in a day
  ])('tells a person how long to wait: %i', (seconds, words) => {
    const { message } = new TooManyRequestsError(seconds);
    expect(message).toBe(`Too many requests. Try again in ${words}`);
  });

  it('reports an outage ten times, and not once for each request', async () => {
    const statuses = await Promise.all(
      Array.from({ length: 100 }, async () => (await app.inject('/throw/away')).statusCode),
    );
    expect(new Set(statuses)).toEqual(new Set([503]));
    expect(reportError).toHaveBeenCalledTimes(10);
    expect(logs().match(/"msg":"request failed"/g)).toHaveLength(100);
    // Something else that goes wrong at the same moment is still heard of.
    await app.inject('/throw/locked');
    await app.inject('/throw/provider');
    expect(reportError).toHaveBeenCalledTimes(12);
  });

  it('writes the code of a refusal into the one line of the request', async () => {
    const codes = async (url: string) => {
      const before = logs().length;
      await app.inject(url);
      const lines = logs().slice(before).trim().split('\n');
      const parsed = lines.map((line) => JSON.parse(line) as { msg: string; code?: string });
      return parsed.map(({ msg, code }) => [msg, code]);
    };
    expect(await codes('/throw/conflict')).toEqual([['request completed', 'item_reserved']]);
    expect(await codes('/throw/often')).toEqual([['request completed', 'too_many_requests']]);
    expect(await codes('/nowhere')).toEqual([['request completed', 'not_found']]);
    expect(await codes('/documentation/')).toEqual([['request completed', undefined]]);
  });

  it('does not report a client that disconnects while it sends a request', async () => {
    await app.listen({ host: '127.0.0.1', port: 0 });
    const socket = connect((app.server.address() as AddressInfo).port, '127.0.0.1');
    socket.write(
      'POST /items/1 HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n{',
    );
    await once(socket, 'connect');
    await setTimeout(100);
    socket.destroy();
    await expect.poll(logs).toContain('request_aborted');
    expect(reportError).not.toHaveBeenCalled();
  });

  it.each(['/throw/provider', '/throw/null', '/broken-response'])(
    'hides and reports an unexpected error: %s',
    async (url) => {
      const response = await app.inject(url);
      const error = expectError(response, 500, 'internal_error');
      expect(response.body).not.toContain('SECRET');
      expect(reportError).toHaveBeenCalledTimes(1);
      expect(reportError.mock.lastCall?.[1]).toEqual({
        requestId: error.requestId,
        method: 'GET',
        route: url.startsWith('/throw') ? '/throw/:what' : url,
      });
    },
  );

  it('never logs what a client sent', async () => {
    await app.inject({
      method: 'POST',
      url: '/items/SECRET-path?email=SECRET-query',
      headers: { authorization: 'Bearer SECRET-token', cookie: 'sid=SECRET-cookie' },
      payload: { priceCents: 'SECRET-value', 'SECRET-key': 1 },
    });
    await app.inject('/nowhere/SECRET?token=SECRET');
    await app.inject('/%zz?token=SECRET');
    await app.inject('/throw/provider?token=SECRET');
    await app.inject('/broken-response?token=SECRET');
    await sendRaw('GET / HTTP/1.1\r\nAuthorization: SECRET\r\nBroken header\r\n\r\n');

    expect(logs()).toContain('"route":"/items/:id"');
    expect(logs()).not.toContain('SECRET');
  });

  /** Sends bytes that no HTTP client would send. */
  async function sendRaw(text: string): Promise<void> {
    await app.listen({ host: '127.0.0.1', port: 0 });
    const socket = connect((app.server.address() as AddressInfo).port, '127.0.0.1');
    socket.resume();
    socket.end(text);
    await once(socket, 'close');
  }
});

describe('request ids', () => {
  it('ignores an id that the client sends', async () => {
    const response = await app.inject({ url: '/health', headers: { 'x-request-id': 'mine' } });
    expect(response.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('closing', () => {
  it('finishes a request in progress, then closes the connection that a client keeps open', async () => {
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    app.get('/slow', async () => {
      started.resolve();
      await finish.promise;
      return { ok: true };
    });
    await app.listen({ host: '127.0.0.1', port: 0 });

    const agent = new Agent({ keepAlive: true });
    const { port } = app.server.address() as AddressInfo;
    const request = httpRequest({ host: '127.0.0.1', port, path: '/slow', agent });
    const responded = once(request, 'response');
    request.end();
    await started.promise;

    const startedAt = performance.now();
    const closed = app.close();
    // Only now does the client's connection become idle, after close() has looked for idle ones.
    await expect.poll(() => app.server.listening).toBe(false);
    finish.resolve();
    const [response] = (await responded) as [NodeJS.ReadableStream & { statusCode: number }];
    response.resume();
    expect(response.statusCode).toBe(200);
    await closed; // takes 73 seconds without closeConnectionsOnShutdown()
    expect(performance.now() - startedAt).toBeLessThan(2_000);
    agent.destroy();
  });
});

describe('documentation', () => {
  it('is served', async () => {
    expect((await app.inject('/documentation/')).statusCode).toBe(200);
  });

  it('explains once every refusal that does not come from the work of a route', async () => {
    const source = await readFile(new URL('../src/access.ts', import.meta.url), 'utf8');
    const thrown = [...source.matchAll(/new HttpError\(\s*\d+,\s*'(\w+)'/g)].map(
      ([, code]) => code,
    );
    expect(thrown).toContain('seller_required');
    const always = ['sign_in_required', 'invalid_request', 'internal_error', 'unavailable'];
    const { info } = JSON.parse(await renderOpenApi(app)) as { info: { description: string } };
    for (const code of [...Object.keys(DENIALS), ...thrown, ...always]) {
      expect(info.description).toContain(` ${code}: `);
    }
  });

  it('names every code of a refusal, and says at each route with a 409 what that can be', async () => {
    const folder = new URL('../src/', import.meta.url);
    const names = await readdir(folder, { recursive: true });
    const sources = names.filter((name) => name.endsWith('.ts'));
    const files = await Promise.all(sources.map((name) => readFile(new URL(name, folder), 'utf8')));
    // Not those of one word, like "removed": they are in many sentences.
    const refusal =
      /(?:new HttpError\(\s*\d+,|(?:conflict|refused|denied|soldBefore)\()\s*'(\w+_\w+)'/g;
    const codes = files.flatMap((file) =>
      [...file.matchAll(refusal)].flatMap(([, code]) => code ?? []),
    );
    expect(codes).toContain('handle_taken');
    const isIn = (text: string) => (code: string) => new RegExp(`\\b${code}\\b`).test(text);
    const text = await renderOpenApi(app);
    expect(codes.filter((code) => !isIn(text)(code))).toEqual([]);

    const { paths } = JSON.parse(text) as {
      paths: Record<string, Record<string, { description?: string; responses: object }>>;
    };
    for (const [path, methods] of Object.entries(paths)) {
      for (const [method, { description = '', responses }] of Object.entries(methods)) {
        if (!('409' in responses)) continue;
        expect([method, path, codes.some(isIn(description))]).toEqual([method, path, true]);
      }
    }
  });

  it('says at every route who may use it, and what can always come back', async () => {
    const { paths } = JSON.parse(await renderOpenApi(app)) as {
      paths: Record<string, Record<string, { 'x-who'?: string; responses: object }>>;
    };
    const wrong = [];
    for (const [path, methods] of Object.entries(paths)) {
      if (!path.startsWith('/v1/')) continue;
      for (const [method, { 'x-who': who, responses }] of Object.entries(methods)) {
        const statuses = [400, 500, 503];
        if (path !== '/v1/webhooks/stripe') statuses.push(429);
        if (who !== 'anyone') statuses.push(401, 403);
        if (['post', 'put', 'patch'].includes(method)) statuses.push(413, 415);
        const missing = statuses.filter((status) => !(String(status) in responses));
        if (who === undefined || missing.length > 0) wrong.push([method, path, who, missing]);
      }
    }
    expect(wrong).toEqual([]);
    const whoMay = (path: string, method: string) => paths[path]?.[method]?.['x-who'];
    expect([
      whoMay('/v1/listings', 'get'),
      whoMay('/v1/me', 'get'),
      whoMay('/v1/bids', 'post'),
      whoMay('/v1/admin/overview', 'get'),
    ]).toEqual(['anyone', 'account', 'account, level 1', 'admin']);
  });

  it('calls a body required only when it cannot be left out', async () => {
    const file = JSON.parse(await renderOpenApi(app)) as {
      paths: Record<string, { post: { requestBody: { required: boolean } } }>;
    };
    const isRequired = (path: string) => file.paths[path]?.post.requestBody.required;
    expect(isRequired('/v1/offers/{offerId}/accept')).toBe(false);
    expect(isRequired('/v1/offers/{offerId}/counter')).toBe(true);
  });

  it('is not served when turned off', async () => {
    const { app: production } = await buildBareApp({ serveDocs: false });
    expect((await production.inject('/documentation/')).statusCode).toBe(404);
    expect((await production.inject('/documentation/json')).statusCode).toBe(404);
    await production.close();
  });
});
