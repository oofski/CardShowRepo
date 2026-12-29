import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setImmediate } from 'node:timers/promises';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { Worker } from 'node:worker_threads';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { IN_A_CROWD } from '../src/server/connections.ts';
import { createReader, MOST_REQUESTS, pathOf } from '../src/server/reader.ts';

// The API of these tests answers when a test says so, and time passes only when a test lets it.

const DATA = { listings: [] };
const answerWith =
  (status: number, body: unknown = DATA, headers = {}) =>
  (response: ServerResponse) => {
    response.writeHead(status, { 'content-type': 'application/json', ...headers });
    response.end(typeof body === 'string' ? body : JSON.stringify(body));
  };
const refusal = { error: { code: 'not_found', message: 'Words', requestId: 'r' } };

/** One that goes on while everything in this thread stands still. Its thread ends with the tests. */
const OTHER_API = `
  const { parentPort } = require('node:worker_threads');
  const server = require('node:http').createServer((_, response) => response.end('{}'));
  server.listen(0, '127.0.0.1', () => parentPort.postMessage(server.address().port));
`;

let api: Server;
let apiUrl: string;
/** The addresses that were asked, in their order. */
let asked: string[];
let requests: IncomingMessage[];
/** What the API does with the next request. */
let reply: (response: ServerResponse, path: string) => void;
let time: number;
let log: string;

