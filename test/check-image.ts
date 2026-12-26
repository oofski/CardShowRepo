// Tries our image as a host runs it. `docker build -t card-show .` comes first. `npm run image:check`.
import { deepStrictEqual, ok, rejects, strictEqual } from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';

import {
  addSeller,
  addSlab,
  FIRST_PORT,
  migrate,
  openPhoto,
  removeServices,
  run,
  runOnce,
  say,
  showLogs,
  startServers,
  startService,
  waitFor,
} from './containers.ts';

const API_PORT = FIRST_PORT + 8;
const api = `http://127.0.0.1:${API_PORT}`;
const get = async (path: string) => {
  const response = await fetch(api + path);
  return [response.status, await response.json()] as const;
};

/** Takes the error reports, as Sentry would. */
const reports: string[] = [];
const sentry = createServer((req, res) => {
  let body = '';
  req.on('data', (part: Buffer) => (body += part.toString()));
  req.on('end', () => {
    reports.push(body);
    res.end('{}');
  });
});
sentry.listen(0, '127.0.0.1');
await once(sentry, 'listening');
const SENTRY_DSN = `http://key@127.0.0.1:${(sentry.address() as AddressInfo).port}/1`;

say('What is in the image');
const unwanted = ['.env*', '.git', 'test', 'testing*'].flatMap((name) => ['-o', '-name', name]);
const ours = ['find', '/app', '-name', 'node_modules', '-prune', '-false', ...unwanted];
strictEqual(await runOnce({}, ...ours), '');
const tools = ['docker-entrypoint.sh', 'node', 'nodejs']; // no npm
strictEqual(await runOnce({}, 'ls', '/usr/local/bin'), `${tools.join('\n')}\n`);
strictEqual((await runOnce({}, 'id', '-u')).trim(), '1000');

const servers = await startServers('image', 0);
const settings = { ...servers.settings, API_PORT: `${API_PORT}`, SENTRY_DSN };
try {
  say('Before the migration');
  await servers.query(`create role app_service login password 'app_service'`);
  const early = await startService('api', settings);
  deepStrictEqual(await get('/ready'), [503, { status: 'not_ready', reason: 'migration' }]);
  await rejects(runOnce(settings, 'node', 'apps/worker/src/main.ts'), { code: 1 });
  await migrate(servers);
  deepStrictEqual(await get('/ready'), [200, { status: 'ready' }]);
  deepStrictEqual(await get('/status'), [503, { database: 'ok', worker: 'late', jobs: 'ok' }]);
  await runOnce(settings, 'node', 'apps/worker/scripts/prepare-storage.ts');

  say('A photo, with the lock');
  const worker = await startService('worker', settings);
  ok((await worker.logs()).includes('the photo process is locked in'));
  const seller = await addSeller(servers, api, 'image_check');
  const pictures = await openPhoto(seller, (await addSlab(seller)).itemId);
  strictEqual(pictures.length, 3);
  await waitFor('/status is fine', async () => (await get('/status'))[0] === 200, 100);

  say('A signal does not open the debugger');
  const knock = `process.kill(1, 'SIGUSR1'); setTimeout(() => {}, 500)`;
  for (const { name } of [early, worker]) await run('docker', ['exec', name, 'node', '-e', knock]);
  await rejects(fetch('http://127.0.0.1:9229/json'));

  say('Stops with a request and photos under way');
  const underWay = [await addSlab(seller), await addSlab(seller), await addSlab(seller)];
  const slow = request(`${api}/v1/items`, { method: 'POST', headers: seller.headers });
  const answer = once(slow, 'response') as Promise<[{ statusCode: number }]>;
  slow.write('{"card": {"sport": "golf", "brand": "Topps", "year": "2001", ');
  const stopping = Promise.all([early.stop(), worker.stop()]);
  await waitFor('no new requests', async () =>
    fetch(`${api}/health`).then(
      () => false,
      () => true,
    ),
  );
  slow.end('"setName": "Golf", "cardNumber": "2", "player": "Somebody"}}');
  strictEqual((await answer)[0].statusCode, 201);
  for (const { exitCode, seconds } of await stopping) {
    strictEqual(exitCode, 0);
    ok(seconds < 10);
    say(`  stopped in ${seconds} s`);
  }

  say('Without the lock: the same pictures, and one report');
  const again = await startService('api', settings);
  reports.length = 0;
  const profile = fileURLToPath(new URL('./no-landlock.json', import.meta.url));
  const open = await startService('worker', settings, [`--security-opt=seccomp=${profile}`]);
  for (const { itemId } of [...underWay, await addSlab(seller)]) {
    deepStrictEqual(await openPhoto(seller, itemId), pictures);
  }
  strictEqual((await again.stop()).exitCode, 0);
  strictEqual((await open.stop()).exitCode, 0); // sends the reports that wait
  strictEqual(reports.filter((report) => report.includes('PhotoProcessNotLocked')).length, 1);

  say('Production settings');
  const production = {
    APP_ENV: 'production',
    PAYMENTS: 'off',
    DATABASE_URL: settings.DATABASE_URL,
    SENTRY_DSN,
    AUTH_URL: 'https://project.supabase.invalid/auth/v1',
    AUTH_PUBLISHABLE_KEY: 'sb_publishable_1',
    STORAGE_URL: 'https://project.supabase.invalid/storage/v1',
    SUPABASE_SECRET_KEY: 'sb_secret_1',
    CLIENT_ADDRESS: 'forwarded:uniquelocal',
    APP_URL: 'https://app.example.com',
  };
  for (const app of ['api', 'worker'] as const) {
    const service = await startService(app, { ...production, API_PORT: `${API_PORT}` });
    if (app === 'api') deepStrictEqual(await get('/ready'), [200, { status: 'ready' }]);
    strictEqual((await service.stop()).exitCode, 0);
    const wrong = [
      ...Object.keys(production).map((name) => ({ [name]: '' })),
      { PAYMENTS: 'on' },
      { STRIPE_SECRET_KEY: 'sk_test_1' },
      { DATABASE_URL: 'postgres://app_service:x@db.example.invalid:6543/app' },
    ];
    await Promise.all(
      wrong.map((change) =>
        rejects(
          runOnce({ ...production, ...change }, 'node', `apps/${app}/src/main.ts`),
          new RegExp(`- ${Object.keys(change)[0]}: `),
        ),
      ),
    );
  }
  say('The image works.');
} catch (error) {
  await showLogs();
  throw error;
} finally {
  sentry.close();
  await removeServices();
  await servers.stop();
}
