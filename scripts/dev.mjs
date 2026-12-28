// `npm run dev` installs packages, starts Postgres, migrates it, and runs the API, the worker and the app.
// `npm run dev -- --smoke` does the same, waits until all are ready, stops them and checks the exit.
//
// This runs before `npm ci`, and on whatever Node version is installed. So: Node built-ins only, and none
// that an old Node lacks.
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

import { exitOnSignals, isStopping, start, stopAll } from './processes.mjs';

const READY_TIMEOUT_MS = 60_000;
const LOOPBACK = ['127.0.0.1', 'localhost', '[::1]'];
const smoke = process.argv.includes('--smoke');

/** An expected failure: print the message without a stack trace. */
class Problem extends Error {}

const say = (text) => console.log(`[dev] ${text}`);
const forever = () => new Promise(() => {});
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Runs a command to its end. */
async function run(command, args, options = {}) {
  const child = start(command, args, { stdio: 'inherit', ...options });
  let stderr = '';
  child.stderr?.on('data', (chunk) => {
    stderr += chunk;
    process.stderr.write(chunk);
  });
  const { code } = await child.done;
  if (isStopping()) await forever(); // the signal handler is about to exit
  return { ok: code === 0, stderr };
}

function checkNode() {
  const wanted = readFileSync('.node-version', 'utf8').trim();
  const [major, minor, patch] = wanted.split('.').map(Number);
  const [m, n, p] = process.versions.node.split('.').map(Number);
  if (m === major && (n > minor || (n === minor && p >= patch))) return;
  throw new Problem(
    `This project needs Node ${major}, version ${wanted} or newer. You are running ${process.version}.\n` +
      `Install it from https://nodejs.org, or run "nvm install ${wanted}".`,
  );
}

/** npm writes node_modules/.package-lock.json last, so it says what a finished install put there. */
function isInstalled() {
  if (!existsSync('node_modules/.package-lock.json')) return false;
  const { '': _root, ...wanted } = JSON.parse(readFileSync('package-lock.json', 'utf8')).packages;
  const present = JSON.parse(readFileSync('node_modules/.package-lock.json', 'utf8')).packages;
  const isSame = ([path, entry]) =>
    path in present
      ? JSON.stringify(entry) === JSON.stringify(present[path])
      : entry.optional === true; // packages for other platforms are never installed
  return (
    Object.entries(wanted).every(isSame) && Object.keys(present).every((path) => path in wanted)
  );
}

async function installPackages() {
  if (isInstalled()) return;
  say('installing packages');
  // Running npm's own script avoids npm.cmd, which Node can only start through a shell on Windows.
  const npm = process.env.npm_execpath;
  const { ok } = npm?.endsWith('npm-cli.js')
    ? await run(process.execPath, [npm, 'ci'])
    : await run('npm ci', [], { shell: true });
  if (!ok) throw new Problem('Installing packages failed, see above.');
}

/** This script migrates the database it finds, so it must never find a shared one. */
function loadSettings() {
  if (!existsSync('.env')) {
    copyFileSync('.env.example', '.env');
    say('created .env from .env.example');
  }
  process.loadEnvFile('.env'); // a variable that is already set wins
  const { APP_ENV, DATABASE_URL } = process.env;
  const apiPort = Number(process.env.API_PORT || 3000); // empty means not set, as in packages/config
  const postgresPort = process.env.POSTGRES_PORT || '54329';
  const appUrl = process.env.APP_URL || 'http://127.0.0.1:3001';
  if (APP_ENV !== 'local') {
    throw new Problem(`APP_ENV must be "local" here. Check .env and your shell.`);
  }
  if (!Number.isInteger(apiPort) || apiPort < 1 || apiPort > 65_535) {
    throw new Problem('API_PORT must be a number from 1 to 65535. Check .env and your shell.');
  }
  if (!URL.canParse(appUrl) || !LOOPBACK.includes(new URL(appUrl).hostname)) {
    // The API answers only a page from this address.
    throw new Problem('APP_URL must be an address of this machine. Check .env and your shell.');
  }
  if (!URL.canParse(DATABASE_URL ?? '')) {
    throw new Problem('DATABASE_URL is missing or not a URL. Copy it from .env.example to .env.');
  }
  const database = new URL(DATABASE_URL);
  if (!LOOPBACK.includes(database.hostname)) {
    throw new Problem(
      `DATABASE_URL points at ${database.hostname}. "npm run dev" migrates the database, so it only\n` +
        'works with one on this machine. Check .env and your shell.',
    );
  }
  const useDocker = database.port === postgresPort;
  if (useDocker) {
    // Tokens name the address of the server that made them. With another one here, every sign-in fails.
    checkLocalUrl('AUTH_URL', 'AUTH_PORT', '54330');
    checkLocalUrl('STORAGE_URL', 'STORAGE_PORT', '54332');
  }
  const web = { url: new URL(appUrl).origin, port: Number(new URL(appUrl).port || 80) };
  return { apiPort, web, databasePort: database.port, useDocker };
}

