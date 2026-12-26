import { setTimeout as sleep } from 'node:timers/promises';

import type { Limit } from '@app/config';
import { describe, expect, it } from 'vitest';

import { createGate, createLimiter, isOwnNetwork, networkOf } from '../src/limits.ts';

const HOUR = 3_600;

describe('the limiter', () => {
  /** A limiter with a clock that only the test moves, in seconds. */
  function start(mostKeys?: number) {
    let ms = 1_000_000;
    const { take } = createLimiter(() => ms, mostKeys);
    return {
      pass: (seconds: number) => (ms += seconds * 1_000),
      take: (key: string, ...limits: Limit[]) => take([{ key, limits }]),
      takeAll: take,
    };
  }
  const times = <T>(count: number, work: () => T) => Array.from({ length: count }, work);
  const zeros = (count: number) => times(count, () => 0);

  it('lets as many pass at once as the limit says, and then one after the other', () => {
    const { take, pass } = start();
    const ask = () => take('a', { max: 60, seconds: HOUR });
    expect(times(62, ask)).toEqual([...zeros(60), 60, 60]);
    pass(59);
    expect(ask()).toBe(1);
    pass(1);
    expect([ask(), ask()]).toEqual([0, 60]);
    pass(HOUR);
    expect(times(61, ask)).toEqual([...zeros(60), 60]);
  });

  it.each([1, 3, 7, 14, 600, 6_000])('gives exactly %i, however the seconds divide', (max) => {
    const { take } = start();
    const waits = times(max + 1, () => take('a', { max, seconds: 60 }));
    expect(waits.filter((wait) => wait === 0)).toHaveLength(max);
    expect(waits.at(-1)).toBe(Math.max(1, Math.ceil(60 / max)));
  });

  it('does not count what it refuses, so whoever goes on asking is let in as early as everyone', () => {
    const { take, pass } = start();
    const ask = () => take('a', { max: 2, seconds: 60 });
    expect([ask(), ask(), ...times(100, ask)].slice(0, 3)).toEqual([0, 0, 30]);
    pass(30);
    expect(ask()).toBe(0);
  });

  it('holds all limits of a list, and counts nowhere when one of them refuses', () => {
    const { takeAll, pass } = start();
    const person = { key: 'a', limits: [{ max: 5, seconds: 60 }] };
    const offers = {
      key: 'a offers',
      limits: [
        { max: 2, seconds: 60 },
        { max: 3, seconds: HOUR },
      ],
    };
    const offer = () => takeAll([person, offers]);
    expect([offer(), offer(), offer()]).toEqual([0, 0, 30]);
    // The refused one has taken nothing from what the person may do besides.
    expect(times(4, () => takeAll([person]))).toEqual([0, 0, 0, 12]);
    pass(60);
    expect([offer(), offer()]).toEqual([0, 1_140]);
  });

  it('counts each key for itself', () => {
    const { take } = start();
    const ask = (key: string) => take(key, { max: 1, seconds: 60 });
    expect(['a', 'b', 'a', 'b'].map(ask)).toEqual([0, 0, 60, 60]);
  });

  it('forgets what is full again, and then whoever has not come for the longest time', () => {
    const { take, pass } = start(10);
    const ask = (key: string, seconds = 60) => take(key, { max: 1, seconds });
    for (let n = 0; n < 9; n += 1) ask(`old ${n}`, 1);
    ask('long', HOUR);
    pass(2);
    ask('one more', HOUR); // the eleventh: the nine that are over make room
    expect([ask('long', HOUR), ask('one more', HOUR)]).toEqual([HOUR - 2, HOUR]);
    for (let n = 0; n < 10; n += 1) ask(`many ${n}`, HOUR);
    expect(ask('many 9', HOUR)).toBe(HOUR);
    expect(ask('long', HOUR)).toBe(0); // forgotten
  });

  it('is quick with a stranger at every key', () => {
    const { take } = createLimiter();
    const startedAt = performance.now();
    for (let n = 0; n < 300_000; n += 1) {
      take([{ key: `from ${n}`, limits: [{ max: 6_000, seconds: 60 }] }]);
    }
    expect(performance.now() - startedAt).toBeLessThan(3_000);
  });
});

