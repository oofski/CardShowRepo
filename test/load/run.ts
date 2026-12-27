// Many people at once on real processes. `npm run load` takes the three steps that matter, on a Postgres of its own,
// and `npm run load -- weekend` only that one. `npm run load:quick` is for each pull request, on the server of the tests.
import { mkdtemp, rm } from 'node:fs/promises';
import { loadavg, tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  createEmptyTestDatabase,
  SMALL_MARKET,
  type TestDatabase,
  WEEKEND_MARKET,
} from '@app/db/testing';

import { findTestServer } from '../global-setup.ts';
import { createMarket, type Server, startServer } from './database.ts';
import { play, type Played } from './play.ts';
import { findMisses, printDetails, printTable } from './report.ts';
import { type Step, type StepName, STEPS } from './targets.ts';

const say = (text: string) => process.stdout.write(`${text}\n`);

/** As small as the first one that we would rent at Supabase, and with as few connections. */
const SMALL_SERVER = ['--cpus=2', '--memory=2g', '--shm-size=256m'];
const POSTGRES = [
  'postgres',
  '--max-connections=90',
  '--shared-buffers=512MB',
  '--shared-preload-libraries=pg_stat_statements',
];

/** Fails when somebody stops the run, so that what it has made goes before it ends. The services end by themselves. */
const stopped = new Promise<never>((_, reject) => {
  // Each time, because npm repeats a signal, and the second one would end it at once.
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.on(signal, () => reject(new Error(`Stopped by ${signal}`)));
  }
});
stopped.catch(() => {}); // it can come before anyone waits for it

const results: { name: string; step: Step; played: Played }[] = [];
let isFine = true;

async function run(name: StepName, database: TestDatabase, server?: Server): Promise<void> {
  const step: Step = STEPS[name];
  say(`\n${name}: ${step.actionsPerSecond} things a second for ${step.seconds} seconds`);
  const logs = await mkdtemp(join(tmpdir(), `load-${name}-`));
  stopped.catch(() => rm(logs, { recursive: true, force: true }));
  const played = await play(database, step, logs, server);
  results.push({ name, step, played });
  printDetails(played);
  const misses = findMisses(step, played);
  for (const miss of misses) say(`  MISSED: ${miss}`);
  if (misses.length === 0) return rm(logs, { recursive: true });
  isFine = false;
  say(`  The logs of the services are in ${logs}`);
}

const wanted = process.argv.slice(2);
const names = (['pilot', 'weekend', 'overload'] as const).filter(
  (name) => wanted.length === 0 || wanted.includes(name),
);

async function runAll(server: Server): Promise<void> {
  const market = await createMarket(server.url, WEEKEND_MARKET);
  await market.query('create extension pg_stat_statements');
  const template = new URL(market.owner.url).pathname.slice(1);
  for (const name of names) {
    const database = await createEmptyTestDatabase(server.url, template);
    await run(name, database, server);
    await database.drop();
  }
}

if (wanted.includes('quick')) {
  const database = await createMarket(findTestServer(), SMALL_MARKET);
  try {
    await Promise.race([run('quick', database), stopped]);
  } finally {
    await database.drop();
  }
} else if (names.length === 0) {
  say(`There is no such step. These are: ${Object.keys(STEPS).join(', ')}`);
  isFine = false;
} else {
  const [busy = 0] = loadavg();
  if (busy > 1.5) {
    say(`Something else keeps ${busy.toFixed(1)} processors busy, so the times will say little.`);
  }
  say('Filling a database with 100,000 listings. This takes a minute');
  const server = await startServer(SMALL_SERVER, POSTGRES);
  try {
    await Promise.race([runAll(server), stopped]);
  } finally {
    await server.stop();
  }
}
if (results.length > 0) printTable(results);
process.exitCode = isFine ? 0 : 1;