/** The API finds a container by its URL, and Docker publishes it on its port. The defaults are the same. */
function checkLocalUrl(urlName, portName, defaultPort) {
  const ours = `http://127.0.0.1:${process.env[portName] || defaultPort}`;
  const url = process.env[urlName] || `http://127.0.0.1:${defaultPort}`;
  const isLocal = URL.canParse(url) && LOOPBACK.includes(new URL(url).hostname);
  if (!isLocal || url === ours) return;
  throw new Problem(
    `${urlName} is ${url}, but the local server will be ${ours}.\n` +
      `Make ${urlName} and ${portName} agree in .env.`,
  );
}

function isPortFree(port) {
  return new Promise((resolve) => {
    const server = createServer();
    server.once('error', () => resolve(false));
    server.listen({ port, host: '127.0.0.1' }, () => server.close(() => resolve(true)));
  });
}

async function startPostgres({ useDocker, databasePort }) {
  if (!useDocker) {
    say(`using your own Postgres on port ${databasePort}, because it is not POSTGRES_PORT`);
    say(
      'no local sign-in server is started then. To sign in, set AUTH_URL and AUTH_PUBLISHABLE_KEY',
    );
    return;
  }
  const compose = spawnSync('docker', ['compose', 'version']);
  if (compose.error) {
    throw new Problem(
      'Docker is not installed. Get it from https://docs.docker.com/get-started/get-docker/,\n' +
        'or point DATABASE_URL in .env at a Postgres 17 of your own on this machine.',
    );
  }
  if (compose.status !== 0) throw new Problem('Docker has no "compose" command. Install it.');
  if (spawnSync('docker', ['info']).status !== 0) {
    throw new Problem('Docker is installed but not running. Start it and try again.');
  }

  say('starting Postgres and the servers for sign-in and photos');
  const { ok, stderr } = await run(
    'docker',
    ['compose', 'up', '--detach', '--wait', '--wait-timeout', '120', '--quiet-pull'],
    { stdio: ['ignore', 'inherit', 'pipe'] },
  );
  if (ok) return;
  // Docker words this in several ways, and usually names the address.
  if (/port is already allocated|address already in use|ports are not available/i.test(stderr)) {
    const port = /127\.0\.0\.1:(\d+)/.exec(stderr)?.[1] ?? '(see above)';
    throw new Problem(
      `Port ${port} is taken. Free it, or change or add the setting for it in .env:\n` +
        'POSTGRES_PORT and DATABASE_URL, AUTH_PORT and AUTH_URL, STORAGE_PORT and STORAGE_URL, or MAIL_PORT.',
    );
  }
  throw new Problem('A container did not start. Run "docker compose logs" to see why.');
}

