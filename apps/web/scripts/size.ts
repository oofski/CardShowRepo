/**
 * How much JavaScript a phone loads, packed as it travels. `npm run app:build` comes first.
 *
 * It opens every screen in a browser and counts what is really loaded, so nothing can hide in a file that several
 * screens share. Fails when something is over its budget.
 */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile, symlink } from 'node:fs/promises';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';

import { chromium } from 'playwright-core';

import { SCREENS } from '../src/screens.ts';

const KB = 1_000;
/** The first page with everything that it needs, each screen on top of that, and what a phone loads without an admin. */
const BUDGET = { first: 200 * KB, screen: 40 * KB, all: 550 * KB };
const BUILD = new URL('../.next/', import.meta.url);

async function findPort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo; // an address with a port, because it does not listen on a file
  server.close();
  await once(server, 'close');
  return port;
}

/** Next leaves its files out of what a host gets, and the server looks for them. The image has them there too. */
async function linkFiles(): Promise<void> {
  const place = new URL('standalone/apps/web/.next/static', BUILD);
  await symlink(new URL('static', BUILD), place).catch((error: unknown) => {
    if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
  });
}

await linkFiles();
const port = await findPort();
const app = `http://127.0.0.1:${port}`;
const nobody = 'http://127.0.0.1:9'; // no API: only the files count
const web = spawn(process.execPath, [new URL('standalone/apps/web/server.js', BUILD).pathname], {
  stdio: ['ignore', 'ignore', 'inherit'],
  env: {
    NODE_ENV: 'production',
    APP_ENV: 'local',
    HOSTNAME: '127.0.0.1',
    PORT: String(port),
    API_URL: nobody,
  },
});
const browser = await chromium.launch();

/** The files of an address, for somebody who may see all of them. */
async function filesOf(address: string): Promise<Set<string>> {
  const context = await browser.newContext();
  const files = new Set<string>();
  await context.addInitScript(() => {
    const far = Number.MAX_SAFE_INTEGER;
    const session = { accessToken: 'a', refreshToken: 'a', userId: 'a', renewAt: far, endsAt: far };
    const sellers = [{ sellerId: 's', role: 'owner', plan: 'free', payoutsEnabled: false }];
    localStorage.setItem('session', JSON.stringify(session));
    localStorage.setItem('u:a:me', JSON.stringify({ id: 'a', isAdmin: true, sellers }));
  });
  await context.route('**/*', async (route) => {
    const { origin, pathname } = new URL(route.request().url());
    if (origin !== app) return route.abort();
    if (!pathname.startsWith('/_next/static/')) return route.continue();
    if (pathname.endsWith('.js')) files.add(pathname);
    return route.fulfill({ path: new URL(pathname.replace('/_next/', ''), BUILD).pathname });
  });
  const page = await context.newPage();
  // A few seconds later the app loads all other screens. On a slow computer that would be before we have counted.
  await page.clock.install();
  await page.clock.pauseAt(Date.now() + 1_000);
  await page.goto(app + address);
  await page.waitForSelector('h1');
  const found = new Set(files);
  await context.close();
  return found;
}

const sizes = new Map<string, number>();
async function sizeOf(files: Iterable<string>): Promise<number> {
  let sum = 0;
  for (const file of files) {
    const path = new URL(file.replace('/_next/', ''), BUILD);
    const size = sizes.get(file) ?? gzipSync(await readFile(path)).length;
    sizes.set(file, size);
    sum += size;
  }
  return sum;
}

const problems: string[] = [];
function say(name: string, size: number, budget: number): void {
  const isOver = size > budget;
  if (isOver) problems.push(name);
  const kilobytes = (size / KB).toFixed(1).padStart(6);
  process.stdout.write(
    `${kilobytes} kB of ${budget / KB}  ${name}${isOver ? '  TOO LARGE' : ''}\n`,
  );
}

try {
  for (let tries = 0; ; tries += 1) {
    const isUp = await fetch(`${app}/health`).then(
      ({ ok }) => ok,
      () => false,
    );
    if (isUp) break;
    if (web.exitCode !== null || tries > 300)
      throw new Error('The app did not start. Is it built?');
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const frame = await filesOf('/cards/no/such/page'); // of the app, and without a screen
  const all = new Set(frame);
  say('the first page, /cards', await sizeOf(await filesOf('/cards')), BUDGET.first);
  for (const { path, who } of SCREENS) {
    const files = await filesOf(path.replace('{id}', 'an-id'));
    if (who !== 'admin') for (const file of files) all.add(file);
    say(path, await sizeOf(files.difference(frame)), BUDGET.screen);
  }
  say('all screens but those for admins', await sizeOf(all), BUDGET.all);
} finally {
  await browser.close();
  web.kill();
}
if (problems.length > 0) {
  process.stderr.write(`Too large: ${problems.join(', ')}\n`);
  process.exitCode = 1;
}
