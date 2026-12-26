import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.test.ts', 'apps/*/test/**/*.test.ts', 'test/*.test.ts'],
    globalSetup: ['./test/global-setup.ts'],
    testTimeout: 60_000, // pictures and races take seconds, and much longer on a busy machine
    allowOnly: false,
    passWithNoTests: false,
  },
});