function startService(name, args, options) {
  const child = start(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe'], ...options });
  const service = { name, child, hasReadyLine: false };
  for (const stream of ['stdout', 'stderr']) {
    createInterface({ input: child[stream] }).on('line', (line) => {
      if (line.includes(`"${name} ready"`)) service.hasReadyLine = true;
      process[stream].write(`${name.padEnd(6)} | ${line}\n`);
    });
  }
  return service;
}

/** The API and the worker. */
function startOurs(name) {
  // The watcher hides how a service ended, so the smoke run does without it.
  const watch = smoke ? [] : ['--watch', '--watch-preserve-output'];
  // The smoke run waits for a line of level info.
  const env = smoke ? { ...process.env, LOG_LEVEL: 'info' } : process.env;
  return startService(name, [...watch, `apps/${name}/src/main.ts`], { env });
}

function startWeb({ apiPort, web }) {
  // Without our keys. It refuses to start when it sees one, here too.
  const keys = /^(DATABASE_|MIGRATE_|SUPABASE_SECRET|STRIPE_(SECRET|WEBHOOK)|PUSH_PRIVATE)/;
  const env = Object.entries(process.env).filter(([name]) => !keys.test(name));
  const next = '../../node_modules/next/dist/bin/next';
  const args = [next, 'dev', '--hostname', '127.0.0.1', '--port', `${web.port}`];
  return startService('web', args, {
    cwd: 'apps/web', // as in the image, where it finds its texts next to it
    env: {
      ...Object.fromEntries(env),
      API_URL: `http://127.0.0.1:${apiPort}`,
      NEXT_TELEMETRY_DISABLED: '1',
    },
  });
}

async function failWhenStopped({ name, child }) {
  const { code, signal, error } = await child.done;
  if (isStopping()) return forever();
  const how = error?.message ?? signal ?? `exit code ${code}`;
  throw new Problem(`The ${name} stopped by itself (${how}).`);
}

async function checkReadyAndStop(services, { apiPort, web }) {
  const answers = async (url, ms = 2_000) => {
    try {
      return (await fetch(url, { signal: AbortSignal.timeout(ms) })).ok;
    } catch {
      return false;
    }
  };
  const isReady = async () =>
    services.every(({ name, hasReadyLine }) => hasReadyLine || name === 'web') &&
    (await answers(`http://127.0.0.1:${apiPort}/ready`)) &&
    (await answers(`${web.url}/health`));
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (!(await isReady())) {
    if (Date.now() > deadline) throw new Problem('Smoke: not ready in time.');
    await sleep(200);
  }
  // Next builds a page when somebody first opens it.
  if (!(await answers(`${web.url}/cards`, READY_TIMEOUT_MS))) {
    throw new Problem('Smoke: the app shows no page.');
  }

  say('smoke: everything is ready, stopping');
  await stopAll();
  for (const { name, child } of services) {
    const how = child.signalCode ?? child.exitCode;
    if (how !== 0) throw new Problem(`Smoke: the ${name} did not exit cleanly (${how}).`);
  }
  for (const port of [apiPort, web.port]) {
    if (!(await isPortFree(port))) throw new Problem(`Smoke: port ${port} is still in use.`);
  }
  say('smoke: clean exit');
}

async function main() {
  process.chdir(dirname(dirname(fileURLToPath(import.meta.url))));
  exitOnSignals(say);
  checkNode();
  await installPackages();
  const settings = loadSettings();
  const { apiPort, web } = settings;
  for (const [port, name] of [
    [apiPort, 'API_PORT'],
    [web.port, 'APP_URL'],
  ]) {
    if (!(await isPortFree(port))) {
      throw new Problem(`Port ${port} is taken. Free it, or change ${name} in .env.`);
    }
  }
  await startPostgres(settings);
  say('running migrations');
  const migrated = await run(process.execPath, ['packages/db/scripts/migrate.ts']);
  if (!migrated.ok) throw new Problem('The migrations failed, see above.');
  if (settings.useDocker) {
    const prepared = await run(process.execPath, ['apps/worker/scripts/prepare-storage.ts']);
    if (!prepared.ok) throw new Problem('Preparing the photo storage failed, see above.');
  }

  // First what somebody opens. The two others write a lot.
  say(
    `the app is on ${web.url}/cards in a moment, and the website on ${web.url}. Ctrl-C stops all.`,
  );
  const services = [startWeb(settings), startOurs('api'), startOurs('worker')];
  const stopped = Promise.race(services.map(failWhenStopped));
  if (smoke) {
    await Promise.race([stopped, checkReadyAndStop(services, settings)]);
    return;
  }
  say(`the API is on http://127.0.0.1:${apiPort}, its documentation on /documentation`);
  say(`mails with codes are on http://127.0.0.1:${process.env.MAIL_PORT || 54331}`);
  await stopped;
}

main().then(
  () => process.exit(0),
  async (error) => {
    console.error(error instanceof Problem ? `\n${error.message}\n` : error);
    await stopAll();
    process.exit(1);
  },
);
