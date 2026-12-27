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

/** Never DATABASE_URL, so that no test can touch a database that someone works with. */
export function findTestServer(): string {
  // Only the port. Loading the whole file would bring DATABASE_URL into the tests.
  const file = existsSync('.env') ? parseEnv(readFileSync('.env', 'utf8')) : {};
  const port = process.env['POSTGRES_PORT'] || file['POSTGRES_PORT'] || '54329';
  return (
    process.env['TEST_DATABASE_URL'] ?? `postgres://postgres:postgres@127.0.0.1:${port}/postgres`
  );
}

/** Without a server the whole run fails: a skipped test would look like a passing one. */
export default async function setup(project: TestProject): Promise<void> {
  const url = findTestServer();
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
