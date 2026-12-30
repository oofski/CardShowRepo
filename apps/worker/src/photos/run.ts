import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import type { FoundNumber } from '@app/domain';

import { BadPhotoError, type PhotoProblem } from './decode.ts';
import { photoCommand } from './lock.ts';
import type {
  CutRequest,
  FoundCut,
  PictureRequest,
  Pictures,
  Result,
  WhiteRequest,
} from './pictures.ts';

export type Request = PictureRequest | WhiteRequest | CutRequest;
type Given = Result | { white: Buffer } | { found: FoundCut | null };
export type Answer = Given | { problem: PhotoProblem } | { failure: string } | 'done';

const child = fileURLToPath(new URL('./child.ts', import.meta.url));

/**
 * How long reading the numbers may take after the pictures are there. It takes a second at most, but a
 * picture that is made for it can keep the reader busy for minutes.
 */
const NUMBERS_MS = 5_000;

/** All jobs together. Each of these processes takes up to about 600 MB of memory. */
const AT_ONCE = 2;
let busy = 0;
const waiting: (() => void)[] = [];

/** Whoever comes when both places are taken waits for the next one that is free, in the order in which they came. */
async function inTurn<T>(work: () => Promise<T>): Promise<T> {
  if (busy === AT_ONCE) await new Promise<void>((resolve) => waiting.push(resolve));
  else busy += 1;
  try {
    return await work();
  } finally {
    const next = waiting.shift();
    if (next === undefined) busy -= 1;
    else next(); // it takes over this place
  }
}

interface Limits {
  timeoutMs: number;
  signal: AbortSignal;
}

/**
 * Opens a photo in a process of its own. A crash in the decoder or a file that takes forever then ends that process, and
 * not the other jobs. Gives each result to `take`, and says at the end how it ended.
 *
 * We pass no keys on, and lock.ts keeps it from reading them from the worker.
 */
async function ask(
  request: Request,
  { timeoutMs, signal }: Limits,
  take: (result: Given, stop: () => void) => void,
): Promise<{ isDone: boolean; failure: Error }> {
  const { promise, resolve, reject } = Promise.withResolvers<{
    isDone: boolean;
    failure: Error;
  }>();
  const running = spawn(...photoCommand(child), {
    env: {},
    serialization: 'advanced', // sends bytes as bytes
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    timeout: timeoutMs,
    killSignal: 'SIGKILL',
    signal,
  });
  let isDone = false;
  let failure: Error | undefined;
  running.on('message', (message) => {
    const answer = message as Answer;
    if (answer === 'done') isDone = true;
    else if ('problem' in answer) failure = new BadPhotoError(answer.problem);
    else if ('failure' in answer) failure = new Error(`Photo process: ${answer.failure}`);
    else take(answer, () => running.kill('SIGKILL'));
  });
  running.on('error', reject);
  // 'exit' can come before the last message has been read. 'close' does not.
  running.on('close', (code, how) =>
    resolve({
      isDone,
      failure: failure ?? new Error(`The photo process ended with ${how ?? code}`),
    }),
  );
  running.send(request, (error) => {
    if (error !== null) reject(error);
  });
  return promise;
}

/** Makes the pictures that people see here. */
export function runPictures(
  request: PictureRequest,
  limits: Limits,
): Promise<{ pictures: Pictures; numbers: FoundNumber[] }> {
  return inTurn(async () => {
    let pictures: Pictures | undefined;
    let numbers: FoundNumber[] | undefined;
    let limit: NodeJS.Timeout | undefined;
    try {
      const { isDone, failure } = await ask(request, limits, (result, stop) => {
        if ('numbers' in result) {
          clearTimeout(limit);
          ({ numbers } = result);
        } else if ('pictures' in result) {
          ({ pictures } = result);
          limit ??= setTimeout(stop, NUMBERS_MS);
        }
      });
      // Without the numbers a person compares them. With them, but without the end, the pictures of a slab
      // that was upside down are missing, and that is worth another try.
      const isUsable = isDone || numbers === undefined;
      if (pictures === undefined || !isUsable) throw failure;
      return { pictures, numbers: numbers ?? [] };
    } finally {
      clearTimeout(limit);
    }
  });
}

/** Makes the picture on white. */
export function runWhite(request: WhiteRequest, limits: Limits): Promise<Buffer> {
  return inTurn(async () => {
    let white: Buffer | undefined;
    const { failure } = await ask(request, limits, (result) => {
      if ('white' in result) ({ white } = result);
    });
    if (white === undefined) throw failure;
    return white;
  });
}

/** Looks where the card is on a picture that is there already. null = it is not certain. */
export function runLook(request: CutRequest, limits: Limits): Promise<FoundCut | null> {
  return inTurn(async () => {
    let found: FoundCut | null | undefined;
    const { failure } = await ask(request, limits, (result) => {
      if ('found' in result) ({ found } = result);
    });
    if (found === undefined) throw failure;
    return found;
  });
}
