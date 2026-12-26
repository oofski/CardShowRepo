import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';

import type { MoneyRouteOptions } from './money-options.ts';

/** In a plugin of its own, because it needs the body as it came, byte for byte. */
export const webhookRoutes: FastifyPluginAsyncZod<MoneyRouteOptions> = async () => {};
