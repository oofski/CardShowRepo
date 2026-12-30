import { randomUUID } from 'node:crypto';

import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import type { BusinessConfig, ClientAddress, GateSize } from '@app/config';
import { createDatabase, type JobSender, type Queryable } from '@app/db';
import type { AuthProvider, GraderProvider, PaymentProvider, PhotoStorage } from '@app/providers';
import {
  fastify,
  type FastifyBaseLogger,
  type FastifyInstance,
  type FastifyRequest,
} from 'fastify';
import {
  jsonSchemaTransform,
  jsonSchemaTransformObject,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import type { Pool } from 'pg';

import { requireAccess } from './access.ts';
import { loadAccount } from './accounts.ts';
import { createNetworkReader } from './client-address.ts';
import { compressAnswers } from './compress.ts';
import { handleErrors, type ReportError, sendError } from './errors.ts';
import { addHeaders, setHeaders } from './headers.ts';
import { createGate, createLimiter, type Limiter } from './limits.ts';
import { DESCRIPTION } from './openapi.ts';
import { RequestLog } from './request-log.ts';
import { adminDashboardRoutes } from './routes/admin-dashboard.ts';
import { adminDisputeRoutes } from './routes/admin-disputes.ts';
import { adminCardRoutes } from './routes/admin-cards.ts';
import { adminItemRoutes } from './routes/admin-items.ts';
import { adminReportRoutes } from './routes/admin-reports.ts';
import { bidRoutes } from './routes/bids.ts';
import { followRoutes } from './routes/follows.ts';
import { marketRoutes } from './routes/market.ts';
import { noticeRoutes } from './routes/notices.ts';
import { notificationRoutes } from './routes/notifications.ts';
import { wantRoutes } from './routes/wants.ts';
import { adminSellerRoutes } from './routes/admin-sellers.ts';
import { adminTestingRoutes } from './routes/admin-testing.ts';
import { adminRoutes } from './routes/admin.ts';
import { boothRoutes } from './routes/booths.ts';
import { cardRoutes } from './routes/cards.ts';
import { collectionRoutes } from './routes/collections.ts';
import { deviceRoutes } from './routes/devices.ts';
import { disputeRoutes } from './routes/disputes.ts';
import { healthRoutes } from './routes/health.ts';
import { homeRoutes } from './routes/home.ts';
import { importRoutes } from './routes/imports.ts';
import { inviteRoutes } from './routes/invites.ts';
import { itemRoutes } from './routes/items.ts';
import { listingRoutes } from './routes/listings.ts';
import { meRoutes } from './routes/me.ts';
import { messageRoutes } from './routes/messages.ts';
import { offerRoutes } from './routes/offers.ts';
import { paymentMethodRoutes } from './routes/payment-methods.ts';
import { photoRoutes } from './routes/photos.ts';
import { pnlRoutes } from './routes/pnl.ts';
import { ratingRoutes } from './routes/ratings.ts';
import { safetyRoutes } from './routes/safety.ts';
import { saleDetailRoutes } from './routes/sale-details.ts';
import { saleRoutes } from './routes/sales.ts';
import { scanRoutes } from './routes/scan.ts';
import { sellerRoutes } from './routes/seller.ts';
import { settingsRoutes } from './routes/settings.ts';
import { showRoutes } from './routes/shows.ts';
import { sitemapRoutes } from './routes/sitemap.ts';
import { subscriptionRoutes } from './routes/subscriptions.ts';
import { teamRoutes } from './routes/team.ts';
import { waitlistRoutes } from './routes/waitlist.ts';
import { webhookRoutes } from './routes/webhooks.ts';
import { createTestAuth } from './test-world/auth.ts';
import { openDoor, testerOf } from './test-world/door.ts';
import type { TestWorld } from './test-world/world.ts';

/** Behind so many others whoever reads is better served by coming again. */
const MOST_WAITING = 100;
/** An answer stays in memory until it is read. The process has 1 GB, and needs up to half of it for its work. */
const MOST_UNREAD_BYTES = 300 * 1024 * 1024;
/** The largest that the app sends, 1,000 ids of reports, has 40 kB. A long one keeps everyone else waiting. */
const MOST_BYTES = 64 * 1024;

export interface AppDependencies {
  logger: FastifyBaseLogger;
  reportError: ReportError;
  isDatabaseReady: () => Promise<boolean>;
  pool: Pool;
  /** For /ready and /status. Without one they wait behind the requests. */
  healthPool?: Queryable;
  auth: AuthProvider;
  payments: PaymentProvider;
  /** Whom a seller can ask about the number of a slab. Without any the app does not offer that. */
  graders?: readonly GraderProvider[];
  storage: PhotoStorage;
  jobs: JobSender;
  /** For news on phones while the app is closed. Without it the app does not offer that. */
  pushKey?: string | undefined;
  /** Without one an admin has no more rights than everyone else (D34). */
  adminsNeedSecondFactor: boolean;
  /** Whoever comes from Microsoft with an address there is an admin (D72). Without it nobody is by their address. */
  teamEmailDomain?: string | undefined;
  limits: BusinessConfig['limits'];
  limiter?: Limiter;
  clientAddress: ClientAddress;
  /** On a developer's machine and in tests. */
  isLocal: boolean;
  /** Where the web app runs: https://app.example.com. No other page may call us from a browser. */
  appOrigin: string;
  /** Serve the API documentation at /documentation. */
  serveDocs: boolean;
  /** The second world, for admins who test (D73). Without it there is no testing mode. */
  testWorld?: TestWorld | undefined;
}

/** What the routes need. In the test world `auth` gets something else than the token of the request. */
interface RouteDependencies extends AppDependencies {
  tokenOf?: ((req: FastifyRequest) => string | undefined) | undefined;
}

/** Builds the app without listening. The order matters: plugins inherit only what is set before them. */
export async function buildApp(deps: AppDependencies) {
  const app = fastify({
    loggerInstance: deps.logger,
    logController: new RequestLog(),
    genReqId: () => randomUUID(), // a request id from the client is never trusted
    requestTimeout: 30_000,
    // Without a byte in either direction, or whoever does not read an answer would keep it in our memory for ever. An
    // import, our longest work, takes less.
    connectionTimeout: 60_000,
    // Whoever sends a byte a second must not keep a connection for minutes.
    http: { headersTimeout: 10_000, connectionsCheckingInterval: 5_000 },
    bodyLimit: MOST_BYTES,
    trustProxy: deps.clientAddress.from === 'forwarded' && deps.clientAddress.trusted,
    // A malformed URL skips the error handler and every hook, and Fastify's own reply repeats the URL.
    frameworkErrors: (error, req, reply) => {
      req.log.info({ code: error.code }, 'request rejected');
      addHeaders(req, reply, deps.appOrigin);
      sendError(req, reply, error.statusCode ?? 400, {
        code: 'invalid_request',
        message: 'The URL is not valid',
      });
    },
  }).withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  handleErrors(app, deps.reportError);
  closeConnectionsOnShutdown(app);
  app.removeContentTypeParser('text/plain'); // no route takes it
  setHeaders(app, deps.appOrigin);
  compressAnswers(app);

  await app.register(swagger, {
    openapi: {
      openapi: '3.1.0',
      info: {
        title: 'Card Show Marketplace API',
        version: '1.17.0', // from here on it can only grow, see contract.ts
        description: DESCRIPTION,
      },
      components: {
        securitySchemes: {
          bearerAuth: {
            type: 'http',
            scheme: 'bearer',
            bearerFormat: 'JWT',
            description: 'The access token from Supabase Auth',
          },
        },
      },
    },
    transform: jsonSchemaTransform,
    transformObject: jsonSchemaTransformObject,
  });
  if (deps.serveDocs) await app.register(swaggerUi, { routePrefix: '/documentation' });

  await app.register(healthRoutes, {
    isDatabaseReady: deps.isDatabaseReady,
    pool: deps.healthPool ?? deps.pool,
  });
  // For an API with an address of its own. On that of the website, the website answers.
  app.get('/robots.txt', { schema: { hide: true } }, (_req, reply) =>
    reply.type('text/plain; charset=utf-8').send('User-agent: *\nDisallow: /\n'),
  );
  await app.register(v1Routes, { ...deps, prefix: '/v1' });
  const { testWorld } = deps;
  if (testWorld !== undefined) {
    await app.register((scope) => testRoutes(scope, deps, testWorld), {
      prefix: '/v1/testing/:person',
    });
  }
  return app;
}

/**
 * The same routes a second time, on the test world (D73). `person` in the address is the test person whom the admin is.
 *
 * Every dependency stands here by itself. Never write "...deps": whatever somebody adds for the real world next year, such
 * as a service that writes to people, would come along without a word.
 */
async function testRoutes(
  app: FastifyInstance,
  deps: AppDependencies,
  { pool, storage, jobs, payments, filler }: TestWorld,
): Promise<void> {
  // Shared by the door and the routes, so that testing uses up nothing of what somebody may do as themselves.
  const limiter = createLimiter();
  openDoor(app, {
    pool: deps.pool,
    auth: deps.auth,
    payments: deps.payments,
    adminsNeedSecondFactor: deps.adminsNeedSecondFactor,
    limiter,
    limits: deps.limits,
    networkFor: createNetworkReader(deps),
    isBusy: () => isBusy(deps.pool),
    onEnter: (pair, person) => filler.keepFresh(pair, person),
  });
  await app.register(v1Routes, {
    logger: deps.logger,
    reportError: () => {}, // for what a person has to look at, and nobody has to here. A failure is reported all the same
    isDatabaseReady: () => Promise.resolve(true), // only /ready asks, which is not in here
    serveDocs: false,
    pool,
    auth: createTestAuth(pool),
    tokenOf: testerOf,
    payments,
    storage,
    jobs,
    adminsNeedSecondFactor: true, // nobody is an admin here, and nobody has one
    limits: deps.limits,
    limiter,
    clientAddress: deps.clientAddress,
    isLocal: deps.isLocal,
    appOrigin: deps.appOrigin,
  });
}

const isBusy = (pool: Pool): boolean =>
  pool.waitingCount >= MOST_WAITING || process.memoryUsage().arrayBuffers >= MOST_UNREAD_BYTES;

/** Everything that clients use. Nothing in here can be reached without passing requireAccess. */
async function v1Routes(app: FastifyInstance, deps: RouteDependencies): Promise<void> {
  const { pool, auth, payments, storage, jobs, reportError, adminsNeedSecondFactor } = deps;
  const { graders = [] } = deps;
  const photos = { pool, storage, jobs, reportError };
  const money = { ...photos, payments };
  const db = createDatabase(pool);
  const networkFor = createNetworkReader(deps);
  const limiter = deps.limiter ?? createLimiter();
  requireAccess(app, {
    auth,
    loadAccount: (userId) => loadAccount(db, userId),
    adminsNeedSecondFactor,
    limiter,
    limits: deps.limits,
    networkFor,
    payments,
    isBusy: () => isBusy(pool),
    tokenOf: deps.tokenOf,
  });
  const searches = gateFor(deps.limits.searchesAtOnce);
  const imports = gateFor(deps.limits.importsAtOnce);
  await app.register(settingsRoutes, { payments, graders, pushKey: deps.pushKey });
  await app.register(meRoutes, { pool, auth });
  await app.register(sellerRoutes, money);
  await app.register(inviteRoutes, { pool, auth });
  await app.register(cardRoutes, { pool, searches });
  await app.register(listingRoutes, { ...photos, searches });
  await app.register(itemRoutes, { ...money, graders });
  await app.register(photoRoutes, photos);
  await app.register(collectionRoutes, money);
  await app.register(importRoutes, { pool, payments, imports });
  await app.register(scanRoutes, { pool });
  await app.register(showRoutes, { pool });
  await app.register(boothRoutes, { pool });
  await app.register(offerRoutes, money);
  await app.register(bidRoutes, money);
  await app.register(marketRoutes, { pool });
  await app.register(sitemapRoutes, { pool });
  await app.register(saleRoutes, money);
  await app.register(saleDetailRoutes, money);
  await app.register(paymentMethodRoutes, money);
  await app.register(disputeRoutes, money);
  await app.register(ratingRoutes, money);
  await app.register(subscriptionRoutes, money);
  await app.register(pnlRoutes, { pool });
  await app.register(messageRoutes, { pool });
  await app.register(safetyRoutes, { pool });
  await app.register(notificationRoutes, { pool });
  await app.register(deviceRoutes, { pool, jobs });
  await app.register(wantRoutes, photos);
  await app.register(followRoutes, photos);
  await app.register(homeRoutes, photos);
  await app.register(noticeRoutes, { pool });
  await app.register(adminRoutes, { pool, jobs, reportError, networkFor });
  await app.register(teamRoutes, {
    pool,
    auth,
    reportError,
    adminsNeedSecondFactor,
    teamEmailDomain: deps.teamEmailDomain,
  });
  await app.register(adminTestingRoutes, { pool, testWorld: deps.testWorld });
  await app.register(adminDashboardRoutes, { pool, healthPool: deps.healthPool ?? pool });
  await app.register(adminReportRoutes, photos);
  await app.register(adminItemRoutes, photos);
  await app.register(adminCardRoutes, { pool, jobs });
  await app.register(adminDisputeRoutes, money);
  await app.register(adminSellerRoutes, money);
  const { waitlist: limits } = deps.limits;
  await app.register(waitlistRoutes, { pool, limiter, limits, networkFor, reportError });
  await app.register(webhookRoutes, money);
}

const gateFor = ({ seconds, ...size }: GateSize) =>
  createGate({ ...size, waitMs: seconds * 1_000 });

/**
 * Without this, close() waits about 73 seconds for any client that keeps its connection open, such as a
 * load balancer: Fastify's keep-alive timeout is 72 seconds.
 */
function closeConnectionsOnShutdown(app: FastifyInstance): void {
  let closing = false;
  app.addHook('preClose', async () => {
    closing = true;
    const timer = setInterval(() => app.server.closeIdleConnections(), 250).unref();
    // In a hall some phone is always in the middle of a request that takes minutes, and it can ask again. Without
    // this main.ts would give up after 8 seconds, as if something was wrong.
    setTimeout(() => app.server.closeAllConnections(), 6_000).unref();
    app.server.once('close', () => clearInterval(timer));
  });
  app.addHook('onSend', async (_req, reply) => {
    if (closing) reply.header('connection', 'close');
  });
}
