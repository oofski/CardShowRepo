import { defineConfig, devices } from '@playwright/test';

const isCI = process.env['CI'] !== undefined;
const phone = {
  viewport: { width: 390, height: 844 },
  locale: 'en-US',
  timezoneId: 'America/Chicago',
};

/**
 * The app in a browser, with the real API, worker, sign-in server and photo storage. `npm run app:check`, after
 * `npm run app:build` and with the containers of `npm run dev`. test/app/person.ts says how to write a test.
 */
export default defineConfig({
  testDir: 'test/app',
  globalSetup: './test/app/servers.ts',
  forbidOnly: true,
  retries: 0,
  workers: 2,
  timeout: 60_000,
  // As long as the app waits for the sign-in server. A slow machine must not fail what the app still puts up with.
  expect: { timeout: 15_000 },
  reporter: isCI ? [['list'], ['github']] : 'list',
  use: { trace: 'retain-on-failure' },
  projects: [
    { name: 'phone', use: { ...devices['Pixel 7'], ...phone } },
    // The browser of iPhones, for the tests with @iphone in their name. Only GitHub has it.
    ...(isCI
      ? [{ name: 'iphone', grep: /@iphone/, use: { ...devices['iPhone 15'], ...phone } }]
      : []),
  ],
});
