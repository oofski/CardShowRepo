// For check-image.ts and check-restore.ts. They try our images as they run for real: with the servers of compose.yaml
// next to them, a read-only disk, no rights, and a database user that cannot change tables.
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';
import { promisify } from 'node:util';

import { loadConfig } from '@app/config';

import { photograph, psaLabel, slab, toJpeg } from '../apps/worker/test/slab/draw.ts';

const APP_IMAGE = process.env['APP_IMAGE'] ?? 'card-show';
/** Begins the names of all containers, so that nothing else is ever touched. */
export const PREFIX = process.env['CHECK_NAME'] ?? 'card-show-check';

/** The first of the ports that a check takes. Linux gives the ones below 61000 to connections that go out. */
export const FIRST_PORT = 61_300;

export const say = (text: string) => process.stdout.write(`${text}\n`);

/** Runs a command to its end. Throws with what it wrote when it fails. */
export async function run(
  command: string,
  args: readonly string[],
  env: Record<string, string> = {},
): Promise<string> {
  const options = { env: { ...process.env, ...env }, maxBuffer: 2 ** 26 };
  const { stdout, stderr } = await promisify(execFile)(command, args, options);
  return stdout + stderr;
}

export async function waitFor(what: string, isTrue: () => Promise<boolean>, seconds = 30) {
  const end = Date.now() + seconds * 1_000;
  while (!(await isTrue().catch(() => false))) {
    if (Date.now() > end) throw new Error(`After ${seconds} seconds still not: ${what}`);
    await setTimeout(250);
  }
}

export type Settings = Record<string, string>;
export const asOptions = (settings: Settings) =>
  Object.entries(settings).map(([name, value]) => `--env=${name}=${value}`);

/** A database, a sign-in server and a photo storage of their own, all of them empty. */
export async function startServers(name: string, offset: number) {
  const port = FIRST_PORT + offset;
  const project = `${PREFIX}-${name}`;
  const ports = {
    POSTGRES_PORT: port,
    AUTH_PORT: port + 1,
    MAIL_PORT: port + 2,
    STORAGE_PORT: port + 3,
  };
  const env = Object.fromEntries(Object.entries(ports).map(([key, value]) => [key, `${value}`]));
  const compose = (...args: string[]) => run('docker', ['compose', '-p', project, ...args], env);
  await compose('down', '--volumes'); // of a run that was stopped
  await compose('up', '--detach', '--wait', '--quiet-pull');
  const owner = `postgres://postgres:postgres@127.0.0.1:${port}/app`;
  /** Runs a command next to the database. */
  const exec = (...args: string[]) => compose('exec', '-T', '--user=postgres', 'postgres', ...args);
  return {
    owner,
    exec,
    settings: {
      APP_ENV: 'local',
      DATABASE_URL: `postgres://app_service:app_service@127.0.0.1:${port}/app`,
      AUTH_URL: `http://127.0.0.1:${port + 1}`,
      STORAGE_URL: `http://127.0.0.1:${port + 3}`,
    },
    /** As the owner. The columns come with | between them. */
    query: async (sql: string) =>
      (await exec('psql', '-U', 'postgres', '-d', 'app', '-Atc', sql)).trim(),
    stop: () => compose('down', '--volumes'),
  };
}
export type Servers = Awaited<ReturnType<typeof startServers>>;

/** As a host runs an image of ours. */
export const LOCKED_DOWN = [
  '--network=host',
  '--read-only',
  '--cap-drop=ALL',
  '--security-opt=no-new-privileges',
];

/** Runs our image to its end: a migration, or a service that refuses to start. */
export const runOnce = (settings: Settings, ...command: string[]) =>
  run('docker', ['run', '--rm', ...LOCKED_DOWN, ...asOptions(settings), APP_IMAGE, ...command]);

export const migrate = ({ owner, settings }: Servers) =>
  runOnce({ ...settings, MIGRATE_DATABASE_URL: owner }, 'node', 'packages/db/scripts/migrate.ts');

const services = [`${PREFIX}-api`, `${PREFIX}-worker`];
/** Also what a run that was stopped has left. */
export const removeServices = () => run('docker', ['rm', '--force', '--volumes', ...services]);
/** For when a check fails: they are gone soon. */
export async function showLogs(): Promise<void> {
  for (const name of services) {
    const logs = await run('docker', ['logs', '--tail=30', name]).catch(() => 'not running\n');
    say(`${name}\n${logs}`);
  }
}

