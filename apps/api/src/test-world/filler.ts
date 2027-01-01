import { setTimeout } from 'node:timers/promises';

import { createDatabase } from '@app/db';
import type { FastifyBaseLogger } from 'fastify';

import { addCrowd, addNeighbors, addWants, addWatchers, type Offered } from './neighborhood.ts';
import type { TestPair } from './pair.ts';
import { renewPictures } from './pictures.ts';
import { findShop } from './shop.ts';
import {
  addDealsOf,
  addHeartsOf,
  addOffersFor,
  addQuestionFor,
  addWantsOf,
  addWatchersFor,
} from './tester.ts';
import type { TestTools } from './world.ts';

/** For whom the examples are, and with whom. */
export interface Scene extends TestTools {
  /** The test buyer. */
  buyerId: string;
  /** The shop of the test seller, and the seller. */
  sellerId: string;
  sellerUserId: string;
  neighbors: readonly Offered[];
}

/**
 * What is around the two people of an admin (D80), after the neighbors and in the order in which they need it. Each step looks
 * what is missing, and makes only that. So a server can stop between any two of them, or in one, and the next start goes on
 * there.
 */
const STEPS = [
  renewPictures,
  addDealsOf,
  addHeartsOf,
  addWantsOf,
  addCrowd,
  addOffersFor,
  addQuestionFor,
  addWants,
  addWatchers,
  addWatchersFor,
];

export interface Filler {
  /**
   * Makes what is missing around these two. It never throws. Whoever waits goes on after half a second at the latest, and at once
   * when it is busy with a colleague: the rest comes after the answer.
   */
  fill(pair: TestPair): Promise<void>;
  /**
   * With each request of a tester, and nobody waits for it. "Be the seller" is no new start, but another person asks from then
   * on: so what is missing by then is made again. Whoever stays the same person gets it with one of their next pages.
   *
   * @param person which of the two asks
   */
  keepFresh(pair: TestPair, person: string): void;
  /** Once it has nothing to do. */
  isDone(): Promise<void>;
  /** Ends after the step that runs. */
  stop(): Promise<void>;
}

export interface FillerOptions {
  logger: Pick<FastifyBaseLogger, 'warn' | 'error'>;
  reportError: (error: unknown) => void;
}

/** Nobody waits longer than this for what the first page can do without. */
const LONGEST_WAIT_MS = 500;
/** An upload can take longer, and the host would give up on us. */
const LONGEST_STOP_MS = 3_000;
/** For whoever stays the same person. Short, because offers end at any moment, and to look is not much work. */
const LOOK_AGAIN_MS = 2 * 60_000;

/** One after the other, because the test world has only two connections, and the pages of the testers need one of them. */
export function createFiller(tools: TestTools, { logger, reportError }: FillerOptions): Filler {
  let isStopping = false;
  let last: Promise<void> = Promise.resolve();
  /** How many wait for their turn or have it. */
  let busy = 0;
  // By the id of the buyer.
  /** Whose turn has not begun. It will see all that they have done until then, so one is enough. */
  const waiting = new Map<string, Promise<void>>();
  const lookedAt = new Map<string, number>();
  /** Who of the two has asked last, since the last start. Another process can have seen somebody else, and looks too. */
  const lastPerson = new Map<string, string>();

  async function make(pair: TestPair): Promise<void> {
    if (isStopping) return;
    // Only for whoever has started testing. Their two people and the shop come first, and in one transaction.
    const sellerId = await findShop(createDatabase(tools.pool), pair.sellerId);
    if (sellerId === undefined) return;
    const neighbors = await addNeighbors(tools, () => isStopping);
    const { buyerId, sellerId: sellerUserId } = pair;
    const scene: Scene = { ...tools, buyerId, sellerId, sellerUserId, neighbors };
    for (const step of STEPS) {
      if (isStopping) return;
      // The others can still work without it, and the next start tries it again.
      await step(scene).catch(complain);
    }
  }
  function complain(error: unknown): void {
    if (isStopping) return; // the pool has ended
    logger.error({ err: error }, 'an example of the test world is missing');
    reportError(error);
  }

  function begin(pair: TestPair): Promise<void> {
    const { buyerId } = pair;
    lookedAt.set(buyerId, Date.now());
    const known = waiting.get(buyerId);
    if (known !== undefined) return known;
    busy += 1;
    last = last
      .then(() => {
        waiting.delete(buyerId);
        return make(pair);
      })
      .catch(complain)
      .finally(() => {
        busy -= 1;
      });
    waiting.set(buyerId, last);
    return last;
  }

  return {
    fill: async (pair) => {
      const isFree = busy === 0;
      lastPerson.delete(pair.buyerId);
      const done = begin(pair);
      if (isFree) await atMost(done, LONGEST_WAIT_MS);
    },
    keepFresh: (pair, person) => {
      const { buyerId } = pair;
      const before = lastPerson.get(buyerId) ?? person;
      lastPerson.set(buyerId, person);
      const isLongAgo = Date.now() - (lookedAt.get(buyerId) ?? 0) >= LOOK_AGAIN_MS;
      if (person !== before || isLongAgo) begin(pair).catch(complain);
    },
    isDone: async () => {
      while (busy > 0) await last;
    },
    stop: async () => {
      isStopping = true;
      await atMost(last, LONGEST_STOP_MS);
    },
  };
}

async function atMost(work: Promise<void>, ms: number): Promise<void> {
  const timer = new AbortController();
  const time = setTimeout(ms, undefined, { signal: timer.signal, ref: false }).catch(() => {});
  await Promise.race([work, time]);
  timer.abort();
}
