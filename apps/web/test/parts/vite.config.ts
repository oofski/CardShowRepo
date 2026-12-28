import { defineConfig } from 'vite';

/**
 * Every part of the app in every state, without a server behind it. To look at them, with a page for each name in
 * main.tsx, such as /?page=sell:
 *
 *   npx vite apps/web/test/parts
 */
export default defineConfig({
  root: import.meta.dirname,
  cacheDir: `${import.meta.dirname}/../../.next/parts`,
  server: { host: '127.0.0.1' },
  preview: { host: '127.0.0.1' },
});
