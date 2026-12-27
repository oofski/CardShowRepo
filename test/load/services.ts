import { type ChildProcess, fork } from 'node:child_process';
import { once } from 'node:events';
import { openSync } from 'node:fs';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';

import type { TestDatabase } from '@app/db/testing';

import type { Health } from './service.ts';

export interface Service {
  /** Counts from now on. */
  begin: () => void;
  readHealth: () => Promise<Health>;
  /** Gives the exit code, or null when it was killed. */
  end: (signal: 'SIGTERM' | 'SIGKILL') => Promise<number | null>;
}

export interface Surroundings {
  database: TestDatabase;
  stripeUrl: string;
  storageUrl: string;
  authUrl: string;
}

export async function findPort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  server.close();
  await once(server, 'close');
  return port;
}

/** Starts service.ts. It gets nothing of our own settings, so it can never reach another database or a real service. */
export async function startService(
  role: 'api' | 'worker',
  { database, stripeUrl, storageUrl, authUrl }: Surroundings,
  { port = 3000, logFile }: { port?: number; logFile?: string } = {},
): Promise<Service> {
  const env = {
    PATH: process.env['PATH'],
    APP_ENV: 'local',
    LOAD_ROLE: role,
    LOAD_DATABASE: database.config.url,
    LOAD_STRIPE_URL: stripeUrl,
    DATABASE_URL: database.owner.url,
    STORAGE_URL: storageUrl,
    AUTH_URL: authUrl,
    API_PORT: String(port),
    CLIENT_ADDRESS: 'forwarded:loopback',
  };
  const log = logFile === undefined ? 'ignore' : openSync(logFile, 'a');
  const child = fork(`${import.meta.dirname}/service.ts`, {
    env,
    stdio: ['ignore', log, 'inherit', 'ipc'],
  });
  await answerOf(child, role);
  return {
    begin: () => void child.send('begin'),
    readHealth: async () => {
      child.send('report');
      return (await answerOf(child, role)) as Health;
    },
    end: async (signal) => {
      const isOver = child.exitCode !== null || child.signalCode !== null;
      const ended = isOver ? undefined : once(child, 'exit');
      child.kill(signal);
      await ended;
      return child.exitCode;
    },
  };
}

/** The next thing that it says. */
async function answerOf(child: ChildProcess, role: string): Promise<unknown> {
  const { promise, resolve, reject } = Promise.withResolvers<unknown>();
  const fail = (code: number | null) => reject(new Error(`The ${role} ended with ${code}`));
  child.once('exit', fail);
  child.once('message', resolve);
  try {
    return await promise;
  } finally {
    child.off('exit', fail);
    child.off('message', resolve);
  }
}
