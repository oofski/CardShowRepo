import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { build, type InlineConfig, type Plugin, preview } from 'vite';

import { test as base } from '../../../../test/app/person.ts';
import type { Sites } from '../../../../test/app/web.ts';
import type { AppSettings } from '../../src/server/settings.ts';

/**
 * The whole app with small pages in place of three that other people build: the page of a card, which opens the sheets
 * for an offer, a bid and a message, the sheet for a sale at the table, and the one that confirms a phone number.
 *
 * Once those are there, delete this folder and take `test` from person.ts in deals.spec.ts and deals-paid.spec.ts.
 */
const OURS: Record<string, string> = {
  'screens/browse/card.tsx': 'card.tsx',
  'stock/SoldSheet.tsx': 'SoldSheet.tsx',
  'people/ConfirmSheet.tsx': 'ConfirmSheet.tsx',
};
const standIns: Plugin = {
  name: 'stand-ins',
  enforce: 'pre',
  resolveId(source, importer) {
    if (importer?.startsWith(import.meta.dirname)) return;
    const name = Object.keys(OURS).find((path) => source.endsWith(path));
    return name && join(import.meta.dirname, OURS[name] ?? '');
  },
};
/** The app asks for them, and here they do nothing. */
const quiet: Plugin = {
  name: 'quiet',
  configurePreviewServer: ({ middlewares }) => {
    middlewares.use((request, response, next) => {
      if (request.url === '/sw.js') response.setHeader('content-type', 'text/javascript').end();
      else if (request.url === '/health') response.end();
      else next();
    });
  },
};

async function start(payments: 'off' | 'on'): Promise<{ url: string; stop: () => Promise<void> }> {
  const site = (JSON.parse(process.env['APP_SITES'] ?? '{}') as Sites)[payments];
  const page = await (await fetch(`${site.appUrl}/cards`)).text();
  const settings: AppSettings = {
    appEnv: 'local',
    release: 'local',
    appName: 'Show Floor',
    apiUrl: '', // this server hands it on
    authUrl: site.authUrl,
    authKey: '',
    storageOrigin: new URL(site.storageUrl).origin,
    sentryDsn: undefined,
    supportEmail: 'help@example.com',
    termsUrl: undefined,
    privacyUrl: undefined,
    turnstileKey: undefined,
    stripeKey: page.includes('pk_test_stand_in') ? 'pk_test_stand_in' : undefined,
  };
  const folder = await mkdtemp(join(tmpdir(), 'deals-'));
  const config: InlineConfig = {
    root: import.meta.dirname,
    configFile: false,
    logLevel: 'error',
    cacheDir: join(folder, 'cache'),
    plugins: [standIns, quiet],
    define: { SETTINGS: `{...${JSON.stringify(settings)}, apiUrl: location.origin}` },
    build: { outDir: join(folder, 'built'), emptyOutDir: true },
    preview: { host: '127.0.0.1', port: 0, proxy: { '/v1': site.apiUrl } },
  };
  await build(config);
  const server = await preview(config);
  return {
    url: (server.resolvedUrls?.local[0] ?? '').replace(/\/$/, ''),
    stop: async () => {
      await server.close();
      await rm(folder, { recursive: true });
    },
  };
}

type Start = (payments: 'off' | 'on') => Promise<string>;
export const test = base.extend<{}, { withCardPage: Start }>({
  withCardPage: [
    // oxlint-disable-next-line eslint/no-empty-pattern -- Playwright reads the names of the parts from here
    async ({}, provide) => {
      const started = new Map<string, ReturnType<typeof start>>();
      await provide(async (payments) => {
        const one = started.get(payments) ?? start(payments);
        started.set(payments, one);
        return (await one).url;
      });
      for (const one of started.values()) await (await one).stop();
    },
    { scope: 'worker' },
  ],
  world: async ({ world, withCardPage, payments }, provide) =>
    provide({ ...world, appUrl: await withCardPage(payments) }),
});
