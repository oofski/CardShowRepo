// Tries our images with the settings of render.yaml, in the order in which a person does it (docs/RENDER.md). The last part
// of `npm run image:check`. Here are the servers of compose.yaml and a small pooler in place of Supabase, and no proxy.
import { deepStrictEqual, doesNotMatch, match, ok, rejects, strictEqual } from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

import {
  addSeller,
  addSlab,
  asOptions,
  FIRST_PORT,
  openPhoto,
  PREFIX,
  run,
  type Settings,
  say,
  startServers,
  waitFor,
} from './containers.ts';
import { startPooler } from './pooler.ts';
import { readServices } from './render.ts';

const APP_IMAGE = process.env['APP_IMAGE'] ?? 'card-show';
const WEB_IMAGE = process.env['WEB_IMAGE'] ?? 'card-show-web';
const [API_PORT, WEB_PORT] = [`${FIRST_PORT + 38}`, `${FIRST_PORT + 39}`];
const POOLER_PORT = FIRST_PORT + 37;
const api = `http://127.0.0.1:${API_PORT}`;
const web = `http://127.0.0.1:${WEB_PORT}`;
const nameOf = (service: string) => `${PREFIX}-render-${service}`;
const all = ['dealt-cards', 'dealt-cards-api', 'dealt-cards-worker'].map(nameOf);
const statusOf = async (url: string) => (await fetch(url)).status;

