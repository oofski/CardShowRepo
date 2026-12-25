import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import type { FoundNumber } from '@app/domain';

import { BadPhotoError, type PhotoProblem } from './decode.ts';
import type { PictureRequest, Pictures, Result } from './pictures.ts';

export type Answer = Result | { problem: PhotoProblem } | { failure: string } | 'done';

const child = fileURLToPath(new URL('./child.ts', import.meta.url));

/**
 * How long reading the numbers may take after the pictures are there. It takes a second at most, but a
 * picture that is made for it can keep the reader busy for minutes.
 */
const NUMBERS_MS = 5_000;

/**
 * Makes the pictures in a process of its own. A crash in the decoder or a file that takes forever then
 * ends that process, and not the other jobs.
 *
 * This does not lock an attacker in. We pass no keys on, but the process runs as the same user, who can
 * read them from the worker. See question Q16 in docs/DECISIONS.md.
 */
export async function runPictures(
  request: PictureRequest,
  { timeoutMs, signal }: { timeoutMs: number; signal: AbortSignal },
): Promise<{ pictures: Pictures; numbers: FoundNumber[] }> {
  const { promise, resolve, reject } = Promise.withResolvers<{
    pictures: Pictures;
    numbers: FoundNumber[];
  }>();
  const running = fork(child, [], {
    env: {},
    execArgv: [], // not --env-file or --watch
    serialization: 'advanced', // sends bytes as bytes
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    timeout: timeoutMs,
    killSignal: 'SIGKILL',
    signal,
  });
  let pictures: Pictures | undefined;
  let numbers: FoundNumber[] | undefined;
  let isDone = false;
  let failure: Error | undefined;
  let limit: NodeJS.Timeout | undefined;
  running.on('message', (message) => {
    const answer = message as Answer;
    if (answer === 'done') isDone = true;
    else if ('problem' in answer) failure = new BadPhotoError(answer.problem);
    else if ('failure' in answer) failure = new Error(`Photo process: ${answer.failure}`);
    else if ('numbers' in answer) {
      clearTimeout(limit);
      ({ numbers } = answer);
    } else {
      ({ pictures } = answer);
      limit ??= setTimeout(() => running.kill('SIGKILL'), NUMBERS_MS);
    }
  });
  running.on('error', reject);
  // 'exit' can come before the last message has been read. 'close' does not.
  running.on('close', (code, how) => {
    clearTimeout(limit);
    // Without the numbers a person compares them. With them, but without the end, the pictures of a slab
    // that was upside down are missing, and that is worth another try.
    const isUsable = isDone || (failure === undefined && numbers === undefined);
    if (pictures !== undefined && isUsable) resolve({ pictures, numbers: numbers ?? [] });
    else reject(failure ?? new Error(`The photo process ended with ${how ?? code}`));
  });
  running.send(request, (error) => {
    if (error !== null) reject(error);
  });
  return promise;
}
