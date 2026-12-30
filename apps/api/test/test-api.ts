import { randomUUID } from 'node:crypto';

import {
  type BusinessConfig,
  businessConfig,
  type DatabaseConfig,
  type Limit,
  type LimitedRoute,
} from '@app/config';
import {
  addresses,
  bids,
  booths,
  cards,
  createDatabase,
  createJobSender,
  createPool,
  type Database,
  itemPhotos,
  items,
  moneyMoves,
  offers,
  reservations,
  sales,
  sellerAccounts,
  sellerInvites,
  sellerMembers,
  shows,
  users,
} from '@app/db';
import { type DealState, isRunning, type PaymentState } from '@app/domain';
import { createTestDatabase, type TestDatabase } from '@app/db/testing';
import { cardWords, countExtraWords } from '@app/domain';
import { createLogger } from '@app/observability';
import { createSupabaseAuth, createSupabaseStorage, type PhotoStorage } from '@app/providers';
import {
  createFakeGrader,
  createFakePayments,
  type FakeAuth,
  type FakeAuthUser,
  type FakeGrader,
  type FakePayments,
  type FakeStorage,
  startFakeAuth,
  startFakeStorage,
} from '@app/providers/testing';
import { eq } from 'drizzle-orm';
import type { FastifyInstance, InjectOptions, LightMyRequestResponse } from 'fastify';
import { type Mock, vi } from 'vitest';

import { type AppDependencies, buildApp } from '../src/app.ts';
import { loadTitle } from '../src/deals.ts';
import type { ReportError } from '../src/errors.ts';
import { openTestWorld, type TestWorld } from '../src/test-world/world.ts';
import { UndeclaredRefusals } from './undeclared-refusals.ts';

export interface Person extends FakeAuthUser {
  handle: string;
  /** Instead of the token that they get when they sign in now. */
  token?: string;
}

