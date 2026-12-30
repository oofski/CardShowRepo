import { createDatabase } from '@app/db';
import { InvalidTokenError } from '@app/providers';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';

import { type AccessOptions, adminAtDoor, requireAccess } from '../access.ts';
import { loadAccount } from '../accounts.ts';
import { HttpError, testingOver } from '../errors.ts';
import { findPair, type TestPair } from './pair.ts';
import { worldProblem } from './world.ts';

/** Who somebody is in the test world, once the door has let them through. Held weakly, so nothing has to clean it up. */
const testers = new WeakMap<FastifyRequest, string>();

/** For the sign-in behind the door. It throws without the door, so that nothing there opens without it. */
export function testerOf(req: FastifyRequest): string {
  const id = testers.get(req);
  if (id === undefined) throw new Error('Nobody has come through the door of the test world');
  return id;
}

type DoorOptions = Omit<AccessOptions, 'rule' | 'tokenOf' | 'loadAccount'> & {
  /** All of these are of the real world. */
  pool: Pool;
  /** Hears of everybody who comes through, and which of their two they are. */
  onEnter: (pair: TestPair, person: string) => void;
};

/**
 * Stands in front of every route of the test world (D73), and asks for the same as in front of /admin: a real admin, with
 * their second step. And they are only one of their own two test people. It asks the real database for nothing else.
 */
export function openDoor(scope: FastifyInstance, { pool, onEnter, ...options }: DoorOptions): void {
  const db = createDatabase(pool);
  requireAccess(scope, {
    ...options,
    loadAccount: (userId) => loadAccount(db, userId),
    rule: { who: 'admin' },
  });
  scope.addHook('onRequest', async (req) => {
    const { person } = req.params as { person: string }; // in the prefix of the scope
    const pair = await findPair(db, adminAtDoor(req).id);
    if (pair === undefined || (pair.buyerId !== person && pair.sellerId !== person)) {
      throw testingOver();
    }
    testers.set(req, person);
    onEnter(pair, person);
  });
  // What it throws goes on to the handler of the whole API.
  scope.setErrorHandler((error, req) => {
    throw testers.has(req) ? behindTheDoor(error) : error;
  });
}

function behindTheDoor(error: unknown): unknown {
  // The app takes a 401 as one about the sign-in of the admin, and would forget that.
  const isSignIn =
    error instanceof InvalidTokenError || (error instanceof HttpError && error.statusCode === 401);
  return isSignIn ? testingOver() : worldProblem(error);
}
