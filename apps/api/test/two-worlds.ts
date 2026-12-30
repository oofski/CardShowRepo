import { randomUUID } from 'node:crypto';

import { createDatabase, createPool, testPairs, users } from '@app/db';
import type { TestDatabase } from '@app/db/testing';
import { eq, sql } from 'drizzle-orm';
import { Client, type QueryConfig } from 'pg';
import { vi } from 'vitest';

import { contentsOf } from './permission-table.ts';
import { createAdders, type Person, startTestApi, type TestApi } from './test-api.ts';

export interface TestPerson {
  id: string;
  handle: string;
  displayName: string;
  email: string;
}
export interface Pair {
  buyer: TestPerson;
  seller: TestPerson;
}

export interface TwoWorlds {
  /** The real one. */
  real: TestApi;
  /**
   * The test world, with the same helpers on its own database. call() asks as one of its people: over the door of an
   * admin whose test person they are.
   */
  world: TestApi;
  /** An admin with their second step and a pair of their own, as POST /v1/admin/testing makes it. */
  admin: Person;
  pair: Pair;
  /** What an admin asks as one of their two people. */
  askAs: (
    admin: Parameters<TestApi['call']>[0],
    personId: string,
    ...request: RequestOf
  ) => ReturnType<TestApi['call']>;
  /** Somebody with these two ids, whoever has them in the test world. */
  addPair: (adminId: string, buyerId: string, sellerId?: string) => Promise<void>;
  close: () => Promise<void>;
}
type RequestOf = Parameters<TestApi['call']> extends [unknown, ...infer Rest] ? Rest : never;

/** The address of a route in the test world. */
export const inTestWorld = (personId: string, url: string): string =>
  url.replace(/^\/v1/, `/v1/testing/${personId}`);

export async function startTwoWorlds(
  databaseServerUrl: string,
  options: Parameters<typeof startTestApi>[1] = {},
): Promise<TwoWorlds> {
  const real = await startTestApi(databaseServerUrl, {
    adminsNeedSecondFactor: true,
    withTestWorld: true,
    ...options,
  });
  const { testWorld, app, auth } = real;
  if (testWorld === undefined) throw new Error('There is no test world');
  const { database } = testWorld;
  const open = (config: TestDatabase['config']) =>
    createPool(config, { applicationName: 'test', onConnectionError: () => {} });
  const [pool, ownerPool] = [open(database.config), open(database.owner)];
  const [db, asOwner] = [createDatabase(pool), createDatabase(ownerPool)];

  const askAs: TwoWorlds['askAs'] = (admin, personId, method, url, body) =>
    real.call(admin, method, inTestWorld(personId, url), body);
  const addPair: TwoWorlds['addPair'] = async (adminUserId, buyerId, sellerId = randomUUID()) => {
    await real.db.insert(testPairs).values({ adminUserId, buyerId, sellerId });
  };
  /** By the id of the person whom they have. */
  const doors = new Map<string, Person>();
  async function adminOf(personId: string): Promise<Person> {
    const known = doors.get(personId);
    if (known !== undefined) return known;
    const admin = await real.addPerson({ hasSecondFactor: true }, { isAdmin: true });
    await addPair(admin.id, personId);
    doors.set(personId, admin);
    return admin;
  }

  const world: TestApi = {
    ...real,
    ...createAdders({ app, auth, db, asOwner }),
    db,
    asOwner,
    database,
    photoStorage: testWorld.opened.storage,
    call: async (who, ...request) => {
      if (who === undefined) throw new Error('Nobody is in the test world without a person');
      return askAs(await adminOf(who.id), who.id, ...request);
    },
  };

  const admin = await real.addPerson(
    { hasSecondFactor: true },
    { isAdmin: true, displayName: 'Pat Realname', termsAgreed: '2026-12-01' },
  );
  const made = await real.call(admin, 'POST', '/v1/admin/testing');
  if (made.statusCode !== 200) throw new Error(`No test shop: ${made.body}`);
  await testWorld.opened.filler.isDone(); // or it would still write while a test looks
  if (testWorld.problems.length > 0) throw testWorld.problems[0];
  const pair = made.json<Pair>();
  for (const { id } of [pair.buyer, pair.seller]) doors.set(id, admin);
  return {
    real,
    world,
    admin,
    pair,
    askAs,
    addPair,
    close: async () => {
      await pool.end();
      await ownerPool.end();
      await real.close();
    },
  };
}

