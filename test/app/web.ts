import { type ChildProcess, spawn } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { readdir, stat, symlink } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';

/** Where to find what host.ts has started. */
export interface Site {
  appUrl: string;
  apiUrl: string;
  authUrl: string;
  storageUrl: string;
  /** Takes orders for the stand-in of Stripe. */
  controlUrl: string;
  /** With the owner of the tables. */
  databaseUrl: string;
  /** The same for the test world of our team (D73). Missing where TESTING_DATABASE is empty. */
  testDatabaseUrl?: string;
}
/** By whether payments are on there. */
export type Sites = Record<'off' | 'on', Site>;

const ROOT = join(import.meta.dirname, '../..');
const BUILD = join(ROOT, 'apps/web/.next');
/** The files that the image has, in the same places. */
export const BUILT_APP = join(BUILD, 'standalone/apps/web');

/** What `next build` reads. */
const SOURCES = [
  'apps/web/app',
  'apps/web/legal',
  'apps/web/src',
  'apps/web/instrumentation.ts',
  'apps/web/next.config.ts',
  'apps/web/proxy.ts',
  'packages/domain/src',
  'packages/slab/src',
];

/** Next leaves two folders out of what a host gets. The Dockerfile copies them, and a link is enough here. */
export async function checkBuild(): Promise<void> {
  const id = join(BUILD, 'BUILD_ID');
  if (!existsSync(id)) throw new Error('The app is not built. Run: npm run app:build');
  const { mtimeMs: builtAt } = await stat(id);
  for (const source of SOURCES) {
    const path = join(ROOT, source);
    const inside = path.endsWith('.ts') ? [] : await readdir(path, { recursive: true });
    for (const file of [path, ...inside.map((name) => join(path, name))]) {
      if ((await stat(file)).mtimeMs > builtAt) {
        throw new Error(`${file} is newer than the built app. Run: npm run app:build`);
      }
    }
  }
  for (const [name, target] of [
    ['.next/static', join(BUILD, 'static')],
    ['public', join(ROOT, 'apps/web/public')],
  ] as const) {
    await symlink(target, join(BUILT_APP, name)).catch((error: unknown) => {
      if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
    });
  }
}

/** Below the numbers that a computer gives to its own connections. One of those once took the port of a server. */
export async function findPort(): Promise<number> {
  for (;;) {
    const port = randomInt(20_000, 32_000);
    const server = createServer().listen(port, '127.0.0.1');
    const isFree = await once(server, 'listening').then(
      () => true,
      () => false,
    );
    if (!isFree) continue;
    server.close();
    await once(server, 'close');
    return port;
  }
}

export interface Web {
  url: string;
  stop: () => Promise<void>;
}

/** Runs in the web server. Its input ends with the process that has started it, also when somebody kills that one. */
const END_WITH_US = 'data:text/javascript,process.stdin.on("end",()=>process.exit()).resume()';

/** The web server as the image starts it. */
export async function startWeb(
  port: number,
  settings: Record<string, string>,
  folder = BUILT_APP,
): Promise<Web> {
  const child: ChildProcess = spawn(
    process.execPath,
    ['--import', END_WITH_US, join(folder, 'server.js')],
    {
      stdio: ['pipe', 'ignore', 'inherit'],
      env: {
        NODE_ENV: 'production',
        PATH: process.env['PATH'],
        NEXT_TELEMETRY_DISABLED: '1',
        HOSTNAME: '127.0.0.1',
        PORT: String(port),
        APP_ENV: 'local',
        ...settings,
      },
    },
  );
  const url = `http://127.0.0.1:${port}`;
  const isOver = () => child.exitCode !== null || child.signalCode !== null;
  const stop = async () => {
    if (isOver()) return;
    const ended = once(child, 'exit');
    child.kill();
    await ended;
  };
  const isUp = () =>
    fetch(`${url}/health`).then(
      (answer) => answer.ok,
      () => false,
    );
  for (let tries = 0; !(await isUp()); tries += 1) {
    if (isOver() || tries > 300) {
      await stop();
      throw new Error('The web server did not start');
    }
    await setTimeout(100);
  }
  return { url, stop };
}