describe('the network of a caller', () => {
  it.each([
    ['203.0.113.7', '203.0.113.7'],
    ['::ffff:203.0.113.7', '203.0.113.7'],
    ['2001:db8:1:2:3:4:5:6', '2001:db8:1:2'],
    ['2001:0DB8:0001:0002::1', '2001:db8:1:2'],
    ['2001:db8::1', '2001:db8:0:0'],
    ['2001:db8:1:2::', '2001:db8:1:2'],
    ['2001:db8::1:2:3:4:5', '2001:db8:0:1'],
    ['::1', '0:0:0:0'],
  ])('of %s is %s', (address, network) => {
    expect(networkOf(address)).toBe(network);
  });

  it('knows the machines next to ours', () => {
    const own =
      '10.1.2.3 100.64.0.1 100.127.255.255 127.0.0.1 169.254.1.1 172.16.0.1 172.31.255.255 192.168.1.1 ::1 fd00::1 ' +
      'fc00::1 fe80::1 fe80::1%eth0 ::ffff:10.1.2.3 ::ffff:127.0.0.1';
    const others =
      '8.8.8.8 100.63.0.1 100.128.0.1 172.15.0.1 172.32.0.1 192.169.0.1 2001:db8::1 ::ffff:8.8.8.8 nonsense';
    expect(own.split(' ').filter((address) => !isOwnNetwork(address))).toEqual([]);
    expect([...others.split(' '), ''].filter(isOwnNetwork)).toEqual([]);
  });
});

const nameOf = (error: unknown) => (error instanceof Error ? error.name : error);