beforeEach(async () => {
  [asked, requests, time, log] = [[], [], 1_000_000, ''];
  reply = answerWith(200);
  api = createServer((request, response) => {
    asked.push(request.url ?? '');
    requests.push(request);
    reply(response, request.url ?? '');
  }).listen(0, '127.0.0.1');
  await once(api, 'listening');
  apiUrl = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  vi.spyOn(process.stderr, 'write').mockImplementation((text) => {
    log += String(text);
    return true;
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  api.closeAllConnections();
  api.close();
});
const open = () => createReader(apiUrl, () => time);

/** Not vi.waitFor(), which would let time pass. */
async function until(isTrue: () => boolean | Promise<boolean>): Promise<void> {
  while (!(await isTrue())) await setImmediate();
}

/** Holds all requests until the test answers them. */
function holdAll() {
  const held: ServerResponse[] = [];
  reply = (response) => held.push(response);
  return {
    count: (count: number) => until(() => asked.length === count),
    /** Answers one of them. */
    letGo: (index: number, answer = answerWith(200)) => {
      const response = held[index];
      if (response === undefined) throw new Error('Nobody has asked that');
      answer(response);
    },
  };
}

const LISTINGS = '/v1/listings?limit=24';
const MARKET = '/v1/cards/a/market';

describe('what the web server asks', () => {
  it('comes from nobody: no sign-in, no address and no browser of a visitor', async () => {
    await open()(MARKET);
    const { headers, method } = requests[0] ?? {};
    expect(method).toBe('GET');
    expect(headers).toEqual({
      accept: 'application/json',
      'accept-encoding': 'gzip, deflate',
      'accept-language': '*',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
      host: apiUrl.slice('http://'.length),
      pragma: 'no-cache',
      'sec-fetch-mode': 'cors',
      'user-agent': 'card-show-web',
    });
  });

  it('is asked once for all who come at the same moment, and then kept for 5 seconds', async () => {
    const read = open();
    const { letGo, count } = holdAll();
    const all = Array.from({ length: 400 }, () => read(MARKET));
    await count(1);
    const before = Date.now();
    letGo(0);
    for (const found of await Promise.all(all)) expect(found).toMatchObject({ data: DATA });

    time += 4_999;
    const found = await read(MARKET);
    expect(found).toMatchObject({ state: 'found', data: DATA });
    expect('askedAt' in found && found.askedAt).toBeLessThanOrEqual(before);
    expect(asked).toEqual([MARKET]);

    // It counts from the question, or something that was taken down in between would stay for longer.
    time += 1;
    reply = answerWith(404, refusal);
    expect(await read(MARKET)).toEqual({ state: 'gone' });
    expect(await read(MARKET)).toEqual({ state: 'gone' });
    expect(asked).toEqual([MARKET, MARKET]);
  });

  it('is asked again after 5 seconds, also when somebody sets the time of the server back', async () => {
    const read = createReader(apiUrl);
    await read(MARKET);
    const [day, clock] = [Date.now(), performance.now()];
    vi.spyOn(Date, 'now').mockReturnValue(day - 3_600_000);
    vi.spyOn(performance, 'now').mockReturnValue(clock + 5_000);
    await read(MARKET);
    expect(asked).toEqual([MARKET, MARKET]);
  });

  it.each([400, 404])(
    'is gone after a %i of our API, and not after one of somebody else',
    async (status) => {
      reply = answerWith(status, refusal);
      expect(await open()(MARKET)).toEqual({ state: 'gone' });
      // The host has no server of ours at the moment. A search engine would throw all pages away.
      for (const body of ['<h1>Not here</h1>', '{}', 'null', '{"error":"no such app"}']) {
        reply = answerWith(status, body);
        expect(await open()(MARKET)).toEqual({ state: 'unknown' });
      }
    },
  );

  it.each<[string, (response: ServerResponse, path: string) => void]>([
    ['429 with a time to wait', answerWith(429, refusal, { 'retry-after': '30' })],
    ['500', answerWith(500, refusal)],
    ['503 of a host', answerWith(503, '<h1>Bad gateway</h1>')],
    ['401', answerWith(401, refusal)],
    ['broken JSON', answerWith(200, '{"listings":[')],
    ['a page in place of JSON', answerWith(200, '<h1>Welcome to this Wi-Fi</h1>')],
    [
      'an answer that breaks off',
      (response) => {
        response.writeHead(200, { 'content-length': '100' });
        response.write('{"listings"', () => response.destroy());
      },
    ],
    ['no answer', (response) => response.destroy()],
    [
      'the address of somebody else',
      (response, path) =>
        answerWith(path === '/other' ? 200 : 302, DATA, { location: '/other' })(response),
    ],
  ])('is unknown after %s, and asked again at once', async (_, bad) => {
    const read = open();
    reply = bad;
    expect(await read(MARKET)).toEqual({ state: 'unknown' });
    expect(asked).toEqual([MARKET]);
    reply = answerWith(200);
    expect(await read(MARKET)).toMatchObject({ state: 'found' });
  });

  it('is unknown when nobody listens', async () => {
    api.close();
    expect(await open()(MARKET)).toEqual({ state: 'unknown' });
  });

  it.each(['nothing at all', 'only the beginning'])(
    'is unknown when the API sends %s for 0.6 seconds',
    async (what) => {
      vi.useRealTimers();
      vi.restoreAllMocks();
      reply = (response) => {
        if (what !== 'nothing at all') response.writeHead(200).write('{"listings":');
      };
      expect(await open()(MARKET)).toEqual({ state: 'unknown' });
      expect(asked).toEqual([MARKET]);
    },
  );
});

// 200 people open a link at the same moment, and the web server draws pages for a second. The answers of the API have
// arrived meanwhile, and nobody could read them yet.
it('is not away because the web server itself was busy', async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  const said = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  const [other] = (await once(new Worker(OTHER_API, { eval: true }), 'message')) as [number];
  const read = createReader(`http://127.0.0.1:${other}`);
  for (let n = 0; n < 3; n += 1) {
    const answers = Array.from({ length: 200 }, () => read(`/v1/shows/${n}`));
    await setImmediate();
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1_000);
    for (const found of await Promise.all(answers)) expect(found.state).toBe('found');
  }
  expect(said).not.toHaveBeenCalled();
});

