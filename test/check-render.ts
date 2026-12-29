// Tries our images with the settings of render.yaml, in the order in which a person does it (docs/RENDER.md). The last part
// of `npm run image:check`. Here are the servers of compose.yaml in place of Supabase, and no proxy.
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
import { readServices } from './render.ts';

const APP_IMAGE = process.env['APP_IMAGE'] ?? 'card-show';
const WEB_IMAGE = process.env['WEB_IMAGE'] ?? 'card-show-web';
const [API_PORT, WEB_PORT] = [`${FIRST_PORT + 38}`, `${FIRST_PORT + 39}`];
const api = `http://127.0.0.1:${API_PORT}`;
const web = `http://127.0.0.1:${WEB_PORT}`;
const nameOf = (service: string) => `${PREFIX}-render-${service}`;
const all = ['dealt-cards', 'dealt-cards-api', 'dealt-cards-worker'].map(nameOf);
const statusOf = async (url: string) => (await fetch(url)).status;

const servers = await startServers('render', 30);
/** The password of the app is new, and only the owner can sign in. */
const password = randomBytes(16).toString('hex');
const appUrl = servers.owner.replace('postgres:postgres@', `app_service:${password}@`);
const services = readServices(
  {
    DATABASE_URL: appUrl,
    MIGRATE_DATABASE_URL: servers.owner,
    AUTH_URL: servers.settings.AUTH_URL,
    AUTH_PUBLISHABLE_KEY: 'sb_publishable_1',
    STORAGE_URL: servers.settings.STORAGE_URL,
    SUPABASE_SECRET_KEY: '', // that of the local server
    SUPPORT_EMAIL: 'help@example.com',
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
const logsOf = (name: string) => run('docker', ['logs', nameOf(name)]);
const remove = () => run('docker', ['rm', '--force', '--volumes', ...all]);

await remove(); // of a run that was stopped
try {
  say('Everything starts at once, and nothing is set up');
  await Promise.all([start('dealt-cards-api'), start('dealt-cards')]);
  await waitFor('/health of the API', async () => (await statusOf(`${api}/health`)) === 200);
  await waitFor('/health of the website', async () => (await statusOf(`${web}/health`)) === 200);
  strictEqual(await statusOf(`${api}/ready`), 503);
  strictEqual(await statusOf(web), 200);

  say('A person has typed something wrong');
  const wrong: [Settings, RegExp][] = [
    [{ TEST_ACCOUNTS: '202 555 0101' }, /STOPPED\. TEST_ACCOUNTS: phone numbers such as/],
    [{ MIGRATE_DATABASE_URL: '' }, /STOPPED\. MIGRATE_DATABASE_URL: required/],
    [{ DATABASE_URL: servers.owner }, /STOPPED\. DATABASE_URL: the user has to be app_service/],
    [
      { MIGRATE_DATABASE_URL: servers.owner.replace(':postgres@', ':hunter2@') },
      /STOPPED\. MIGRATE_DATABASE_URL: the password is not that of the database/,
    ],
    [
      {
        MIGRATE_DATABASE_URL: servers.owner.replace('127.0.0.1', 'nobody.invalid'),
        DATABASE_URL: appUrl.replace('127.0.0.1', 'nobody.invalid'),
      },
      /STOPPED\. MIGRATE_DATABASE_URL: there is no database at this address/,
    ],
  ];
  for (const [change, words] of wrong) {
    await rejects(setUp(change), ({ code, stdout, stderr }: Record<string, unknown>) => {
      strictEqual(code, 1);
      match(String(stdout), words);
      ok(!`${String(stdout)}${String(stderr)}`.includes('hunter2'));
      return true;
    });
  }

  say('The button, twice');
  const first = await setUp();
  match(first, /It has a new one\.[^]*: 2, and 2 of them are new\. Repaired: 0\.\nREADY\. /);
  match(await setUp(), /It has it\.[^]*: 2, and 0 of them are new\. Repaired: 0\.\nREADY\. /);
  ok(!first.includes(password));
  // The API runs since before, and nobody has started it again.
  await waitFor('/ready', async () => (await statusOf(`${api}/ready`)) === 200);

  say('A photo, with the memory that we pay for');
  await start('dealt-cards-worker');
  await waitFor('the worker', async () => (await logsOf('dealt-cards-worker')).includes('ready"'));
  const seller = await addSeller(servers, api, 'render_check');
  const items = await Promise.all([addSlab(seller), addSlab(seller), addSlab(seller)]);
  for (const { itemId } of items) strictEqual((await openPhoto(seller, itemId)).length, 3);
  await waitFor('/status is fine', async () => (await statusOf(`${api}/status`)) === 200, 100);

  say('The website, and what a stranger sees');
  strictEqual(await statusOf(`${web}/cards`), 200);
  const home = await (await fetch(web)).text();
  match(home, /<a [^>]*href="\/sign-in"[^>]*>Sign in<\/a>/);
  doesNotMatch(home, /Coming soon|waitlist|\/sign-up/i);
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
  await servers.stop();
}