/** Starts a service from our image. */
export async function startService(
  app: 'api' | 'worker',
  settings: Settings,
  options: readonly string[] = [],
) {
  const name = `${PREFIX}-${app}`;
  await run('docker', ['rm', '--force', '--volumes', name]);
  const command = ['node', `apps/${app}/src/main.ts`];
  await run('docker', [
    'run',
    '--detach',
    `--name=${name}`,
    ...LOCKED_DOWN,
    ...options,
    ...asOptions(settings),
    APP_IMAGE,
    ...command,
  ]);
  const logs = () => run('docker', ['logs', name]);
  await waitFor(`the ${app} is ready`, async () => (await logs()).includes(`"${app} ready"`));
  return {
    name,
    logs,
    /** As a host does it. Gives the exit code, and how long it took. */
    stop: async () => {
      const start = Date.now();
      await run('docker', ['stop', '--timeout=10', name]);
      const code = await run('docker', ['inspect', '--format={{.State.ExitCode}}', name]);
      const seconds = (Date.now() - start) / 1_000;
      await run('docker', ['rm', '--volumes', name]);
      return { exitCode: Number(code), seconds };
    },
  };
}

/** Talks to the API as somebody with an account. */
export async function signIn(
  { settings }: Servers,
  api: string,
  { email, password }: { email: string; password: string },
) {
  const response = await fetch(`${settings.AUTH_URL}/token?grant_type=password`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  if (!response.ok) throw new Error(`Sign-in: ${response.status} ${await response.text()}`);
  const { access_token: token } = (await response.json()) as { access_token: string };
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  return {
    headers,
    ask: async <T>(method: string, path: string, body?: object): Promise<T> => {
      const answer = await fetch(`${api}/v1${path}`, {
        method,
        headers: body === undefined ? { authorization: headers.authorization } : headers,
        ...(body !== undefined && { body: JSON.stringify(body) }),
      });
      const text = await answer.text();
      if (!answer.ok) throw new Error(`${method} ${path}: ${answer.status} ${text}`);
      return (text === '' ? undefined : JSON.parse(text)) as T;
    },
  };
}
export type Session = Awaited<ReturnType<typeof signIn>>;

/** Signs somebody up, with an account and a seller account. */
export async function addSeller(servers: Servers, api: string, handle: string) {
  const { secretKey } = loadConfig(servers.settings).storage;
  const login = { email: `${handle}@example.com`, password: randomUUID() };
  const response = await fetch(`${servers.settings.AUTH_URL}/admin/users`, {
    method: 'POST',
    headers: { authorization: `Bearer ${secretKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      ...login,
      phone: `1202555${`${Date.now()}`.slice(-4)}`,
      email_confirm: true,
      phone_confirm: true,
    }),
  });
  if (!response.ok) throw new Error(`Sign-up: ${response.status} ${await response.text()}`);
  const session = await signIn(servers, api, login);
  await session.ask('POST', '/me', { handle, displayName: 'Somebody', confirmedAge: 18 });
  await session.ask('POST', '/seller');
  return { login, ...session };
}

export interface Photo {
  id: string;
  status: string;
  problem: string | null;
  links: { large: string; thumbnail: string; original: string | null } | null;
}

/** The photo of a slab, up to where the worker has to make its pictures. */
export async function addSlab({ ask }: Session) {
  const file = await toJpeg(await photograph(slab(345, 330, psaLabel('84512277'))));
  const card = {
    sport: 'golf',
    brand: 'Upper Deck',
    year: '2001',
    setName: 'Golf',
    cardNumber: '1',
    player: 'Tiger Woods',
  };
  const { id: itemId } = await ask<{ id: string }>('POST', '/items', {
    card,
    slab: { grader: 'PSA', grade: '9', certNumber: '84512277' },
  });
  const { photo, upload } = await ask<{ photo: Photo; upload: { url: string; headers: Settings } }>(
    'POST',
    `/items/${itemId}/photos`,
    { kind: 'front', contentType: 'image/jpeg', bytes: file.length },
  );
  const sent = await fetch(upload.url, {
    method: 'PUT',
    headers: upload.headers,
    body: new Uint8Array(file),
  });
  if (!sent.ok) throw new Error(`Upload: ${sent.status}`);
  await ask('POST', `/items/${itemId}/photos/${photo.id}/uploaded`, {});
  return { itemId, photoId: photo.id };
}

/** The photo of an item, once it has this status. */
export async function waitForPhoto(
  { ask }: Session,
  itemId: string,
  status: string,
): Promise<Photo> {
  let photo: Photo | undefined;
  await waitFor(`the photo is ${status}`, async () => {
    [photo] = (await ask<{ photos: Photo[] }>('GET', `/items/${itemId}`)).photos;
    return photo?.status === status;
  });
  if (photo === undefined) throw new Error('There is no photo');
  return photo;
}

/** What people see of an item once the worker has made it: the bytes of each picture. */
export async function openPhoto(session: Session, itemId: string): Promise<Buffer[]> {
  const { large, thumbnail, original } = (await waitForPhoto(session, itemId, 'ready')).links ?? {};
  return Promise.all(
    [large, thumbnail, original].map(async (link) => {
      const response = await fetch(link ?? '');
      if (!response.ok) throw new Error(`A picture: ${response.status}`);
      return Buffer.from(await response.arrayBuffer());
    }),
  );
}
