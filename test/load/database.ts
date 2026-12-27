import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';

import {
  addMarketData,
  checkTestServer,
  createTestDatabase,
  type MarketSize,
  type TestDatabase,
} from '@app/db/testing';

const docker = async (...args: string[]) => (await promisify(execFile)('docker', args)).stdout;

export interface Server {
  url: string;
  /** Runs a command next to Postgres. */
  exec: (...command: string[]) => Promise<string>;
  /** How much of a processor it has used since its start. */
  readCpuMs: () => Promise<number>;
  stop: () => Promise<void>;
}

/** A Postgres server in a container of its own. Docker chooses a free port, which only this machine can reach. */
export async function startServer(
  options: readonly string[],
  command: readonly string[],
): Promise<Server> {
  const name = `${process.env['LOAD_NAME'] ?? 'card-show-load'}-${randomBytes(3).toString('hex')}`;
  const stop = async () => {
    await docker('rm', '--force', '--volumes', name);
  };
  try {
    await docker(
      'run',
      '--detach',
      '--rm',
      `--name=${name}`,
      '--publish=127.0.0.1::5432',
      '--env=POSTGRES_PASSWORD=postgres',
      ...options,
      'postgres:17.12', // as in compose.yaml
      ...command,
    );
    const [address = ''] = (await docker('port', name, '5432/tcp')).split('\n');
    const url = `postgres://postgres:postgres@${address}/postgres`;
    await waitUntil('Postgres is there', async () => {
      await checkTestServer(url);
      return true;
    });
    const exec: Server['exec'] = (...args) => docker('exec', '--user=postgres', name, ...args);
    const readCpuMs = async () => {
      const [now, before] = ['/sys/fs/cgroup/cpu.stat', '/sys/fs/cgroup/cpuacct/cpuacct.usage'];
      const text = await exec('sh', '-c', `cat ${now} 2>/dev/null || cat ${before}`);
      const microseconds = /usage_usec (\d+)/.exec(text)?.[1];
      return microseconds === undefined ? Number(text) / 1e6 : Number(microseconds) / 1e3;
    };
    return { url, exec, readCpuMs, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

/** Asks again and again. What it asks may also fail until then. */
export async function waitUntil(what: string, isTrue: () => Promise<boolean>, seconds = 30) {
  const end = Date.now() + seconds * 1_000;
  while (!(await isTrue().catch(() => false))) {
    if (Date.now() > end) throw new Error(`After ${seconds} seconds still not: ${what}`);
    await sleep(100);
  }
}

export async function createMarket(serverUrl: string, size: MarketSize): Promise<TestDatabase> {
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(new URL(serverUrl).hostname)) {
    throw new Error('This only works with a server on this computer');
  }
  const database = await createTestDatabase(serverUrl);
  try {
    await addMarketData(database.owner, size);
  } catch (error) {
    await database.drop();
    throw error;
  }
  return database;
}
