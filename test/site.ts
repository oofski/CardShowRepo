import { type ChildProcess, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { Agent, createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';

import { createEmptyTestDatabase, type TestDatabase } from '@app/db/testing';
import {
  type FakeAuth,
  type FakeAuthUser,
  type FakeStorage,
  startFakeAuth,
  startFakeStorage,
} from '@app/providers/testing';

import { waitUntil } from './load/database.ts';
import { findPort } from './load/services.ts';

// The whole app as docs/RUNBOOK.md starts it, for milestone-7.test.ts: the real scripts in processes of their own, with
// the settings of production, on an empty database. Only Supabase and Sentry are stand-ins.

/** Production only takes https addresses, so each process is told where these two lead to. */
const AUTH_URL = 'https://site.supabase.example/auth/v1';
const STORAGE_URL = 'https://site.supabase.example/storage/v1';
/** Everybody at the show has this address. */
export const HALL = '203.0.113.7';

/** A folder with the files of one version, as in its image. */
export type Version = string;
export const OURS: Version = join(import.meta.dirname, '..');

export interface Report {
  type: string;
  code: string | undefined;
  /** All that has reached Sentry. */
  text: string;
}
export interface Service {
  url: string;
  port: number;
  /** All that it has written. */
  log: () => string;
  /** As a host does it. Gives the exit code. */
  stop: () => Promise<number | null>;
  /** As when the machine is gone. */
  kill: () => Promise<void>;
}
export interface Site {
  auth: FakeAuth;
  storage: FakeStorage;
  database: TestDatabase;
  /** What the API and the worker sign in with. */
  login: string;
  reports: Report[];
  /** What nobody may ever read in a log or a report. */
  secrets: string[];
  /** Where a link of the storage really leads to. */
  open: (link: string) => string;
  /** Runs a script of ours to its end. */
  run: (script: string, version?: Version) => Promise<{ code: number | null; output: string }>;
  start: (role: 'api' | 'worker', version?: Version) => Promise<Service>;
  /** Ends everything that still runs. */
  close: () => Promise<void>;
}

const portOf = (server: Server) => (server.address() as AddressInfo).port;
async function listen(server: Server): Promise<Server> {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server;
}

/** Takes the error reports, as Sentry would. */
function createSentry(reports: Report[]): Server {
  return createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on('data', (part: Buffer) => parts.push(part));
    req.on('end', () => {
      const body = Buffer.concat(parts);
      const isPacked = req.headers['content-encoding'] === 'gzip';
      const text = (isPacked ? gunzipSync(body) : body).toString();
      const facts = /"error_facts":\{"chain":\[(\{[^}]*\})/.exec(text)?.[1];
      if (facts !== undefined) {
        const { type, code } = JSON.parse(facts) as { type: string; code?: string };
        reports.push({ type, code, text });
      }
      res.end('{}');
    });
  });
}

/** An empty site. The first step is always run('packages/db/scripts/migrate.ts'). */
export async function startSite(databaseServerUrl: string): Promise<Site> {
  const children = new Set<ChildProcess>();
  const reports: Report[] = [];
  const database = await createEmptyTestDatabase(databaseServerUrl);
  const [auth, storage] = [await startFakeAuth(), await startFakeStorage()];
  const sentry = await listen(createSentry(reports));
  // In production app_service itself has a password. Here it belongs to all tests on this server.
  const login = { name: `site_${randomUUID().slice(0, 8)}`, password: randomUUID() };
  await database.query(`create role ${login.name} login password '${login.password}'
    in role app_service; alter role ${login.name} set role = app_service`);
  const address = new URL(database.owner.url);
  address.username = login.name;
  address.password = login.password;
  const redirect = `const { fetch } = globalThis;
    globalThis.fetch = (url, init) => fetch(String(url).replace('${AUTH_URL}', '${auth.url}')
      .replace('${STORAGE_URL}', '${storage.url}'), init);`;
  const settings = {
    PATH: process.env['PATH'] ?? '',
    NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(redirect)}`,
    APP_ENV: 'production',
    PAYMENTS: 'off',
    DATABASE_URL: address.href,
    SENTRY_DSN: `http://key@127.0.0.1:${portOf(sentry)}/1`,
    AUTH_URL,
    AUTH_PUBLISHABLE_KEY: 'sb_publishable_test',
    STORAGE_URL,
    SUPABASE_SECRET_KEY: 'sb_secret_test',
    CLIENT_ADDRESS: 'forwarded:loopback',
    APP_URL: 'https://app.example.com',
  };

  function spawnScript(script: string, version: Version, more: Record<string, string>) {
    const child = spawn(process.execPath, [join(version, script)], {
      env: { ...settings, ...more },
    });
    children.add(child);
    const ended = once(child, 'close'); // after its last word
    child.once('exit', () => children.delete(child));
    let output = '';
    for (const stream of [child.stdout, child.stderr]) {
      stream.on('data', (part: Buffer) => (output += part.toString()));
    }
    const end = async (signal?: NodeJS.Signals) => {
      if (signal !== undefined) child.kill(signal);
      await ended;
      return child.exitCode;
    };
    return { child, end, log: () => output };
  }

  return {
    auth,
    storage,
    database,
    login: address.href,
    reports,
    secrets: [login.password, settings.SUPABASE_SECRET_KEY, HALL],
    open: (link) => link.replace(STORAGE_URL, storage.url),
    run: async (script, version = OURS) => {
      // Only the migration gets the owner of the tables.
      const { end, log } = spawnScript(script, version, {
        ...(script.endsWith('/migrate.ts') && { MIGRATE_DATABASE_URL: database.owner.url }),
      });
      return { code: await end(), output: log() };
    },
    start: async (role, version = OURS) => {
      const port = await findPort();
      const main = `apps/${role}/src/main.ts`;
      const { child, end, log } = spawnScript(main, version, { API_PORT: String(port) });
      const isReady = async () => log().includes(`"${role} ready"`) || child.exitCode !== null;
      await waitUntil(`the ${role} is ready`, isReady, 60);
      if (child.exitCode !== null) {
        await end();
        throw new Error(`The ${role} did not start: ${log()}`);
      }
      return {
        url: `http://127.0.0.1:${port}`,
        port,
        log,
        stop: () => end('SIGTERM'),
        kill: async () => {
          await end('SIGKILL');
        },
      };
    },
    close: async () => {
      for (const child of children) child.kill('SIGKILL');
      await Promise.all([auth.close(), storage.close()]);
      sentry.closeAllConnections();
      sentry.close();
      await database.query(`drop role ${login.name}`);
      await database.drop();
    },
  };
}

