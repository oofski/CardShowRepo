import { defineConfig } from 'drizzle-kit';

// `generate` and `check` need no database, so there are no credentials here. Migrations are applied by
// scripts/migrate.ts, never by `drizzle-kit migrate` or `push`.
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/schema/index.ts',
  out: './migrations',
  schemaFilter: ['app'],
  casing: 'snake_case', // the same as in src/pool.ts
  strict: true,
  verbose: true,
});
