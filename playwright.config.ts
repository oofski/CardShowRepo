import { defineConfig, devices } from '@playwright/test';

/** The app in a browser, with the real API, worker, sign-in server and photo storage. `npm run app:check`. */
export default defineConfig({
  testDir: 'test/app',
  globalSetup: './test/app/servers.ts',
  forbidOnly: true,
  retries: 0,
  workers: 2,
  timeout: 60_000,
  reporter: 'list',
  use: { trace: 'retain-on-failure' },
  projects: [{ name: 'phone', use: { ...devices['Pixel 7'] } }],
});
