import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { BadPhotoError, type PhotoProblem } from './decode.ts';
import type { PictureRequest, Pictures } from './pictures.ts';

export type Answer = { pictures: Pictures } | { problem: PhotoProblem } | { failure: string };

const child = fileURLToPath(new URL('./child.ts', import.meta.url));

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
): Promise<Pictures> {
  const { promise, resolve, reject } = Promise.withResolvers<Pictures>();
  const running = fork(child, [], {
    env: {},
    execArgv: [], // not --env-file or --watch
    serialization: 'advanced', // sends bytes as bytes
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    timeout: timeoutMs,
    killSignal: 'SIGKILL',
    signal,
  });
  let answer: Answer | undefined;
  running.on('message', (message) => {
    answer = message as Answer;
  });
  running.on('error', reject);
  // 'exit' can come before the last message has been read. 'close' does not.
  running.on('close', (code, how) => {
    if (answer === undefined) reject(new Error(`The photo process ended with ${how ?? code}`));
    else if ('pictures' in answer) resolve(answer.pictures);
    else if ('problem' in answer) reject(new BadPhotoError(answer.problem));
    else reject(new Error(`The photo process failed: ${answer.failure}`));
  });
  running.send(request, (error) => {
    if (error !== null) reject(error);
  });
  return promise;
}