export interface Answer<T = unknown> {
  status: number;
  /** Of a refusal. */
  code: string | undefined;
  retryAfter: number;
  body: T;
}
type Method = 'GET' | 'POST' | 'PATCH';
type Who = (FakeAuthUser & { token?: string }) | undefined;
export type Ask = <T = unknown>(
  who: Who,
  method: Method,
  path: string,
  /** A text is sent as a list. */
  body?: object | string,
  from?: string,
) => Promise<Answer<T>>;
/** For a step that has to work at the first try. */
export type Must = <T = unknown>(...asked: Parameters<Ask>) => Promise<T>;

export interface Phones {
  ask: Ask;
  must: Must;
}

/** What phones send to an API. It throws when there is no answer. */
export function phonesAt({ auth }: Site, { url }: Pick<Service, 'url'>): Phones {
  const ask: Ask = async <T>(...[who, method, path, body, from = HALL]: Parameters<Ask>) => {
    const token = who && (who.token ?? (await tokenFor(auth, who)));
    const response = await fetch(`${url}/v1${path}`, {
      method,
      headers: {
        'x-forwarded-for': from,
        ...(token !== undefined && { authorization: `Bearer ${token}` }),
        ...(body !== undefined && {
          'content-type': typeof body === 'string' ? 'text/csv' : 'application/json',
        }),
      },
      body: typeof body === 'object' ? JSON.stringify(body) : (body ?? null),
    });
    const text = await response.text();
    const parsed = (text === '' ? {} : JSON.parse(text)) as T & { error?: { code: string } };
    return {
      status: response.status,
      code: parsed.error?.code,
      retryAfter: Number(response.headers.get('retry-after') ?? 0),
      body: parsed,
    };
  };
  return {
    ask,
    must: async <T>(...asked: Parameters<Ask>) => {
      const { status, code, body } = await ask<T>(...asked);
      if (status >= 300) throw new Error(`${asked[1]} ${asked[2]}: ${status} ${code}`);
      return body;
    },
  };
}

/** A token of now, or one whose second factor was typed so many hours ago. */
export const tokenFor = (auth: FakeAuth, who: FakeAuthUser, codeHoursAgo = 0): Promise<string> => {
  const claims = auth.claimsFor(who);
  const amr = (claims['amr'] as { method: string; timestamp: number }[]).map((entry) => ({
    ...entry,
    timestamp: entry.timestamp - Math.round(codeHoursAgo * 3_600),
  }));
  return auth.sign({ ...claims, amr, iss: AUTH_URL });
};

export interface Person extends FakeAuthUser {
  handle: string;
  token?: string;
}
export interface Shop {
  owner: Person;
  itemIds: string[];
}

