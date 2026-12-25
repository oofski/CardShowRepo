import { randomUUID } from 'node:crypto';

import { businessConfig } from '@app/config';
import {
  createDatabase,
  cards,
  createPool,
  type Database,
  items,
  sellerAccounts,
  sellerInvites,
  sellerMembers,
  users,
} from '@app/db';
import { createTestDatabase, type TestDatabase } from '@app/db/testing';
import { createLogger } from '@app/observability';
import { createStubPayoutProvider, createSupabaseAuth } from '@app/providers';
import { type FakeAuth, type FakeAuthUser, startFakeAuth } from '@app/providers/testing';
import type { FastifyInstance, InjectOptions, LightMyRequestResponse } from 'fastify';
import { type Mock, vi } from 'vitest';

import { buildApp } from '../src/app.ts';
import type { ReportError } from '../src/errors.ts';

export interface Person extends FakeAuthUser {
  handle: string;
}

export interface TestApi {
  app: FastifyInstance;
  auth: FakeAuth;
  db: Database;
  database: TestDatabase;
  reportError: Mock<ReportError>;
  call: (
    who: FakeAuthUser | undefined,
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    url: string,
    /** An object is sent as JSON, and a text or a Buffer as CSV. */
    body?: Record<string, unknown> | string | Buffer,
  ) => Promise<LightMyRequestResponse>;
  /** Writes the account to the database, without the sign-up request. */
  addPerson: (
    auth?: Partial<FakeAuthUser>,
    account?: Partial<typeof users.$inferInsert>,
  ) => Promise<Person>;
  addSeller: (
    owner: Person,
    values?: Partial<typeof sellerAccounts.$inferInsert>,
  ) => Promise<string>;
  addStaff: (sellerId: string, person: Person) => Promise<void>;
  addInvite: (
    sellerId: string,
    email: string,
    values?: Partial<typeof sellerInvites.$inferInsert>,
  ) => Promise<string>;
  /** A card from an imported list, unless source says something else. */
  addCard: (values?: Partial<typeof cards.$inferInsert>) => Promise<string>;
  /** A raw card that is private and not shipped, so that nothing keeps it from being published. */
  addItem: (sellerId: string, values?: Partial<typeof items.$inferInsert>) => Promise<string>;
  close: () => Promise<void>;
}

/** The whole API on a database of its own. Only Supabase Auth and the payout provider are stand-ins. */
export async function startTestApi(databaseServerUrl: string): Promise<TestApi> {
  const auth = await startFakeAuth();
  const database = await createTestDatabase(databaseServerUrl);
  const pool = createPool(database.config, {
    applicationName: 'test',
    onConnectionError: () => {},
  });
  const db = createDatabase(pool);
  const reportError = vi.fn<ReportError>();
  const app = await buildApp({
    logger: createLogger({ service: 'api', level: 'silent', rawErrorMessages: false }),
    reportError,
    isDatabaseReady: () => Promise.resolve(true),
    serveDocs: false,
    pool,
    auth: createSupabaseAuth({ url: auth.url, publishableKey: 'test' }),
    payouts: createStubPayoutProvider(),
  });
  await app.ready();

  const addCard: TestApi['addCard'] = async (values) => {
    const id = randomUUID();
    await db.insert(cards).values({
      id,
      identityKey: id,
      sport: 'baseball',
      brand: 'Topps',
      year: '2024',
      setName: 'Chrome',
      insertName: '',
      cardNumber: '1',
      variation: '',
      parallel: '',
      player: 'Shohei Ohtani',
      source: 'test list',
      ...values,
    });
    return id;
  };

  return {
    app,
    auth,
    db,
    database,
    reportError,
    call: async (who, method, url, body) => {
      const headers: Record<string, string> =
        who === undefined ? {} : { authorization: `Bearer ${await auth.tokenFor(who)}` };
      if (typeof body === 'string' || Buffer.isBuffer(body)) headers['content-type'] = 'text/csv';
      const options: InjectOptions = { method, url, headers };
      return app.inject(body === undefined ? options : { ...options, payload: body });
    },
    addPerson: async (authValues, account) => {
      const user = auth.addUser(authValues);
      const handle = account?.handle ?? `u_${randomUUID().slice(0, 13).replace('-', '_')}`;
      const now = new Date();
      await db.insert(users).values({
        id: user.id,
        displayName: 'Test Person',
        email: user.emailConfirmed ? user.email : null,
        emailConfirmedAt: user.emailConfirmed ? now : null,
        phone: user.phoneConfirmed ? user.phone : null,
        phoneConfirmedAt: user.phoneConfirmed ? now : null,
        verificationLevel: user.emailConfirmed && user.phoneConfirmed ? 1 : 0,
        ageConfirmed: businessConfig.minimumAge,
        ageConfirmedAt: now,
        ...account,
        handle,
      });
      return Object.assign(user, { handle });
    },
    addSeller: async (owner, values) => {
      const id = randomUUID();
      await db.insert(sellerAccounts).values({ id, ownerUserId: owner.id, ...values });
      await db.insert(sellerMembers).values({ sellerId: id, userId: owner.id, role: 'owner' });
      return id;
    },
    addStaff: async (sellerId, person) => {
      await db.insert(sellerMembers).values({ sellerId, userId: person.id, role: 'staff' });
    },
    addInvite: async (sellerId, email, values) => {
      const id = randomUUID();
      const expiresAt = new Date(Date.now() + 60_000);
      await db.insert(sellerInvites).values({ id, sellerId, email, expiresAt, ...values });
      return id;
    },
    addCard,
    addItem: async (sellerId, values) => {
      const id = randomUUID();
      const cardId = values?.cardId === undefined ? await addCard() : values.cardId;
      await db.insert(items).values({ id, sellerId, ships: false, ...values, cardId });
      return id;
    },
    close: async () => {
      await app.close();
      await pool.end();
      await database.drop();
      await auth.close();
    },
  };
}
