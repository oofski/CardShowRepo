/**
 * How much JavaScript a phone loads, packed as it travels. `npm run app:build` comes first.
 *
 * It opens every page of the website and every screen in a browser and counts what is really loaded, so nothing can hide
 * in a file that several screens share. Fails when something is over its budget.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { readdir, readFile, symlink } from 'node:fs/promises';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';

import { chromium } from 'playwright-core';

import { SCREENS } from '../src/screens.ts';

const KB = 1_000;
/**
 * A page of the website, the first page of the app with everything that it needs, each screen on top of that, and what a
 * phone loads without an admin. The last one was 550 until 1.0.32: it loads after the first page, and three pages come with
 * Home, Show and the page of a card for sellers (D77).
 */
const BUDGET = { website: 150 * KB, first: 200 * KB, screen: 40 * KB, all: 600 * KB };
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

const APP = new URL('../app/', import.meta.url);
/** The pages of the website, by the names of their folders. Those in brackets belong to the app. */
const findPages = async () =>
  ['', ...(await readdir(APP))].filter(
    (name) =>
      !/^[[(]/.test(name) && existsSync(new URL(`${name}/page.tsx`.replace(/^\//, ''), APP)),
  );

const servers: ChildProcess[] = [];
/** Its address, once it answers. */
async function startWeb(website: 'coming-soon' | 'open'): Promise<string> {
  const port = await findPort();
  const url = `http://127.0.0.1:${port}`;
  const nobody = 'http://127.0.0.1:9'; // no API: only the files count
  const web = spawn(process.execPath, [new URL('standalone/apps/web/server.js', BUILD).pathname], {
    stdio: ['ignore', 'ignore', 'inherit'],
    env: {
      NODE_ENV: 'production',
      APP_ENV: 'local',
      HOSTNAME: '127.0.0.1',
      PORT: String(port),
      API_URL: nobody,
      WEBSITE: website,
    },
  });
  servers.push(web);
  for (let tries = 0; ; tries += 1) {
    const isUp = await fetch(`${url}/health`).then(
      ({ ok }) => ok,
      () => false,
    );
    if (isUp) return url;
    if (web.exitCode !== null || tries > 300)
      throw new Error('The app did not start. Is it built?');
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

const browser = await chromium.launch();

/** An address of the app that has no screen. It waits for what comes a moment later on every page. */
const FRAME = '/cards/no/such/page';
/** It has one face for whoever buys, and one for whoever has a shop, which comes after its title (D81). */
const HOME = '/home';

/**
 * The files of an address, for a stranger or for somebody who may see all of them. The app does not know the shop of an
 * admin here, because nobody answers it. That of a seller it knows from before.
 */
async function filesOf(
  url: string,
  who: 'stranger' | 'admin' | 'seller' = 'admin',
): Promise<Set<string>> {
  const context = await browser.newContext({ serviceWorkers: 'block' }); // it loads the whole app
  const files = new Set<string>();
  const signIn = () => {
    const far = Number.MAX_SAFE_INTEGER;
    const session = { accessToken: 'a', refreshToken: 'a', userId: 'a', renewAt: far, endsAt: far };
    const sellers = [{ sellerId: 's', role: 'owner', plan: 'free', payoutsEnabled: false }];
    localStorage.setItem('session', JSON.stringify(session));
    localStorage.setItem('u:a:me', JSON.stringify({ id: 'a', isAdmin: true, sellers }));
  };
  const knowShop = (api: string) => {
    const seller = { handle: 'a', displayName: 'A' };
    const shop = { sellerId: 's', role: 'owner', plan: 'free', payoutsEnabled: false, seller };
    const answer = { id: 'a', isAdmin: false, verificationLevel: 1, sellers: [shop] };
    localStorage.setItem('u:a:me', JSON.stringify({ api, answer }));
  };
  if (who !== 'stranger') await context.addInitScript(signIn);
  if (who === 'seller') {
    // Its file is for a browser, so nothing in here can import it.
    const kept = await readFile(new URL('../src/kept.ts', import.meta.url), 'utf8');
    const [, api] = /KEPT_SINCE = '([\d.]+)'/.exec(kept) ?? [];
    if (api === undefined) throw new Error('kept.ts does not say which version it keeps');
    await context.addInitScript(knowShop, api);
  }
  await context.route('**/*', async (route) => {
    const { origin, pathname } = new URL(route.request().url());
    if (origin !== new URL(url).origin) return route.abort();
    if (!pathname.startsWith('/_next/static/')) return route.continue();
    if (pathname.endsWith('.js')) files.add(pathname);
    return route.fulfill({ path: new URL(pathname.replace('/_next/', ''), BUILD).pathname });
  });
  const page = await context.newPage();
  // A few seconds later the app loads all other screens. On a slow computer that would be before we have counted.
  await page.clock.install();
  await page.clock.pauseAt(Date.now() + 1_000);
  await page.goto(url);
  await page.waitForSelector('h1');
  if (url.endsWith(FRAME) || who === 'seller') await page.waitForLoadState('networkidle');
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
  await linkFiles();
  const app = await startWeb('coming-soon');
  const open = await startWeb('open');
  for (const name of await findPages()) {
    // Somebody can only sign up when it is open, and only wait before that.
    const url = `${name === 'sign-up' ? open : app}/${name}`;
    if (!(await fetch(url)).ok) throw new Error(`/${name} does not open`);
    say(`/${name}, website`, await sizeOf(await filesOf(url, 'stranger')), BUDGET.website);
  }
  const frame = await filesOf(app + FRAME);
  const all = new Set(frame);
  say(
    'the first page, /cards',
    await sizeOf(await filesOf(`${app}/cards`, 'stranger')),
    BUDGET.first,
  );
  for (const { path, who } of SCREENS) {
    const files = await filesOf(app + path.replace('{id}', 'an-id'));
    if (who !== 'admin') for (const file of files) all.add(file);
    say(path, await sizeOf(files.difference(frame)), BUDGET.screen);
  }
  const ofSeller = await filesOf(app + HOME, 'seller');
  for (const file of ofSeller) all.add(file);
  say(`${HOME}, with a shop`, await sizeOf(ofSeller.difference(frame)), BUDGET.screen);
  say('all screens but those for admins', await sizeOf(all), BUDGET.all);
} finally {
  await browser.close();
  for (const web of servers) web.kill();
}
if (problems.length > 0) {
  process.stderr.write(`Too large: ${problems.join(', ')}\n`);
  process.exitCode = 1;
}