describe('an API that is away', () => {
  const fail = async (read: ReturnType<typeof open>, times: number) => {
    reply = answerWith(503, refusal);
    for (let n = 0; n < times; n += 1) await read(`/v1/shows/${asked.length}`);
  };

  it('is left alone for 5 seconds after three failures, and then one request finds out', async () => {
    const read = open();
    await fail(read, 3);
    expect(log).toBe('The API did not answer in time. The website does without it for now.\n');
    time += 4_999;
    expect(await read(MARKET)).toEqual({ state: 'unknown' });
    expect(asked).toHaveLength(3);

    // Nobody but the first one waits for the answer, and it does not come.
    time += 1;
    const { letGo, count } = holdAll();
    const first = read(MARKET);
    expect(await read(LISTINGS)).toEqual({ state: 'unknown' });
    await count(4);
    letGo(0, (response) => response.destroy());
    expect(await first).toEqual({ state: 'unknown' });
    time += 4_999;
    expect(await read(MARKET)).toEqual({ state: 'unknown' });
    expect(asked).toHaveLength(4);

    time += 1;
    reply = answerWith(200);
    for (const path of [MARKET, LISTINGS]) {
      expect(await read(path)).toMatchObject({ state: 'found' });
    }
    expect(log.split('\n').slice(1)).toEqual(['The API answers again.', '']);
  });

  it('is what only three in a row mean', async () => {
    const read = open();
    for (const status of [200, 404]) {
      await fail(read, 2);
      reply = answerWith(status, status === 200 ? DATA : refusal);
      await read(`/v1/shows/${status}`);
    }
    await fail(read, 2);
    reply = answerWith(200);
    expect(await read(MARKET)).toMatchObject({ state: 'found' });
    expect(log).toBe('');
  });
});

