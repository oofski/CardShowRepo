import { loadConfig } from '@app/config';
import { createLogger, exitOnFatalError } from '@app/observability';

import { runMigrations } from '../src/index.ts';

const config = loadConfig(process.env);
// A Postgres error quotes the rows that break a constraint. The level is fixed, so that LOG_LEVEL cannot
// hide a failed migration.
exitOnFatalError(
  createLogger({ service: 'migrate', level: 'info', rawErrorMessages: config.isLocal }),
);
await runMigrations(config.database);