describe('the gate', () => {
  /** Work that goes on until the test ends it. */
  function start(size: Partial<Parameters<typeof createGate>[0]> = {}) {
    const gate = createGate({
      places: 4,
      placesEach: 2,
      waitingEach: 3,
      waitMs: 5_000,
      ...size,
    });
    const running: { name: string; end: (error?: Error) => void }[] = [];
    const ask = (name: string, signal?: AbortSignal) => {
      const caller = name.replace(/\d+$/, '');
      const work = async () => {
        const { promise, resolve, reject } = Promise.withResolvers<string>();
        const one = { name, end: (error?: Error) => (error ? reject(error) : resolve(name)) };
        running.push(one);
        try {
          return await promise;
        } finally {
          running.splice(running.indexOf(one), 1);
        }
      };
      return gate(caller, work, signal).catch(nameOf);
    };
    return {
      ask,
      names: () => running.map(({ name }) => name),
      end: async (name: string, error?: Error) => {
        running.find((one) => one.name === name)?.end(error);
        await sleep(0);
      },
    };
  }

  it('gives nobody all places, and lets the callers take turns', async () => {
    const { ask, names, end } = start({ waitingEach: 20 });
    const all = Array.from({ length: 10 }, (_, n) => ask(`a${n}`));
    expect(names()).toEqual(['a0', 'a1']); // two places stay free for others
    all.push(ask('b0'), ask('c0'), ask('b1'), ask('b2'), ask('d0'));
    expect(names()).toEqual(['a0', 'a1', 'b0', 'c0']);
    for (const name of ['a0', 'c0', 'b0', 'a1']) await end(name);
    // a waited first, then b. After its turn each of them stood behind d.
    expect(names()).toEqual(['a2', 'b1', 'd0', 'a3']);
    while (names()[0] !== undefined) await end(names()[0] ?? '');
    expect(await Promise.all(all)).toHaveLength(15);
    expect(await Promise.all(all)).not.toContain('BusyError');
  });

  it('refuses at once what is too much for one caller, and after a while what waits too long', async () => {
    const { ask, names, end } = start({ waitMs: 50 });
    const all = ['a0', 'a1', 'a2', 'a3', 'a4', 'a5'].map((name) => ask(name));
    expect(await all[5]).toBe('BusyError');
    expect(await Promise.all(all.slice(2, 5))).toEqual(['BusyError', 'BusyError', 'BusyError']);
    expect(names()).toEqual(['a0', 'a1']);
    // Whoever has given up takes no place when one gets free, and the next one can wait again.
    await end('a0');
    expect(names()).toEqual(['a1']);
    const late = [ask('a6'), ask('a7')];
    expect(names()).toEqual(['a1', 'a6']);
    await end('a1');
    expect(names()).toEqual(['a6', 'a7']);
    await end('a6');
    await end('a7');
    expect(await Promise.all(late)).toEqual(['a6', 'a7']);
  });

  it('loses no place when the work fails or whoever waits hangs up', async () => {
    const { ask, names, end } = start({ places: 1, placesEach: 1 });
    const hangUp = new AbortController();
    const all = [ask('a0'), ask('b0', hangUp.signal), ask('b1'), ask('c0')];
    hangUp.abort();
    expect(await all[1]).toBe('BusyError');
    await end('a0', new TypeError('broken'));
    expect(await all[0]).toBe('TypeError');
    expect(names()).toEqual(['b1']);
    await end('b1', new RangeError('broken'));
    expect(names()).toEqual(['c0']);
    await end('c0');
    const next = ask('a1');
    expect(names()).toEqual(['a1']);
    await end('a1');
    expect(await next).toBe('a1');
    // The signal of someone whose turn has come changes nothing any more.
    const tooLate = new AbortController();
    const [first, second] = [ask('a2'), ask('b2', tooLate.signal)];
    await end('a2');
    tooLate.abort();
    expect(names()).toEqual(['b2']);
    await end('b2');
    expect([await first, await second]).toEqual(['a2', 'b2']);
  });

  it('keeps its numbers in a crowd where work fails, waits run out and people hang up', async () => {
    const [places, placesEach] = [4, 2];
    const gate = createGate({ places, placesEach, waitingEach: 5, waitMs: 15 });
    const now = new Map<string, number>();
    let [most, mostEach, done] = [0, 0, 0];
    const answers = await Promise.all(
      Array.from({ length: 3_000 }, async (_, n) => {
        await sleep((n * 7) % 400);
        const caller = `caller ${n % 9 < 5 ? 0 : n % 9}`; // one of them asks for more than half
        const { signal } = n % 5 === 0 ? { signal: AbortSignal.timeout(n % 13) } : {};
        const work = async () => {
          now.set(caller, (now.get(caller) ?? 0) + 1);
          most = Math.max(
            most,
            now.values().reduce((sum, one) => sum + one, 0),
          );
          mostEach = Math.max(mostEach, now.get(caller) ?? 0);
          await sleep(n % 4);
          now.set(caller, (now.get(caller) ?? 0) - 1);
          done += 1;
          if (n % 3 === 0) throw new TypeError('broken');
          return 'worked';
        };
        return gate(caller, work, signal).catch(nameOf);
      }),
    );
    expect([most, mostEach]).toEqual([places, placesEach]);
    const count = (answer: string) => answers.filter((one) => one === answer).length;
    expect(count('worked') + count('TypeError')).toBe(done);
    expect(done + count('BusyError')).toBe(3_000);
    expect(count('BusyError')).toBeGreaterThan(100);
    // All places are there again.
    const { promise, resolve } = Promise.withResolvers<string>();
    let running = 0;
    const last = ['a', 'a', 'b', 'b'].map((caller) =>
      gate(caller, () => {
        running += 1;
        return promise;
      }),
    );
    expect(running).toBe(places);
    resolve('done');
    await Promise.all(last);
  });
});
