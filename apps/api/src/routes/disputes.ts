import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';

import type { MoneyRouteOptions } from './money-options.ts';

export const disputeRoutes: FastifyPluginAsyncZod<MoneyRouteOptions> = async () => {};
