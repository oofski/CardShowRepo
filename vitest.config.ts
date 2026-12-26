import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.test.ts', 'apps/*/test/**/*.test.ts', 'test/*.test.ts'],
    globalSetup: ['./test/global-setup.ts'],
    testTimeout: 20_000, // the studio pictures take seconds, and longer on a busy machine
    allowOnly: false,
    passWithNoTests: false,
  },
});
