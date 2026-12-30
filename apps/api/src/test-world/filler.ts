import { setTimeout } from 'node:timers/promises';

import { businessConfig } from '@app/config';
import { createDatabase } from '@app/db';
import type { FastifyBaseLogger } from 'fastify';

import {
  addCrowd,
  addNeighbors,
  addPictures,
  addWants,
  addWatchers,
  type Offered,
} from './neighborhood.ts';
import type { TestPair } from './pair.ts';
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
  /** The shop of the test seller. */
  sellerId: string;
  neighbors: readonly Offered[];
  /** The server stops. A step with more than one transaction then leaves the rest to the next start. */
  isOver: () => boolean;
}

/**
 * What is around the two people of an admin (D80), after the neighbors and in the order in which they need it. Each step looks
 * what is missing, and makes only that. So a server can stop between any two of them, or in one, and the next start goes on
 * there.
 */
const STEPS = [
  addDealsOf,
  addHeartsOf,
  addWantsOf,
  addCrowd,
  addOffersFor,
  addQuestionFor,
  addWants,
  addWatchers,
  addWatchersFor,
  addPictures,
];

export interface Filler {
  /**
   * Makes what is missing around these two. It never throws. Whoever waits goes on after half a second at the latest, and at once
   * when it is busy with a colleague: the rest comes after the answer.
   */
  fill(pair: TestPair): Promise<void>;
  /**
   * For whoever goes on testing without a new start, such as with "Be the seller": as soon as the offers of the last time can have
   * ended, there are new ones. Nobody waits for it.
   */
  keepFresh(pair: TestPair): void;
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
const FRESH_MS = businessConfig.windows.boothOfferMinutes * 60_000;

/** One after the other, because the test world has only two connections, and the pages of the testers need one of them. */
export function createFiller(tools: TestTools, { logger, reportError }: FillerOptions): Filler {
  let isStopping = false;
  let last: Promise<void> = Promise.resolve();
  /** By the id of the buyer: who waits for their turn or has it. */
  const running = new Map<string, Promise<void>>();
  /** When this process was done with them last: by then all their offers and holds had begun. */
  const doneAt = new Map<string, number>();

  async function make(pair: TestPair): Promise<void> {
    if (isStopping) return;
    // Only for whoever has started testing. Their two people and the shop come first, and in one transaction.
    const sellerId = await findShop(createDatabase(tools.pool), pair.sellerId);
    if (sellerId === undefined) return;
    const isOver = () => isStopping;
    const neighbors = await addNeighbors(tools, isOver);
    const scene: Scene = { ...tools, buyerId: pair.buyerId, sellerId, neighbors, isOver };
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
    const known = running.get(buyerId);
    if (known !== undefined) return known;
    last = last
      .then(() => make(pair))
      .catch(complain)
      .finally(() => {
        running.delete(buyerId);
        doneAt.set(buyerId, Date.now());
      });
    running.set(buyerId, last);
    return last;
  }

  return {
    fill: async (pair) => {
      const isFree = running.size === 0;
      const done = begin(pair);
      if (isFree) await atMost(done, LONGEST_WAIT_MS);
    },
    keepFresh: (pair) => {
      if (Date.now() - (doneAt.get(pair.buyerId) ?? 0) >= FRESH_MS) begin(pair).catch(complain);
    },
    isDone: () => last,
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
