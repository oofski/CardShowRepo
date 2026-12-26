import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';

import type { PhotoRouteOptions } from './photos.ts';

export const saleRoutes: FastifyPluginAsyncZod<PhotoRouteOptions> = async () => {};
