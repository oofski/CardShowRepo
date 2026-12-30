import type { NextConfig } from 'next';

import { SCREENS } from './src/screens.ts';
import { FILE_POLICY } from './src/server/policy.ts';

const headersOf = (values: Record<string, string>) =>
  Object.entries(values).map(([key, value]) => ({ key, value }));

/** Of /cards/{cardId} it is cards. */
const firstParts = new Set(SCREENS.map(({ path }) => path.split('/')[1] ?? ''));

const config: NextConfig = {
  output: 'standalone',
  outputFileTracingRoot: new URL('../..', import.meta.url).pathname,
  poweredByHeader: false,
  reactStrictMode: true,
  // Nothing in them is secret, and they are what makes an error report readable.
  productionBrowserSourceMaps: true,
  images: { unoptimized: true },
  // CI has checked the types. The image is built without the tools for it.
  typescript: { ignoreBuildErrors: process.env['SKIP_TYPES'] === '1' },
  // For everybody and not only for bots: what describes the page is in its head from the first byte on. Next would send it
  // behind the page when it is not ready at once, as after a start, and no browser looks for the manifest there. It costs
  // nothing: only the first request has to wait for version.ts.
  htmlLimitedBots: /.*/,
  // For version.ts. Once a file of the server imports screens.ts, Next puts all screens into the first page.
  env: { SCREENS: [...firstParts].join(' ') },
  // Next would write instructions of its own next to ours.
  agentRules: false,
  experimental: {
    agentUpgrade: false,
    // Bytes. No page of ours takes a body, and Next keeps what somebody sends until the request ends: 10 MB of it otherwise,
    // so that 45 requests which never end stop the server.
    proxyClientMaxBodySize: 1_000,
    // Otherwise small parts that some screens share are copied into each of them, and the app loads all screens.
    // The smaller the files, the worse they are packed: with 3_000 the first page has 1.7 kB more, and all screens 6 less.
    turbopackChunking: { minChunkSize: 4_000 },
  },
  // Our legal texts, which src/server/legal.ts reads when the server starts.
  outputFileTracingIncludes: { '/*': ['legal/**/*'] },
  // Only for resizing pictures, which our worker does.
  outputFileTracingExcludes: {
    'next-server': ['../../node_modules/sharp/**', '../../node_modules/@img/**'],
  },
  // The policy of a page is new for each one, so proxy.ts sets it. No deploymentId: each phone would load every file
  // again with each version.
  headers: async () => [
    {
      source: '/:path*',
      headers: headersOf({
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'same-origin',
        'cross-origin-opener-policy': 'same-origin',
        'strict-transport-security': 'max-age=31536000',
        'permissions-policy': 'camera=(self), microphone=(), geolocation=(), usb=()',
      }),
    },
    // The pictures of the website have no hash in their name. When one is exchanged, the old one is gone within an hour.
    { source: '/site/:file', headers: headersOf({ 'cache-control': 'public, max-age=3600' }) },
    ...(process.env.NODE_ENV === 'production'
      ? [
          {
            source: '/_next/static/:path*',
            headers: headersOf({ 'content-security-policy': FILE_POLICY }),
          },
        ]
      : []),
  ],
};
export default config;