describe('a crowd', () => {
  it('never makes more than 100 requests in 5 seconds, and is no sign that the API is away', async () => {
    const read = open();
    const first = await Promise.all(
      Array.from({ length: 1_000 }, (_, n) => read(`/v1/shows/${n}`)),
    );
    expect(first.filter(({ state }) => state === 'found')).toHaveLength(MOST_REQUESTS);
    expect(first.filter(({ state }) => state === 'unknown')).toHaveLength(900);
    time += 4_999;
    expect(await read(MARKET)).toEqual({ state: 'unknown' });
    expect(asked).toHaveLength(MOST_REQUESTS);
    expect(await read('/v1/shows/0')).toMatchObject({ state: 'found' }); // still kept
    time += 1;
    expect(await read(MARKET)).toMatchObject({ state: 'found' });
    expect(log).not.toContain('did not answer');
  });

  it('is counted by when a request goes out, and not by when somebody has asked for it', async () => {
    const read = open();
    const { letGo, count } = holdAll();
    const searches = [read(`${LISTINGS}&cardId=1`), read(`${LISTINGS}&cardId=2`)];
    await count(1);
    time += 5_000;
    letGo(0);
    await count(2);
    letGo(1);
    await Promise.all(searches);
    time += 4_999;
    reply = answerWith(200);
    await Promise.all(Array.from({ length: 200 }, (_, n) => read(`/v1/shows/${n}`)));
    expect(asked).toHaveLength(1 + MOST_REQUESTS);
  });

  it('that searches for 200 things at once leaves the other pages their share', async () => {
    const read = open();
    const { letGo, count } = holdAll();
    const searches = Array.from({ length: 200 }, (_, n) => read(`${LISTINGS}&cardId=${n}`));
    await count(1); // all others wait for their turn, and the API knows nothing of them
    reply = answerWith(200);
    const paths = Array.from({ length: MOST_REQUESTS }, (_, n) => `/v1/shows/${n}`);
    const shows = await Promise.all(paths.map((path) => read(path)));
    expect(shows.filter(({ state }) => state === 'found')).toHaveLength(MOST_REQUESTS - 1);

    // Now the share is used up, also for those that have waited since before.
    letGo(0);
    const [first, ...others] = await Promise.all(searches);
    expect(first).toMatchObject({ state: 'found' });
    for (const search of others) expect(search).toEqual({ state: 'unknown' });
    expect(asked).toHaveLength(MOST_REQUESTS);
    expect(log).not.toContain('did not answer');
  });

  // The cards of a page come with a search. A search engine would rather have the page without them than an error.
  it('of robots leaves a share for people, and pages come before what stands on them', async () => {
    const read = open();
    const ask = async (count: number, name: string, isRobot: boolean) => {
      const paths = Array.from({ length: count }, (_, n) => `${name}${n}`);
      const all = await Promise.all(paths.map((path) => read(path, isRobot)));
      return all.filter(({ state }) => state === 'found').length;
    };
    const search = (name: string) => `${LISTINGS}&cardId=${name}-`;
    expect(await ask(60, search('robot'), true)).toBe(50);
    expect(await ask(100, '/v1/cards/robot-', true)).toBe(20);
    expect(await ask(1, '/v1/shows/robot-', true)).toBe(0);
    expect(await ask(30, search('person'), false)).toBe(20);
    expect(await ask(100, '/v1/cards/person-', false)).toBe(10);
    expect(asked).toHaveLength(MOST_REQUESTS);
    // What somebody has asked already is there for robots too.
    expect(await ask(10, '/v1/cards/person-', true)).toBe(10);
    expect(asked).toHaveLength(MOST_REQUESTS);
  });

  it('gets a search that a robot has asked for before, as a person would', async () => {
    const read = open();
    const { letGo, count } = holdAll();
    const first = read(`${LISTINGS}&cardId=1`, true);
    await count(1);
    const second = [read(`${LISTINGS}&cardId=2`, true), read(`${LISTINGS}&cardId=2`)];
    reply = answerWith(200);
    // Now robots may search for no more.
    await Promise.all(Array.from({ length: 50 }, (_, n) => read(`/v1/shows/${n}`, true)));
    letGo(0);
    await first;
    for (const search of second) expect(await search).toMatchObject({ state: 'found' });
  });

  it('that has used up its share stands in the log once a minute, and not for a search', async () => {
    const read = open();
    const askNew = (count: number) =>
      Promise.all(Array.from({ length: count }, () => read(`/v1/shows/${randomUUID()}`, true)));
    await askNew(70);
    await read(LISTINGS, true);
    expect(log).toBe('');
    await askNew(5);
    expect(log).toMatch(/^The website asks the API as often as it may.*\n$/);
    const line = log;
    time += 59_999;
    await askNew(75);
    expect(log).toBe(line);
    time += 1;
    await askNew(5);
    expect(log).toBe(line + line);
  });

  it('stays below what the API lets one address ask, also with four web servers', () => {
    const file = new URL('../../../packages/config/src/business.ts', import.meta.url);
    const limit = /^ {4}address: \[\{ max: ([\d_]+), seconds: EACH_MINUTE \}\],$/m;
    const max = Number(limit.exec(readFileSync(file, 'utf8'))?.[1]?.replaceAll('_', ''));
    expect(4 * MOST_REQUESTS * (60 / 5)).toBeLessThan(max);
  });

  it('that searches for 50 things at once makes one search after the other, and the API is not away', async () => {
    const read = open();
    const { letGo, count } = holdAll();
    const searches = Array.from({ length: 50 }, (_, n) => read(`${LISTINGS}&cardId=${n}`));
    await count(1);
    const market = read(MARKET); // which does not wait for them
    await count(2);
    letGo(1);
    expect(await market).toMatchObject({ state: 'found' });

    vi.advanceTimersByTime(100);
    letGo(0);
    expect(await searches[0]).toMatchObject({ state: 'found' });
    await count(3);
    vi.advanceTimersByTime(500);
    for (const search of searches.slice(1)) expect(await search).toEqual({ state: 'unknown' });

    // The second one has gone out, and its answer is there for the next visitor. All others never had their turn.
    letGo(2);
    expect(await read(`${LISTINGS}&cardId=1`)).toMatchObject({ state: 'found' });
    reply = answerWith(200);
    expect(await read(`${LISTINGS}&cardId=49`)).toMatchObject({ state: 'found' });
    expect(asked.filter((path) => path.startsWith(LISTINGS))).toEqual(
      [0, 1, 49].map((n) => `${LISTINGS}&cardId=${n}`),
    );
    expect(log).toBe('');
  });

  it('gives a search that has waited for its turn the whole time for its answer', async () => {
    const read = open();
    const { letGo, count } = holdAll();
    const [first, second] = [read(`${LISTINGS}&cardId=1`), read(`${LISTINGS}&cardId=2`)];
    await count(1);
    vi.advanceTimersByTime(599);
    letGo(0);
    expect(await first).toMatchObject({ state: 'found' });
    await count(2);
    vi.advanceTimersByTime(1);
    expect(await second).toEqual({ state: 'unknown' });
    // Its own time begins when it goes out. Else three of these would look like an API that is away.
    vi.advanceTimersByTime(598);
    letGo(1);
    await setImmediate();
    expect(await read(`${LISTINGS}&cardId=2`)).toMatchObject({ state: 'found' });
    expect(asked).toHaveLength(2);
    expect(log).toBe('');
  });

  it('that waits for a search goes home when the API has gone away meanwhile', async () => {
    const read = open();
    const { letGo, count } = holdAll();
    const searches = [read(`${LISTINGS}&cardId=1`), read(`${LISTINGS}&cardId=2`)];
    await count(1);
    reply = answerWith(503, refusal);
    await Promise.all([1, 2, 3].map((n) => read(`/v1/shows/${n}`)));
    letGo(0, (response) => response.destroy());
    for (const search of searches) expect(await search).toEqual({ state: 'unknown' });
    expect(asked).toHaveLength(4);
  });

  it('that asks for 100,000 different things does not fill the memory', async () => {
    setFlagsFromString('--expose-gc');
    const collect = runInNewContext('gc') as () => void;
    const used = () => {
      collect();
      return process.memoryUsage().heapUsed;
    };
    const read = open();
    reply = answerWith(200, { listings: 'x'.repeat(200_000) });
    const before = used();
    for (let round = 0; round < 10; round += 1) {
      time += 5_000;
      for (let n = 0; n < 10_000; n += 100) {
        const paths = Array.from({ length: 100 }, (_, i) => `/v1/shows/${round}-${n + i}`);
        await Promise.all(paths.map((path) => read(path)));
      }
    }
    expect(asked).toHaveLength(10 * MOST_REQUESTS);
    // 1,000 answers have 200 MB, and those of the last 5 seconds 20.
    expect(used() - before).toBeLessThan(80e6);
  });
});