const servers = await startServers('render', 30);
const pooler = await startPooler(POOLER_PORT, Number(new URL(servers.owner).port), 15_000);
const ownerUrl = servers.owner.replace(/:\d+\//, `:${POOLER_PORT}/`);
/** The password of the app is new, and only the owner can sign in. */
const password = randomBytes(16).toString('hex');
const appUrl = ownerUrl.replace('postgres:postgres@', `app_service:${password}@`);
const services = readServices(
  {
    DATABASE_URL: appUrl,
    MIGRATE_DATABASE_URL: ownerUrl,
    AUTH_URL: servers.settings.AUTH_URL,
    AUTH_PUBLISHABLE_KEY: 'sb_publishable_1',
    STORAGE_URL: servers.settings.STORAGE_URL,
    SUPABASE_SECRET_KEY: '', // that of the local server
    SUPPORT_EMAIL: 'help@example.com',
    APP_URL: 'https://cards.example.com', // here it is the one in HERE
    TEST_ACCOUNTS: '12025550101, 12025550102',
  },
  () => randomBytes(32).toString('base64'),
);
/** What can only be right at Render: https, and a port for each service. */
const HERE: Settings = { APP_ENV: 'local', APP_URL: web, API_URL: api, API_PORT };

/** As Render runs one: with all rights of a container, and the memory of its plan. */
function optionsOf(name: string, change: Settings) {
  const service = services.find((one) => one.name === name);
  if (service === undefined) throw new Error(`render.yaml has no ${name}`);
  const { settings, megabytes, command, type } = service;
  const image = name === 'dealt-cards' ? WEB_IMAGE : APP_IMAGE;
  const port = type === 'web' ? { PORT: name === 'dealt-cards' ? WEB_PORT : API_PORT } : {};
  const options = ['--network=host', `--memory=${megabytes}m`, `--memory-swap=${megabytes}m`];
  return [
    ...options,
    ...asOptions({ ...settings, ...HERE, ...port, ...change }),
    image,
    ...command,
  ];
}
const start = (name: string) =>
  run('docker', ['run', '--detach', `--name=${nameOf(name)}`, ...optionsOf(name, {})]);
const setUp = (change: Settings = {}) =>
  run('docker', ['run', '--rm', ...optionsOf('dealt-cards-set-up', change)]);
/** The button with something wrong. In the end it says what, in words, and gives nothing away. */
const refuses = (change: Settings, words: RegExp) =>
  rejects(setUp(change), ({ code, stdout, stderr }: Record<string, unknown>) => {
    strictEqual(code, 1);
    match(String(stdout), words);
    match(String(stdout), /\nCorrect MIGRATE_DATABASE_URL and .* click by click\.\n$/);
    ok(!/hunter2|sb_secret_wrong/.test(`${String(stdout)}${String(stderr)}`));
    return true;
  });
const logsOf = (name: string) => run('docker', ['logs', nameOf(name)]);
const remove = () => run('docker', ['rm', '--force', '--volumes', ...all]);

await remove(); // of a run that was stopped
try {
  say('Everything starts at once, and nothing is set up');
  await Promise.all(['dealt-cards-api', 'dealt-cards-worker', 'dealt-cards'].map(start));
  await waitFor('/health of the API', async () => (await statusOf(`${api}/health`)) === 200);
  await waitFor('/health of the website', async () => (await statusOf(`${web}/health`)) === 200);
  strictEqual(await statusOf(`${api}/ready`), 503);
  strictEqual(await statusOf(web), 200);

  say('A person has typed something wrong');
  await refuses({ TEST_ACCOUNTS: '202 555 0101' }, /STOPPED\. TEST_ACCOUNTS: numbers of 11 digits/);
  await refuses({ SUPABASE_SECRET_KEY: 'hunter2', APP_ENV: 'staging' }, /- SUPABASE_SECRET_KEY: /);
  await refuses({ MIGRATE_DATABASE_URL: '' }, /STOPPED\. MIGRATE_DATABASE_URL: required/);
  await refuses(
    { DATABASE_URL: ownerUrl },
    /STOPPED\. DATABASE_URL: the user has to be app_service/,
  );
  await refuses(
    { MIGRATE_DATABASE_URL: ownerUrl.replace(':postgres@', ':hunter2@') },
    /STOPPED\. MIGRATE_DATABASE_URL: the password is not that of the database/,
  );
  const elsewhere = (url: string) => url.replace('127.0.0.1', 'nobody.invalid');
  await refuses(
    { MIGRATE_DATABASE_URL: elsewhere(ownerUrl), DATABASE_URL: elsewhere(appUrl) },
    /STOPPED\. MIGRATE_DATABASE_URL: there is no database at this address/,
  );

  say('The button, twice, and the first time the pooler lets nobody in');
  while (pooler.locks() === 0) await statusOf(`${api}/ready`); // somebody opens the app too early
  const first = await setUp();
  match(
    first,
    /lets nobody in yet\.[^]*It has a new one\.[^]*There are 2, and 2 of them are new\. Repaired: 0\.\nThere is a new test show, open now\.\nREADY\. /,
  );
  match(
    await setUp(),
    /It has it\.\nThe test world is there\.[^]*There are 2, and 0 of them are new\. Repaired: 0\.\nThe test show is there\.\nREADY\. /,
  );
  ok(!first.includes(password));

  say('A person has changed something, and it is wrong');
  await refuses(
    { SUPABASE_SECRET_KEY: 'sb_secret_wrong' },
    /STOPPED\. STORAGE_URL or SUPABASE_SECRET_KEY: /,
  );
  await refuses(
    { STORAGE_URL: 'http://127.0.0.1:1' },
    /STOPPED\. STORAGE_URL or SUPABASE_SECRET_KEY: /,
  );
  await refuses({ AUTH_URL: `${web}/nothing` }, /STOPPED\. AUTH_URL or AUTH_PUBLISHABLE_KEY: /);
  // The API runs since before, and nobody has started it again.
  await waitFor('/ready', async () => (await statusOf(`${api}/ready`)) === 200);

  say('The worker has waited, and a photo with the memory that we pay for');
  const isReady = async () => (await logsOf('dealt-cards-worker')).includes('worker ready"');
  await waitFor('the worker', isReady, 100);
  const seller = await addSeller(servers, api, 'render_check');
  const items = await Promise.all([addSlab(seller), addSlab(seller), addSlab(seller)]);
  for (const { itemId } of items) strictEqual((await openPhoto(seller, itemId)).length, 3);
  await waitFor('/status is fine', async () => (await statusOf(`${api}/status`)) === 200, 100);

  say('The test world of the team');
  doesNotMatch(await logsOf('dealt-cards-worker'), /The test world has no worker/);
  const beats = async () =>
    /"world":"testing"[^\n]*heartbeat/.test(await logsOf('dealt-cards-worker'));
  await waitFor('the worker of the test world', beats, 150);

  say('The website, and what a stranger sees');
  strictEqual(await statusOf(`${web}/cards`), 200);
  const home = await (await fetch(web)).text();
  match(home, /<a [^>]*href="\/waitlist"[^>]*>Join the waitlist<\/a>/);
  // Only the door for our own team is there. Whoever buys or sells has no sign-in on the website yet. The words are in the
  // page twice, because Next.js also sends them as data.
  match(home, /<a href="\/portal">Team sign in<\/a>/);
  doesNotMatch(home.replaceAll('Team sign in', ''), /Sign in|\/sign-up/i);
  strictEqual(await statusOf(`${web}/portal`), 200);
  match(await (await fetch(`${web}/robots.txt`)).text(), /User-agent/i);
  const states = await run('docker', [
    'inspect',
    '--format={{.State.OOMKilled}} {{.RestartCount}} {{.State.Running}}',
    ...all,
  ]);
  deepStrictEqual(
    states.trim().split('\n'),
    all.map(() => 'false 0 true'),
  );
  say(await run('docker', ['stats', '--no-stream', '--format={{.Name}} {{.MemUsage}}', ...all]));
  say('It would run at Render.');
} catch (error) {
  for (const name of all)
    say(`${name}\n${await run('docker', ['logs', '--tail=30', name]).catch(String)}`);
  throw error;
} finally {
  await remove();
  pooler.stop();
  await servers.stop();
}
