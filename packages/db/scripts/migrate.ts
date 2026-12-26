import { loadConfig } from '@app/config';
import { createLogger, exitOnFatalError } from '@app/observability';

import { runMigrations } from '../src/index.ts';

const config = loadConfig(process.env);
// The API and the worker sign in as somebody who cannot change tables, so the address is another one. Before
// exitOnFatalError(), which would take this message away.
if (config.migrateDatabase === undefined && !config.isLocal) {
  throw new Error('MIGRATE_DATABASE_URL: required, with the owner of the tables');
}
// A Postgres error quotes the rows that break a constraint. The level is fixed, so that LOG_LEVEL cannot
// hide a failed migration.
exitOnFatalError(
  createLogger({ service: 'migrate', level: 'info', rawErrorMessages: config.isLocal }),
);
await runMigrations(config.migrateDatabase ?? config.database);
