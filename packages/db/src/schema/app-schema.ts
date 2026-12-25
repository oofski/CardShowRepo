import { pgSchema } from 'drizzle-orm/pg-core';

/**
 * Every table of ours goes in this schema, not in "public": Supabase serves "public" through its own
 * HTTP API, which would bypass the authorization in ours.
 */
export const appSchema = pgSchema('app');