/** The first steps of everybody, through the routes. */
export function newcomers({ auth, database, secrets }: Site, { must }: { must: Must }) {
  const signUp = async (handle: string): Promise<Person> => {
    const person = Object.assign(auth.addUser(), { handle });
    secrets.push(person.id, person.email ?? '', person.phone?.slice(1) ?? '');
    await must(person, 'POST', '/me', { handle, displayName: `Name ${handle}`, confirmedAge: 18 });
    return person;
  };
  return {
    signUp,
    /** Only a person at the database can make one. */
    addAdmin: async (handle: string) => {
      const admin = await signUp(handle);
      await database.query('update app.users set is_admin = true where id = $1', [admin.id]);
      admin.hasSecondFactor = true;
      return admin;
    },
    /** A show that began yesterday and ends tomorrow. */
    openShow: async (admin: Person) => {
      const timeZone = 'America/Chicago';
      const today = Temporal.Now.plainDateISO(timeZone);
      const dates = [-1, 0, 1].map((days) => today.add({ days }).toString());
      const { id } = await must<{ id: string }>(admin, 'POST', '/shows', {
        name: 'The Card Show',
        venue: 'City Hall',
        city: 'Dallas',
        region: 'TX',
        timeZone,
        days: dates.map((date) => ({ date, opens: '00:00', closes: '23:59' })),
      });
      return { id, dates };
    },
    /** A seller with a table and a list of cards that everybody can see there. */
    openShop: async (
      handle: string,
      show: { id: string; dates: string[] },
      { cards, costCents = 1_000 }: { cards: number; costCents?: number },
    ): Promise<Shop> => {
      const owner = await signUp(handle);
      await must(owner, 'POST', '/seller');
      const table = { dates: show.dates, tableNumber: handle.slice(0, 10) };
      await must(owner, 'POST', `/shows/${show.id}/booths`, table);
      const rows = Array.from(
        { length: cards },
        (_, n) => `Baseball,Topps,1987,Set of ${handle},${n},Player ${n},50,${costCents / 100}`,
      );
      const list = ['Sport,Brand,Year,Set,Card #,Player,Price,Cost', ...rows].join('\n');
      await must(owner, 'POST', '/items/import', list);
      const { items } = await must<{ items: { id: string }[] }>(owner, 'GET', '/items?limit=100');
      const itemIds = items.map(({ id }) => id);
      const change = { itemIds, visibility: 'live' };
      const { refused } = await must<{ refused: unknown[] }>(owner, 'POST', '/items/bulk', change);
      if (itemIds.length !== cards || refused.length > 0) throw new Error('Not all are published');
      return { owner, itemIds };
    },
  };
}

/** The proxy of the host, which people know the address of. It sends everybody to one API. */
export async function startProxy(first: Service) {
  let target = first;
  /** So many requests are at each API. */
  const underWay = new Map<Service, number>();
  const change = (api: Service, by: number) => underWay.set(api, (underWay.get(api) ?? 0) + by);
  const agent = new Agent({ keepAlive: false });
  const server = await listen(
    createServer((req, res) => {
      const api = target;
      change(api, 1);
      res.on('close', () => change(api, -1));
      const { method, url, headers } = req;
      const options = { agent, host: '127.0.0.1', port: api.port, method, path: url, headers };
      const outgoing = request(options, (incoming) => {
        res.writeHead(incoming.statusCode ?? 502, incoming.headers);
        incoming.on('error', () => res.destroy());
        incoming.pipe(res);
      });
      outgoing.on('error', () => res.destroy()); // so nobody gets an answer
      req.pipe(outgoing);
    }),
  );
  return {
    url: `http://127.0.0.1:${portOf(server)}`,
    /** How many wait for an answer now. */
    waiting: () => underWay.get(target) ?? 0,
    /** From now on everybody gets there. It waits for what is still at the one before. */
    sendTo: async (api: Service) => {
      const before = target;
      target = api;
      await waitUntil('the API before has answered all', async () => !underWay.get(before));
    },
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

/**
 * The version after ours: the files that .dockerignore lets into the image, and one more migration. As the rules
 * want it, that only adds something (D39).
 */
export async function makeNextVersion(migration: string) {
  const folder: Version = await mkdtemp(join(tmpdir(), 'next-version-'));
  for (const part of ['package.json', 'apps', 'packages']) {
    const isInImage = (path: string) => !/\/(?:test|testing|testing\.ts|node_modules)$/.test(path);
    await cp(join(OURS, part), join(folder, part), { recursive: true, filter: isInImage });
  }
  // The packages of others are the same ones, and @app leads to the copies.
  const modules = join(folder, 'node_modules');
  await mkdir(join(modules, '@app'), { recursive: true });
  for (const name of await readdir(join(OURS, 'node_modules'))) {
    if (name !== '@app') await symlink(join(OURS, 'node_modules', name), join(modules, name));
  }
  for (const name of await readdir(join(folder, 'packages'))) {
    await symlink(join(folder, 'packages', name), join(modules, '@app', name));
  }
  const migrations = join(folder, 'packages/db/migrations');
  const journal = join(migrations, 'meta/_journal.json');
  const list = JSON.parse(await readFile(journal, 'utf8')) as {
    entries: { idx: number; version: string; when: number; tag: string; breakpoints: boolean }[];
  };
  const last = list.entries.at(-1);
  if (last === undefined) throw new Error('There are no migrations');
  const next = { ...last, idx: last.idx + 1, when: last.when + 1, tag: 'next_version' };
  list.entries.push(next);
  await writeFile(journal, JSON.stringify(list));
  await writeFile(join(migrations, `${next.tag}.sql`), migration);
  return { folder, remove: () => rm(folder, { recursive: true }) };
}
