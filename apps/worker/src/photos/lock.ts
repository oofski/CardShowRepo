import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import type { ErrorContext, Logger } from '@app/observability';

/**
 * A photo of a stranger can be made to run code, when a decoder has a hole. The process that decodes it has the same
 * user as the worker, so it could read all keys from the worker. setpriv takes from it the right to open any file but
 * the program itself, and it cannot get that right back (Landlock). It can still open connections, but has no key.
 * The paths are those of our image (Dockerfile).
 */
const SETPRIV = '/usr/bin/setpriv';
const LOCK = [
  '--no-new-privs',
  '--landlock-access=fs',
  '--landlock-rule=path-beneath:read-file,read-dir,execute:/usr',
  '--landlock-rule=path-beneath:read-file:/etc/ld.so.cache',
  '--landlock-rule=path-beneath:read-file,read-dir:/app',
];

let isLocked = false;

/** How to start a script of ours that reads the photos of strangers. */
export function photoCommand(script: string): [command: string, args: string[]] {
  return isLocked ? [SETPRIV, [...LOCK, process.execPath, script]] : [process.execPath, [script]];
}

/** The exit code of probe.ts when the lock does not hold. Node itself and setpriv end with others. */
export const KEYS_READABLE = 77;

/**
 * Locks the photo process from now on, when this machine can do it. It tries once whether the lock holds. Without it
 * photos still work, because the other way would be no photos at all, but somebody has to know.
 */
export async function checkLock({
  logger,
  reportError,
}: {
  logger: Logger;
  reportError: (error: unknown, context: ErrorContext) => void;
}): Promise<void> {
  isLocked = true;
  const [command, args] = photoCommand(fileURLToPath(new URL('./probe.ts', import.meta.url)));
  const { promise, resolve } = Promise.withResolvers<
    'keys_readable' | 'start_failed' | undefined
  >();
  execFile(command, args, { env: {}, timeout: 10_000 }, (error) => {
    if (error === null) resolve(undefined);
    else resolve(error.code === KEYS_READABLE ? 'keys_readable' : 'start_failed');
  });
  const code = await promise;
  if (code === undefined) {
    logger.info('the photo process is locked in');
    return;
  }
  isLocked = false;
  logger.warn({ code }, 'the photo process is not locked in');
  const problem = new Error('A photo could read the keys of the worker');
  reportError(Object.assign(problem, { name: 'PhotoProcessNotLocked', code }), {});
}