export interface TestApi {
  app: FastifyInstance;
  auth: FakeAuth;
  storage: FakeStorage;
  /** What the API uses to read it. */
  photoStorage: PhotoStorage;
  /** Stands in for Stripe. */
  payments: FakePayments;
  /** Stands in for PSA. Online there is no grader yet. */
  grader: FakeGrader;
  /** With the few rights of the API. */
  db: Database;
  /** For what only a person at the database may do, such as making somebody an admin. */
  asOwner: Database;
  database: TestDatabase;
  /** Only with withTestWorld. two-worlds.ts has the helpers for it. */
  testWorld: { database: TestDatabase; opened: TestWorld; problems: unknown[] } | undefined;
  reportError: Mock<ReportError>;
  call: (
    who: FakeAuthUser | Person | undefined,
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
    owner: Pick<Person, 'id'>,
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
  /** Where someone gets their cards. */
  addAddress: (userId: string, values?: Partial<typeof addresses.$inferInsert>) => Promise<string>;
  /**
   * An online sale in any state, with its accepted offer, its charge and its item in the same state. Without
   * the checks of a request, and without anything at the payment provider.
   */
  addOnlineSale: (
    itemId: string,
    values?: Partial<typeof sales.$inferInsert>,
  ) => Promise<{ saleId: string; offerId: string; buyerId: string }>;
  /** An open bid on a graded card that everyone sees already. It has a card and a bidder of its own at first. */
  addBid: (values?: Partial<typeof bids.$inferInsert>) => Promise<string>;
  /** A sale that everyone may see: it was completed online. */
  addPublicSale: (
    itemId: string,
    values?: Partial<typeof sales.$inferInsert>,
  ) => Promise<{ saleId: string; buyerId: string }>;
  /** The dates of a show, as its page shows them. */
  datesOf: (showId: string) => Promise<string[]>;
  /** Fails when the API has refused something in a way that its document does not name. */
  close: () => Promise<void>;
}

export const DAY = 24 * 60 * 60 * 1_000;

/** The columns of a sale at a booth that are always the same. */
export const AT_BOOTH = {
  channel: 'booth',
  state: 'completed',
  paymentState: 'none',
  completedAt: new Date(),
} as const;

const MANY = [{ max: 1_000_000_000, seconds: 60 }];
const { routes } = businessConfig.limits;
/** For tests that ask more often than people do. */
const NO_LIMITS: BusinessConfig['limits'] = {
  ...businessConfig.limits,
  person: MANY,
  address: MANY,
  waitlist: { address: MANY, everybody: MANY },
  routes: Object.fromEntries(Object.keys(routes).map((kind) => [kind, MANY])) as Record<
    LimitedRoute, // Object.keys() only says string
    Limit[]
  >,
};
export const APP_ORIGIN = 'https://app.example.com';
/** What an app in a test has in common with the one on a developer's machine. */
export const LOCAL = {
  limits: NO_LIMITS,
  clientAddress: { from: 'socket' },
  isLocal: true,
  appOrigin: APP_ORIGIN,
} as const;

type Adders = Pick<TestApi, Extract<keyof TestApi, `add${string}`> | 'holdItem' | 'datesOf'>;

/** What the tests put into one database, without the checks of a request. */
export function createAdders({
  app,
  auth,
  db,
  asOwner,
}: Pick<TestApi, 'app' | 'auth' | 'db' | 'asOwner'>): Adders {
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
    await (account?.isAdmin ? asOwner : db).insert(users).values({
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

  const addAddress: TestApi['addAddress'] = async (userId, values) => {
    const id = randomUUID();
    const place = { line1: '1 Main St', city: 'Dallas', region: 'TX', postalCode: '75201' };
    await db.insert(addresses).values({ id, userId, name: 'Someone', ...place, ...values });
    return id;
  };

  const PAYMENT_OF: Record<DealState, PaymentState> = {
    reserved: 'processing',
    sold: 'paid',
    shipped: 'paid',
    delivered: 'paid',
    disputed: 'paid',
    completed: 'payout_pending',
    refunded: 'refund_pending',
    cancelled: 'cancelling',
  };
  const addOnlineSale: TestApi['addOnlineSale'] = async (itemId, values) => {
    const saleId = values?.id ?? randomUUID();
    const buyerId = values?.buyerId ?? (await addPerson()).id;
    const [item] = await db.select().from(items).where(eq(items.id, itemId));
    if (item === undefined) throw new Error('No item');
    const [seller] = await db
      .select()
      .from(sellerAccounts)
      .where(eq(sellerAccounts.id, item.sellerId));
    if (seller === undefined) throw new Error('No seller');
    const state = values?.state ?? 'sold';
    const paymentState = values?.paymentState ?? PAYMENT_OF[state];
    const wasPaid = state !== 'reserved' && state !== 'cancelled';
    const sale = {
      priceCents: 10_000,
      shippingPaidBy: 'seller' as const,
      processingCents: 320,
      appFeeCents: 80,
      ...values,
    };
    const paymentMethodRef = 'pm_test';
    const offerId = await addOffer(itemId, {
      buyerId,
      channel: 'online',
      status: 'accepted',
      amountCents: sale.priceCents,
      shippingPaidBy: sale.shippingPaidBy,
      shippingCents: sale.shippingCents ?? 0,
      paymentMethodRef,
    });
    await db.insert(sales).values({
      sellerId: item.sellerId,
      soldBy: seller.ownerUserId,
      channel: 'online',
      state,
      paymentState,
      paymentProblem: paymentState === 'failed' ? 'declined' : null,
      dueAt: isRunning(state) ? new Date(Date.now() + DAY) : null,
      soldAt: wasPaid ? new Date() : null,
      completedAt: state === 'completed' ? new Date() : null,
      endedBecause: state === 'refunded' || state === 'cancelled' ? 'cancelled_by_seller' : null,
      shipToId: values?.shipToId ?? (await addAddress(buyerId, { replacedAt: new Date() })),
      ...sale,
      id: saleId,
      itemId,
      buyerId,
      offerId,
    });
    await db.insert(moneyMoves).values({
      saleId,
      kind: 'charge',
      amountCents: sale.priceCents + (sale.shippingCents ?? 0),
      paymentMethodRef,
      status: wasPaid ? 'done' : 'waiting',
      providerRef: wasPaid ? `pi_${saleId}` : null,
    });
    if (state === 'reserved') await db.insert(reservations).values({ itemId, buyerId, offerId });
    const saleState = state === 'cancelled' ? 'available' : state;
    await db.update(items).set({ saleState }).where(eq(items.id, itemId));
    return { saleId, offerId, buyerId };
  };

  const addBid: TestApi['addBid'] = async (values) => {
    const id = randomUUID();
    const isBox = values?.sealedProductId !== undefined && values.sealedProductId !== null;
    const slab = { grader: 'PSA', grade: '10' } as const;
    await db.insert(bids).values({
      id,
      title: 'A card',
      amountCents: 10_000,
      isAnonymous: true,
      paymentMethodRef: 'pm_test',
      createdAt: new Date(Date.now() - 2 * 60 * 60_000), // before the last full hour
      expiresAt: new Date(Date.now() + DAY),
      ...(!isBox && slab),
      ...values,
      cardId: isBox ? null : (values?.cardId ?? (await addCard())),
      buyerId: values?.buyerId ?? (await addPerson()).id,
    });
    return id;
  };

  const addPublicSale: TestApi['addPublicSale'] = (itemId, values) =>
    addOnlineSale(itemId, { state: 'completed', paymentState: 'paid_out', ...values });

  return {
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
    addAddress,
    addOnlineSale,
    addBid,
    addPublicSale,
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
  };
}

/** As the settings give it to the services: with the name that each connection asks for (D73). */
export const asTestWorld = ({ config }: Pick<TestDatabase, 'config'>): DatabaseConfig => ({
  ...config,
  poolMax: 2,
  mustBe: new URL(config.url).pathname.slice(1),
});

/** The whole API on a database of its own. Only Supabase and Stripe are stand-ins. */
export async function startTestApi(
  databaseServerUrl: string,
  {
    adminsNeedSecondFactor = false,
    connections = 5,
    withTestWorld = false,
    logs,
    ...surroundings
  }: {
    adminsNeedSecondFactor?: boolean;
    connections?: number;
    /** Next to the real one, on a database of its own (D73). */
    withTestWorld?: boolean;
    /** Gets every line that the API logs, as in production. */
    logs?: string[];
  } & Partial<
    Pick<
      AppDependencies,
      'limits' | 'limiter' | 'clientAddress' | 'isLocal' | 'graders' | 'pushKey' | 'teamEmailDomain'
    >
  > = {},
): Promise<TestApi> {
  const [auth, storage] = [await startFakeAuth(), await startFakeStorage()];
  const database = await createTestDatabase(databaseServerUrl);
  const pool = createPool(
    { ...database.config, poolMax: connections },
    { applicationName: 'test', onConnectionError: () => {} },
  );
  const db = createDatabase(pool);
  const ownerPool = createPool(
    { ...database.owner, poolMax: 3 },
    { applicationName: 'owner', onConnectionError: () => {} },
  );
  const asOwner = createDatabase(ownerPool);
  const reportError = vi.fn<ReportError>();
  const payments = createFakePayments();
  const grader = createFakeGrader('PSA');
  const photoStorage = createSupabaseStorage({
    url: storage.url,
    secretKey: 'sb_secret_test',
    maxBytes: businessConfig.photos.uploadBytes,
  });
  await photoStorage.prepare();
  const jobs = createJobSender(database.config, () => {});
  const refusals = new UndeclaredRefusals();
  const testDatabase = withTestWorld ? await createTestDatabase(databaseServerUrl) : undefined;
  /** Examples that could not be made. Nobody waits for them, so nobody else would see it. */
  const problems: unknown[] = [];
  const testWorld = testDatabase && {
    database: testDatabase,
    problems,
    opened: openTestWorld({
      database: asTestWorld(testDatabase),
      storage: photoStorage,
      appUrl: APP_ORIGIN,
      logger: { warn: () => {}, error: () => {} },
      reportError: (error) => problems.push(error),
    }),
  };
  const app = await buildApp({
    ...LOCAL,
    graders: [grader.provider],
    ...surroundings,
    logger: createLogger(
      { service: 'api', level: logs === undefined ? 'info' : 'trace', rawErrorMessages: false },
      {
        write: (line) => {
          logs?.push(line);
          refusals.read(line);
        },
      },
    ),
    reportError,
    isDatabaseReady: () => Promise.resolve(true),
    serveDocs: false,
    pool,
    auth: createSupabaseAuth({ url: auth.url, publishableKey: 'test' }),
    payments: payments.provider,
    storage: photoStorage,
    jobs,
    adminsNeedSecondFactor,
    testWorld: testWorld?.opened,
  });
  await app.ready();

  return {
    ...createAdders({ app, auth, db, asOwner }),
    app,
    auth,
    storage,
    photoStorage,
    payments,
    grader,
    db,
    asOwner,
    database,
    testWorld,
    reportError,
    call: async (who, method, url, body) => {
      const headers: Record<string, string> = {};
      if (who !== undefined) {
        const token = ('token' in who && who.token) || (await auth.tokenFor(who));
        headers['authorization'] = `Bearer ${token}`;
      }
      if (typeof body === 'string' || Buffer.isBuffer(body)) headers['content-type'] = 'text/csv';
      const options: InjectOptions = { method, url, headers };
      return app.inject(body === undefined ? options : { ...options, payload: body });
    },
    close: async () => {
      await app.close();
      await jobs.stop();
      await testWorld?.opened.stop();
      await pool.end();
      await ownerPool.end();
      await testDatabase?.drop();
      await database.drop();
      await auth.close();
      await storage.close();
      await refusals.check(app);
    },
  };
}
