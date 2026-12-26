import { randomUUID } from 'node:crypto';

import { businessConfig } from '@app/config';
import {
  booths,
  cards,
  createDatabase,
  createJobSender,
  createPool,
  type Database,
  itemPhotos,
  items,
  offers,
  reservations,
  sellerAccounts,
  sellerInvites,
  sellerMembers,
  shows,
  users,
} from '@app/db';
import { createTestDatabase, type TestDatabase } from '@app/db/testing';
import { cardWords, countExtraWords } from '@app/domain';
import { createLogger } from '@app/observability';
import {
  createStubPayoutProvider,
  createSupabaseAuth,
  createSupabaseStorage,
  type PhotoStorage,
} from '@app/providers';
import {
  type FakeAuth,
  type FakeAuthUser,
  type FakeStorage,
  startFakeAuth,
  startFakeStorage,
} from '@app/providers/testing';
import { eq } from 'drizzle-orm';
import type { FastifyInstance, InjectOptions, LightMyRequestResponse } from 'fastify';
import { type Mock, vi } from 'vitest';

import { buildApp } from '../src/app.ts';
import { loadTitle } from '../src/deals.ts';
import type { ReportError } from '../src/errors.ts';

export interface Person extends FakeAuthUser {
  handle: string;
}

export interface TestApi {
  app: FastifyInstance;
  auth: FakeAuth;
  storage: FakeStorage;
  /** What the API uses to read it. */
  photoStorage: PhotoStorage;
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
  /** A photo that a worker has finished. */
  addPhoto: (itemId: string, values?: Partial<typeof itemPhotos.$inferInsert>) => Promise<string>;
  /** One day next week in Chicago, unless values say something else. The days follow from the times. */
  addShow: (values?: Partial<typeof shows.$inferInsert>) => Promise<string>;
  /** A booth that everyone sees and the show has not confirmed. */
  addBooth: (
    showId: string,
    sellerId: string,
    values?: Partial<typeof booths.$inferInsert>,
  ) => Promise<string>;
  /** An open offer at the booth, of a new person unless values say who. Without the checks of a request. */
  addOffer: (itemId: string, values?: Partial<typeof offers.$inferInsert>) => Promise<string>;
  /** Holds the item for the buyer of an accepted offer, for half an hour. */
  holdItem: (itemId: string, values?: Partial<typeof reservations.$inferInsert>) => Promise<string>;
  /** The dates of a show, as its page shows them. */
  datesOf: (showId: string) => Promise<string[]>;
  close: () => Promise<void>;
}

export const DAY = 24 * 60 * 60 * 1_000;

/** The whole API on a database of its own. Only Supabase Auth and the payout provider are stand-ins. */
export async function startTestApi(databaseServerUrl: string): Promise<TestApi> {
  const [auth, storage] = [await startFakeAuth(), await startFakeStorage()];
  const database = await createTestDatabase(databaseServerUrl);
  const pool = createPool(database.config, {
    applicationName: 'test',
    onConnectionError: () => {},
  });
  const db = createDatabase(pool);
  const reportError = vi.fn<ReportError>();
  const photoStorage = createSupabaseStorage({
    url: storage.url,
    secretKey: 'sb_secret_test',
    maxBytes: businessConfig.photos.uploadBytes,
  });
  await photoStorage.prepare();
  const jobs = createJobSender(database.config, () => {});
  const app = await buildApp({
    logger: createLogger({ service: 'api', level: 'silent', rawErrorMessages: false }),
    reportError,
    isDatabaseReady: () => Promise.resolve(true),
    serveDocs: false,
    pool,
    auth: createSupabaseAuth({ url: auth.url, publishableKey: 'test' }),
    payouts: createStubPayoutProvider(),
    storage: photoStorage,
    jobs,
  });
  await app.ready();

  const addCard: TestApi['addCard'] = async (values) => {
    const id = randomUUID();
    const card = {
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
    } as const;
    await db.insert(cards).values({
      id,
      identityKey: id,
      searchWords: cardWords(card),
      extraWords: countExtraWords(card),
      ...card,
    });
    return id;
  };

  const addPerson: TestApi['addPerson'] = async (authValues, account) => {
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
  };

  const addOffer: TestApi['addOffer'] = async (itemId, values) => {
    const id = randomUUID();
    const [item] = await db.select().from(items).where(eq(items.id, itemId));
    if (item === undefined) throw new Error('No item');
    await db.insert(offers).values({
      id,
      itemId,
      sellerId: item.sellerId,
      madeBy: 'buyer',
      itemTitle: (await loadTitle(db, itemId)) ?? 'An item',
      channel: 'booth',
      amountCents: 1_000,
      expiresAt: new Date(Date.now() + 30 * 60_000),
      ...values,
      buyerId: values?.buyerId ?? (await addPerson()).id,
    });
    return id;
  };

  return {
    app,
    auth,
    storage,
    photoStorage,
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
    addPerson,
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
    addPhoto: async (itemId, values) => {
      const id = randomUUID();
      const shown = { status: 'ready', rendering: 1 } as const;
      await db.insert(itemPhotos).values({ id, itemId, kind: 'front', ...shown, ...values });
      return id;
    },
    addShow: async (values) => {
      const id = randomUUID();
      const startsAt = values?.startsAt ?? new Date(Date.now() + 7 * DAY);
      const endsAt = values?.endsAt ?? new Date(startsAt.getTime() + DAY / 3);
      await db.insert(shows).values({
        id,
        name: 'Test Show',
        venue: 'Test Hall',
        city: 'Dallas',
        region: 'TX',
        timeZone: 'America/Chicago',
        days: [{ opensAt: startsAt.toISOString(), closesAt: endsAt.toISOString() }],
        ...values,
        startsAt,
        endsAt,
      });
      return id;
    },
    addBooth: async (showId, sellerId, values) => {
      const id = randomUUID();
      const status = values?.status ?? 'claimed';
      const showAgrees = status !== 'claimed';
      await db.insert(booths).values({ id, showId, sellerId, showAgrees, ...values, status });
      return id;
    },
    addOffer,
    holdItem: async (itemId, values) => {
      const id = randomUUID();
      const buyerId = values?.buyerId ?? (await addPerson()).id;
      const offerId = await addOffer(itemId, { buyerId, status: 'accepted' });
      const expiresAt = new Date(Date.now() + 30 * 60_000);
      await db.insert(reservations).values({ id, itemId, offerId, expiresAt, ...values, buyerId });
      await db.update(items).set({ saleState: 'reserved' }).where(eq(items.id, itemId));
      return id;
    },
    datesOf: async (showId) => {
      const response = await app.inject({ method: 'GET', url: `/v1/shows/${showId}` });
      return response.json<{ days: { date: string }[] }>().days.map((day) => day.date);
    },
    close: async () => {
      await app.close();
      await jobs.stop();
      await pool.end();
      await database.drop();
      await auth.close();
      await storage.close();
    },
  };
}
