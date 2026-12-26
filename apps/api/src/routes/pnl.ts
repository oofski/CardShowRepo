import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';

export const pnlRoutes: FastifyPluginAsyncZod<{ pool: Pool }> = async () => {};
