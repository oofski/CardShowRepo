import { once } from 'node:events';
import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import type { Page } from '@playwright/test';

import { test as base } from './person.ts';
import { BUILT_APP, findPort, type Sites, startWeb } from './web.ts';

/**
 * One address for the app and the API, as a host has it (docs/RUNBOOK.md): /v1/* goes to the API and everything else to the
 * web server. For tests in which one version of the app takes the place of another, or in which a file is missing.
 */
interface Front {
  url: string;
  /** The web server that answers now. undefined = nobody does. */
  app: string | undefined;
  /** A hall full of people: the phone has a connection, and no answer ever comes. */
  isStuck: boolean;
  /** Gives another web server for this path, or null when the file is missing. */
  detour: (path: string) => string | null | undefined;
  close: () => void;
}

async function startFront(apiUrl: string): Promise<Front> {
  const server = http.createServer((request, response) => {
    if (front.isStuck) return;
    const path = request.url ?? '/';
    const other = front.detour(path);
    if (other === null) {
      response.writeHead(404).end();
      return;
    }
    const target = other ?? (path.startsWith('/v1/') ? apiUrl : front.app);
    if (target === undefined) {
      request.socket.destroy();
      return;
    }
    const { method, headers } = request;
    const forwarded = http.request(target + path, { method, headers });
    forwarded.on('response', (answer) => {
      response.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(response);
    });
    forwarded.on('error', () => response.destroy());
    request.pipe(forwarded);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const front: Front = {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    app: undefined,
    isStuck: false,
    detour: () => undefined,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
  return front;
}

/** As short as one may be. It holds since long ago, whatever day it is. */
export const LAWYERS_TEXT = `Reviewed by a lawyer: 2026-01-01

## 1. The first one

${'You pay the seller at the table, and we take no fee. '.repeat(20)}
`;

interface Release {
  settings?: Record<string, string>;
  /** More files, by their name in /_next/static/chunks. */
  files?: Record<string, string>;
  /** Texts of a lawyer, such as { 'terms/2027-03-01.md': LAWYERS_TEXT }. */
  legal?: Record<string, string>;
}
interface Host {
  front: Front;
  /** Starts a version. From now on it answers, and not the one before. */
  deploy: (release: Release) => Promise<void>;
}

/** For tests that start the app themselves, with settings and files of their own. */
export const test = base.extend<{ host: Host; front: Front }>({
  front: async ({ payments }, use) => {
    const sites = JSON.parse(process.env['APP_SITES'] ?? '{}') as Sites;
    const front = await startFront(sites[payments].apiUrl);
    await use(front);
    front.close();
  },
  world: async ({ world, front }, use) => use({ ...world, appUrl: front.url }),
  host: async ({ world, front }, use) => {
    const undo: (() => Promise<unknown>)[] = [];
    const deploy: Host['deploy'] = async ({ settings = {}, files = {}, legal = {} }) => {
      const root = await mkdtemp(join(tmpdir(), 'version-'));
      undo.push(() => rm(root, { recursive: true }));
      const folder = join(root, 'apps/web');
      await cp(BUILT_APP, folder, { recursive: true, dereference: true });
      await symlink(join(BUILT_APP, '../../node_modules'), join(root, 'node_modules'));
      for (const [name, text] of Object.entries(files)) {
        await writeFile(join(folder, '.next/static/chunks', name), text);
      }
      for (const [name, text] of Object.entries(legal)) {
        await mkdir(join(folder, 'legal', dirname(name)), { recursive: true });
        await writeFile(join(folder, 'legal', name), text);
      }
      const web = await startWeb(
        await findPort(),
        {
          APP_URL: front.url,
          API_URL: front.url,
          AUTH_URL: world.authUrl,
          STORAGE_URL: world.storageUrl,
          ...settings,
        },
        folder,
      );
      undo.push(web.stop);
      front.app = web.url;
    };
    await use({ front, deploy });
    for (const step of undo.toReversed()) await step();
  },
});

/**
 * A phone stops a service worker that has nothing to do, and then the next one takes over. The tests have a debugger on
 * it, and with one Chromium sometimes lets it go on for ever.
 */
export async function letGo(page: Page): Promise<() => void> {
  const devtools = await page.context().newCDPSession(page);
  const versions = new Map<string, { status: string; waitsSince?: number }>();
  devtools.on('ServiceWorker.workerVersionUpdated', (event) => {
    for (const { versionId, status } of event.versions) {
      const waitsSince = versions.get(versionId)?.waitsSince ?? Date.now();
      versions.set(versionId, status === 'installed' ? { status, waitsSince } : { status });
    }
  });
  await devtools.send('ServiceWorker.enable');
  const timer = setInterval(() => {
    const isWaiting = [...versions.values()].some(
      ({ waitsSince }) => waitsSince !== undefined && Date.now() - waitsSince > 1_000,
    );
    if (!isWaiting) return;
    for (const [versionId, { status }] of versions) {
      if (status !== 'activated') continue;
      devtools.send('ServiceWorker.stopWorker', { versionId }).catch(() => {}); // it is gone already
    }
  }, 250);
  const end = () => clearInterval(timer);
  page.on('close', end);
  return end;
}
