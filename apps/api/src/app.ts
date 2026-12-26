import { randomUUID } from 'node:crypto';

import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import { createDatabase, type JobSender } from '@app/db';
import type { AuthProvider, PayoutProvider, PhotoStorage } from '@app/providers';
import { fastify, type FastifyBaseLogger, type FastifyInstance } from 'fastify';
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
import { handleErrors, type ReportError, sendError } from './errors.ts';
import { RequestLog } from './request-log.ts';
import { adminRoutes } from './routes/admin.ts';
import { boothRoutes } from './routes/booths.ts';
import { cardRoutes } from './routes/cards.ts';
import { healthRoutes } from './routes/health.ts';
import { importRoutes } from './routes/imports.ts';
import { inviteRoutes } from './routes/invites.ts';
import { itemRoutes } from './routes/items.ts';
import { listingRoutes } from './routes/listings.ts';
import { meRoutes } from './routes/me.ts';
import { messageRoutes } from './routes/messages.ts';
import { offerRoutes } from './routes/offers.ts';
import { photoRoutes } from './routes/photos.ts';
import { pnlRoutes } from './routes/pnl.ts';
import { safetyRoutes } from './routes/safety.ts';
import { saleRoutes } from './routes/sales.ts';
import { scanRoutes } from './routes/scan.ts';
import { sellerRoutes } from './routes/seller.ts';
import { showRoutes } from './routes/shows.ts';

export interface AppDependencies {
  logger: FastifyBaseLogger;
  reportError: ReportError;
  isDatabaseReady: () => Promise<boolean>;
  pool: Pool;
  auth: AuthProvider;
  payouts: PayoutProvider;
  storage: PhotoStorage;
  jobs: JobSender;
  /** Serve the API documentation at /documentation. */
  serveDocs: boolean;
}

/** Builds the app without listening. The order matters: plugins inherit only what is set before them. */
export async function buildApp(deps: AppDependencies) {
  const app = fastify({
    loggerInstance: deps.logger,
    logController: new RequestLog(),
    genReqId: () => randomUUID(), // a request id from the client is never trusted
    requestTimeout: 30_000,
    // A malformed URL skips the error handler and every hook, and Fastify's own reply repeats the URL.
    frameworkErrors: (error, req, reply) => {
      req.log.info({ code: error.code }, 'request rejected');
      reply.header('x-request-id', req.id);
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
  app.addHook('onRequest', async (req, reply) => {
    reply.header('x-request-id', req.id);
  });

  await app.register(swagger, {
    openapi: {
      openapi: '3.1.0',
      info: { title: 'Card Show Marketplace API', version: '1.0.0' },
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

  await app.register(healthRoutes, { isDatabaseReady: deps.isDatabaseReady });
  await app.register(v1Routes, { ...deps, prefix: '/v1' });
  return app;
}

/** Everything that clients use. Nothing in here can be reached without passing requireAccess. */
async function v1Routes(app: FastifyInstance, deps: AppDependencies): Promise<void> {
  const { pool, auth, payouts, storage, jobs, reportError } = deps;
  const photos = { pool, storage, jobs, reportError };
  const db = createDatabase(pool);
  requireAccess(app, { auth, loadAccount: (userId) => loadAccount(db, userId) });
  await app.register(meRoutes, { pool, auth });
  await app.register(sellerRoutes, { pool, payouts });
  await app.register(inviteRoutes, { pool, auth });
  await app.register(cardRoutes, { pool });
  await app.register(listingRoutes, photos);
  await app.register(itemRoutes, photos);
  await app.register(photoRoutes, photos);
  await app.register(importRoutes, { pool });
  await app.register(scanRoutes, { pool });
  await app.register(showRoutes, { pool });
  await app.register(boothRoutes, { pool });
  await app.register(offerRoutes, photos);
  await app.register(saleRoutes, photos);
  await app.register(pnlRoutes, { pool });
  await app.register(messageRoutes, { pool });
  await app.register(safetyRoutes, { pool });
  await app.register(adminRoutes, { pool });
}

/**
 * Without this, close() waits about 73 seconds for any client that keeps its connection open, such as a
 * load balancer: Fastify's keep-alive timeout is 72 seconds.
 */
function closeConnectionsOnShutdown(app: FastifyInstance): void {
  let closing = false;
  app.addHook('preClose', async () => {
    closing = true;
    const timer = setInterval(() => app.server.closeIdleConnections(), 250).unref();
    app.server.once('close', () => clearInterval(timer));
  });
  app.addHook('onSend', async (_req, reply) => {
    if (closing) reply.header('connection', 'close');
  });
}