describe('the address of a request', () => {
  it('has the id and the search in it', () => {
    const query = { cardId: 'c-1', limit: 24, q: 'a&b=c #1', seller: undefined };
    expect(pathOf('GET /v1/listings', { query })).toBe(
      '/v1/listings?cardId=c-1&limit=24&q=a%26b%3Dc+%231',
    );
    expect(pathOf('GET /v1/shows', {})).toBe('/v1/shows');
    const path = { showId: '0f8fad5b-d9cb-469f-a165-70867728950e' };
    expect(pathOf('GET /v1/shows/{showId}/booths', { path })).toBe(
      `/v1/shows/${path.showId}/booths`,
    );
  });

  it.each(['..', '.', '', '../me', 'a/b', '%2e%2e', 'a?b', 'a#b', 'a\\b', 'a b', '..%2fme', 'ä'])(
    'never leads to another route: %j',
    (cardId) => {
      expect(pathOf('GET /v1/cards/{cardId}/market', { path: { cardId } })).toBeUndefined();
    },
  );
});

describe('for a page', () => {
  /** As a server that has just started. */
  const start = async (userAgent?: string, others = {}) => {
    vi.resetModules();
    const sent = { ...(userAgent !== undefined && { 'user-agent': userAgent }), ...others };
    vi.doMock('next/headers', () => ({ headers: async () => new Headers(sent) }));
    vi.stubEnv('APP_ENV', 'local');
    vi.stubEnv('API_URL', apiUrl);
    return import('../src/server/public-api.ts');
  };

  it('looks something up, and never asks for what cannot be an id', async () => {
    const { lookUp } = await start();
    const route = 'GET /v1/shows/{showId}';
    expect(await lookUp(route, { path: { showId: '..' } })).toEqual({ state: 'gone' });
    expect(asked).toEqual([]);
    expect(await lookUp(route, { path: { showId: 'a' } })).toMatchObject({ data: DATA });
    expect(asked).toEqual(['/v1/shows/a']);
  });

  it('looks something up once for its title and its text, also when the answer comes too late', async () => {
    // Outside of a page cache() of React keeps nothing. Here everything is one page.
    const cache = (look: (path: string) => unknown) => {
      const seen = new Map<string, unknown>();
      return (path: string) => seen.get(path) ?? seen.set(path, look(path)).get(path);
    };
    vi.doMock('react', () => ({ cache }));
    const { lookUp } = await start();
    vi.doUnmock('react');
    const look = () => lookUp('GET /v1/shows/{showId}', { path: { showId: 'a' } });
    reply = answerWith(503, refusal);
    expect(await look()).toEqual({ state: 'unknown' });
    reply = answerWith(200);
    expect(await look()).toEqual({ state: 'unknown' });
    expect(asked).toHaveLength(1);
  });

  it('looks up less for robots, so that people always get their pages', async () => {
    for (const [userAgent, most] of [
      ['Googlebot/2.1', 70],
      ['Mozilla/5.0 (iPhone)', MOST_REQUESTS],
    ] as const) {
      asked = [];
      const { lookUp } = await start(userAgent);
      const ids = Array.from({ length: 150 }, (_, n) => `a${n}`);
      await Promise.all(
        ids.map((showId) => lookUp('GET /v1/shows/{showId}', { path: { showId } })),
      );
      expect(asked).toHaveLength(most);
    }
  });

  it('goes without the answer of the API in a crowd, but not without the settings', async () => {
    const lookUpIn = async (others: object) => {
      const { lookUp, presentSettings } = await start(undefined, others);
      const show = await lookUp('GET /v1/shows/{showId}', { path: { showId: 'a' } });
      return [show.state, await presentSettings()];
    };
    expect(await lookUpIn({})).toEqual(['found', DATA]);
    expect(await lookUpIn({ [IN_A_CROWD]: 'yes' })).toEqual(['unknown', DATA]);
  });

  it('has the last settings that there were, and none when the API has never answered', async () => {
    const { presentSettings } = await start();
    reply = answerWith(503, refusal);
    expect(await presentSettings()).toBeUndefined();
    reply = answerWith(200, { minimumAge: 18 });
    expect(await presentSettings()).toEqual({ minimumAge: 18 });
    api.closeAllConnections();
    api.close();
    vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 60_000);
    expect(await presentSettings()).toEqual({ minimumAge: 18 });
  });

  it.each([
    ['Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)', true],
    ['Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)', true],
    ['facebookexternalhit/1.1', true],
    ['Baiduspider/2.0', true],
    ['Some Crawler', true],
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Version/18.0 Safari/604.1', false],
    ['Mozilla/5.0 (Linux; Android 14; CUBOT X30) Chrome/130.0 Mobile Safari/537.36', false],
    [null, false],
  ])('sends a robot away, and nobody else: %s', async (name, isRobot) => {
    const { sendRobotsAway } = await start(name ?? undefined);
    const isSent = await sendRobotsAway().then(
      () => false,
      () => true,
    );
    expect(isSent).toBe(isRobot);
  });
});