const nameOf = ({ config }: TestDatabase) => new URL(config.url).pathname.slice(1);

/**
 * What belongs to no request: whoever has sent a job reads the list of queues again each minute, and a new connection gets
 * its settings.
 */
const BY_ITSELF = /^\s*select\s+(?:q\.name,\s*q\.policy|set_config\()/i;

export interface Recorder {
  /** The texts that this process has sent to a database since the last start(), whoever has the connection. */
  sentTo: (database: TestDatabase) => string[];
  /** To whatever database, and also those that belong to no request. */
  all: () => string[];
  start: () => void;
  stop: () => void;
}
/** Writes down every query of this process, also those of pg-boss, and to which database it goes. */
export function recordQueries(): Recorder {
  const query = vi.spyOn(Client.prototype, 'query');
  const all = () =>
    query.mock.calls.map(([asked]) =>
      typeof asked === 'string' ? asked : (asked as unknown as QueryConfig).text,
    );
  return {
    all,
    sentTo: (database) =>
      all().filter((text, index) => {
        const client = query.mock.contexts[index] as Client;
        return client.database === nameOf(database) && !BY_ITSELF.test(text);
      }),
    start: () => query.mockClear(),
    stop: () => query.mockRestore(),
  };
}

/** What the door has to know: the account of the admin, and whom they have. */
const FOR_THE_DOOR = new Set([
  'app.users',
  'app.seller_accounts',
  'app.seller_members',
  'app.test_pairs',
]);
/** Of the queries to the real world those that do more than the door has to: read these tables. */
export const beyondTheDoor = (texts: readonly string[]): string[] =>
  texts.filter((text) => {
    const tables = Array.from(
      text.matchAll(/\b(app|pgboss|drizzle|auth)"?\."?(\w+)/g),
      ([, schema, table]) => `${schema}.${table}`,
    );
    const isReading =
      /^\s*select\b/i.test(text) && !/\bfor (?:no key )?(?:update|share)\b/i.test(text);
    return !isReading || tables.length === 0 || tables.some((table) => !FOR_THE_DOOR.has(table));
  });

/** A sum over all rows of a world, and over its jobs. */
export async function everythingIn(api: TestApi): Promise<unknown> {
  const [jobs] = await api.database.query('select count(*)::int as jobs from pgboss.job');
  return { tables: await contentsOf(api), jobs };
}

/** Every id, handle, name, email and phone number of the people and things of a world. */
export async function namesIn(api: TestApi): Promise<string[]> {
  const tables = await api.db.execute<{ name: string }>(sql`
    select table_name as name from information_schema.columns
    join information_schema.tables using (table_schema, table_name)
    where table_schema = 'app' and table_type = 'BASE TABLE' and column_name = 'id'`);
  const ids = await api.db.execute<{ id: string }>(
    sql.raw(tables.rows.map(({ name }) => `select id::text from app.${name}`).join(' union all ')),
  );
  const people = await api.db.select().from(users);
  return [
    ...ids.rows.map(({ id }) => id),
    ...people.flatMap(({ handle, displayName, email, phone }) => [
      handle,
      displayName,
      ...(email === null ? [] : [email]),
      ...(phone === null ? [] : [phone]),
    ]),
  ];
}

/** So that nobody of the real world has a name that somebody of the test world has too. */
export async function giveRealNames({ db }: TestApi, ...people: { id: string }[]): Promise<void> {
  for (const { id } of people) {
    await db.update(users).set({ displayName: 'Somebody Real' }).where(eq(users.id, id));
  }
}
