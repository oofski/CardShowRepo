import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

import { checkTestServer } from '@app/db/testing';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    /** A Postgres server on which tests create and drop databases of their own. */
    databaseServerUrl: string;
  }
}

/**
 * Tests never read DATABASE_URL, so they cannot touch a database that someone works with. Without a
 * server the whole run fails: a skipped test would look like a passing one.
 */
export default async function setup(project: TestProject): Promise<void> {
  // Only the port. Loading the whole file would bring DATABASE_URL into the tests.
  const file = existsSync('.env') ? parseEnv(readFileSync('.env', 'utf8')) : {};
  const port = process.env['POSTGRES_PORT'] || file['POSTGRES_PORT'] || '54329';
  const url =
    process.env['TEST_DATABASE_URL'] ?? `postgres://postgres:postgres@127.0.0.1:${port}/postgres`;
  try {
    await checkTestServer(url);
  } catch (cause) {
    throw new Error(
      'The tests need Postgres. Start it with "docker compose up -d --wait", or set TEST_DATABASE_URL.',
      { cause },
    );
  }
  project.provide('databaseServerUrl', url);
}
