import { BlockList, isIP } from 'node:net';

import type { Limit } from '@app/config';

import { BusyError } from './errors.ts';

/** What one request counts for: somebody, or somebody doing one kind of thing. */
export interface Count {
  key: string;
  limits: readonly Limit[];
}

export interface Limiter {
  /**
   * Counts a request everywhere or, when one of the limits is reached, nowhere. Gives the seconds to wait, and 0 when
   * the request may pass.
   */
  take: (counts: readonly Count[]) => number;
}

/** About 20 MB. */
const MOST_KEYS = 100_000;

/**
 * Counts who asks how often, in the memory of this process. Each limit is a bucket that fills up again evenly: "60 an
 * hour" allows 60 at once, and then one each minute. So nobody waits for a whole hour, and all there is to remember
 * is the time at which the bucket is full again.
 */
export function createLimiter(
  now = () => performance.now(), // a clock that nobody sets back
  mostKeys = MOST_KEYS,
): Limiter {
  const fullAt = new Map<string, number>();

  function forget(time: number): void {
    for (const [name, full] of fullAt) if (full <= time) fullAt.delete(name);
    // Still too many. Whoever has not come for the longest time begins anew.
    for (const name of fullAt.keys()) {
      if (fullAt.size <= mostKeys * 0.9) return;
      fullAt.delete(name);
    }
  }

  return {
    take(counts) {
      const time = now();
      const buckets = counts.flatMap(({ key, limits }) =>
        limits.map(({ max, seconds }) => {
          const name = `${key} ${seconds}`;
          const full = Math.max(fullAt.get(name) ?? 0, time) + (seconds * 1_000) / max;
          return { name, full, waitMs: full - time - seconds * 1_000 };
        }),
      );
      const waitMs = Math.max(...buckets.map((bucket) => bucket.waitMs));
      if (waitMs > 1) return Math.ceil(waitMs / 1_000); // less is only the rounding
      for (const { name, full } of buckets) {
        fullAt.delete(name); // so that it goes to the end
        fullAt.set(name, full);
      }
      if (fullAt.size > mostKeys) forget(time);
      return 0;
    },
  };
}

/** What a stranger counts for. In IPv6 everyone has a /64 of their own, with more addresses than we can count. */
export function networkOf(address: string): string {
  const v4 = /^(?:::ffff:)?(\d+(?:\.\d+){3})$/i.exec(address)?.[1];
  if (v4 !== undefined) return v4;
  const [first = [], last = []] = address
    .toLowerCase()
    .split('::')
    .map((side) => side.split(':').filter(Boolean));
  // "::" stands for as many zeros as are missing.
  const zeros = Array.from({ length: 8 - first.length - last.length }, () => '0');
  return [...first, ...zeros, ...last]
    .slice(0, 4)
    .map((group) => group.replace(/^0+(?=.)/, ''))
    .join(':');
}

const OWN_NETWORKS = new BlockList();
for (const [network, bits] of [
  ['10.0.0.0', 8],
  ['100.64.0.0', 10], // between the machines of a host
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
] as const) {
  OWN_NETWORKS.addSubnet(network, bits, 'ipv4');
}
OWN_NETWORKS.addAddress('::1', 'ipv6');
OWN_NETWORKS.addSubnet('fc00::', 7, 'ipv6');
OWN_NETWORKS.addSubnet('fe80::', 10, 'ipv6');

/** Nobody comes from there over the internet, so it is a machine next to ours, such as the proxy of the host. */
export function isOwnNetwork(address: string): boolean {
  const version = isIP(address);
  return version !== 0 && OWN_NETWORKS.check(address, version === 4 ? 'ipv4' : 'ipv6');
}

export interface GateOptions {
  /** So many run at once. */
  places: number;
  /** Of the places, for one caller. So whoever asks for a lot never has all of them. */
  placesEach: number;
  waitingEach: number;
  waitMs: number;
}

/** Runs the work when it is the turn of the caller. When the signal aborts before, they give up their turn. */
export type Gate = <T>(caller: string, work: () => Promise<T>, signal?: AbortSignal) => Promise<T>;

/**
 * Lets so many run at once. The others wait, and the callers take turns, however much each of them has asked for.
 * Whoever waits too long or has too much waiting gets a BusyError.
 */
export function createGate({ places, placesEach, waitingEach, waitMs }: GateOptions): Gate {
  let free = places;
  const running = new Map<string, number>();
  /** Whose turn is next stands first. */
  const waiting = new Map<string, Set<() => void>>();

  const mayRun = (caller: string) => free > 0 && (running.get(caller) ?? 0) < placesEach;
  function begin(caller: string): void {
    free -= 1;
    running.set(caller, (running.get(caller) ?? 0) + 1);
  }
  function end(caller: string): void {
    free += 1;
    const left = (running.get(caller) ?? 1) - 1;
    if (left === 0) running.delete(caller);
    else running.set(caller, left);
    // One place is free now, so one of them can begin. It gets the place here, before anybody else can take it.
    for (const [next, turns] of waiting) {
      const [go] = turns;
      if (go === undefined || !mayRun(next)) continue;
      turns.delete(go);
      waiting.delete(next);
      if (turns.size > 0) waiting.set(next, turns); // behind all others
      begin(next);
      return go();
    }
  }

  async function waitForTurn(caller: string, signal: AbortSignal | undefined): Promise<void> {
    const turns = waiting.get(caller) ?? new Set();
    if (turns.size >= waitingEach) throw new BusyError();
    waiting.set(caller, turns);
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    turns.add(resolve);
    const giveUp = () => {
      turns.delete(resolve);
      if (turns.size === 0 && waiting.get(caller) === turns) waiting.delete(caller);
      reject(new BusyError());
    };
    const timer = setTimeout(giveUp, waitMs);
    signal?.addEventListener('abort', giveUp);
    try {
      await promise;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', giveUp);
    }
  }

  return async (caller, work, signal) => {
    if (mayRun(caller)) begin(caller);
    else await waitForTurn(caller, signal);
    try {
      return await work();
    } finally {
      end(caller);
    }
  };
}
