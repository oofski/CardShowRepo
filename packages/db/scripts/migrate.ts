import { loadConfig } from '@app/config';
import { createLogger, exitOnFatalError } from '@app/observability';

import { makeDatabase, runMigrations } from '../src/index.ts';

const config = loadConfig(process.env);
// The API and the worker sign in as somebody who cannot change tables, so the address is another one. Before
// exitOnFatalError(), which would take this message away.
if (config.migrateDatabase === undefined && !config.isLocal) {
  throw new Error('MIGRATE_DATABASE_URL: required, with the owner of the tables');
}
// A Postgres error quotes the rows that break a constraint. The level is fixed, so that LOG_LEVEL cannot
// hide a failed migration.
const logger = createLogger({
  service: 'migrate',
  level: 'info',
  rawErrorMessages: config.isLocal,
});
exitOnFatalError(logger);
const real = config.migrateDatabase ?? config.database;
await runMigrations(real);

// Then the test world (D73). Without it nobody can test, and everything else works. So this is no reason to stop a deploy,
// which is what anything but a 0 does (docs/RUNBOOK.md, "Deploy").
const testWorld = config.testWorld?.migrateDatabase;
if (testWorld?.mustBe !== undefined) {
  try {
    await makeDatabase(real, testWorld.mustBe);
    await runMigrations(testWorld);
  } catch (error) {
    logger.error(
      { err: error },
      'The real tables are done. Only the test world is not, so nobody can test at the moment',
    );
  }
}
