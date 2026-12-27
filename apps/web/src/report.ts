import type { AppSettings } from './server/settings.ts';

/** Not built yet. Tells us that something in the app is broken. */
export function report(_error: unknown): void {}

/** Not built yet. Called once, when the app starts. `screen`: the pattern of the address. */
export function startReports(_surroundings: {
  settings: Pick<AppSettings, 'appEnv' | 'release' | 'sentryDsn'>;
  screen: () => string;
}): void {}
