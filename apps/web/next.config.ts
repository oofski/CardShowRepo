import type { NextConfig } from 'next';

const config: NextConfig = {
  output: 'standalone',
  outputFileTracingRoot: new URL('../..', import.meta.url).pathname,
  poweredByHeader: false,
  agentRules: false,
  reactStrictMode: true,
  productionBrowserSourceMaps: true,
  images: { unoptimized: true },
  typedRoutes: false,
  // CI has checked the types. The image is built without the tools for it.
  typescript: { ignoreBuildErrors: process.env['SKIP_TYPES'] === '1' },
  experimental: { agentUpgrade: false },
  // Only for resizing pictures, which our worker does.
  outputFileTracingExcludes: {
    'next-server': ['../../node_modules/sharp/**', '../../node_modules/@img/**'],
  },
};
export default config;
