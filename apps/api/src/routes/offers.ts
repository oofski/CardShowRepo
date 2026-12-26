import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';

import type { PhotoRouteOptions } from './photos.ts';

export const offerRoutes: FastifyPluginAsyncZod<PhotoRouteOptions> = async () => {};
