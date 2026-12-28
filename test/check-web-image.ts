// Tries the image of the web app as a host runs it. `docker build -f apps/web/Dockerfile -t card-show-web .` comes first.
// The second half of `npm run image:check`. It needs no other server: the app has to open when the API is away.
import { match, ok, rejects, strictEqual } from 'node:assert/strict';

import {
  asOptions,
  FIRST_PORT,
  LOCKED_DOWN,
  PREFIX,
  run,
  say,
  type Settings,
  waitFor,
} from './containers.ts';

const IMAGE = process.env['WEB_IMAGE'] ?? 'card-show-web';
const NAME = `${PREFIX}-web`;
const PORT = FIRST_PORT + 9;
const url = `http://127.0.0.1:${PORT}`;
const get = (path: string) => fetch(url + path);
/** As in docs/RUNBOOK.md. */
const options = [...LOCKED_DOWN, '--memory=512m'];

const production = {
  APP_ENV: 'production',
  API_URL: 'https://app.example.com',
  AUTH_URL: 'https://project.supabase.invalid/auth/v1',
  AUTH_PUBLISHABLE_KEY: 'sb_publishable_1',
  STORAGE_URL: 'https://project.supabase.invalid/storage/v1',
  SENTRY_DSN: 'https://key@sentry.example.com/1',
  SUPPORT_EMAIL: 'help@example.com',
  APP_NAME: 'Some Name',
  PORT: `${PORT}`,
};
const runOnce = (settings: Settings, ...command: string[]) =>
  run('docker', ['run', '--rm', ...options, ...asOptions(settings), IMAGE, ...command]);
const remove = () => run('docker', ['rm', '--force', '--volumes', NAME]);

say('What is in the image of the web app');
const unwanted = ['.env*', '.git', 'test', '*.ts', '*.tsx', '@app', 'sharp'];
const names = unwanted.flatMap((name) => ['-o', '-name', name]);
// Next itself brings folders with these names.
const ours = ['find', '/app', '-path', '/app/node_modules/next', '-prune', '-false', ...names];
strictEqual(await runOnce({}, ...ours), '');
strictEqual(await runOnce({}, 'ls', '/usr/local/bin'), 'docker-entrypoint.sh\nnode\nnodejs\n');
strictEqual((await runOnce({}, 'id', '-u')).trim(), '1000');

await remove(); // of a run that was stopped
try {
  say('Production settings, and nobody else is there');
  await run('docker', [
    'run',
    '--detach',
    `--name=${NAME}`,
    ...options,
    ...asOptions(production),
    IMAGE,
  ]);
  await waitFor('/health answers', async () => (await get('/health')).ok);
  const page = await get('/cards');
  strictEqual(page.status, 200);
  match(page.headers.get('content-security-policy') ?? '', /upgrade-insecure-requests/);
  match(await page.text(), /<title>Some Name<\/title>/);
  strictEqual(
    ((await (await get('/manifest.webmanifest')).json()) as { name: string }).name,
    'Some Name',
  );

  say('Everything that a phone keeps is there');
  const files = (await (await get('/sw.js')).text()).match(/\/_next\/static\/[^"]+/g) ?? [];
  ok(files.length > 10);
  for (const path of [...files, '/shell', '/icons/icon-192.png', '/robots.txt']) {
    strictEqual((await get(path)).status, 200, path);
  }

  say('A signal does not open the debugger, and it stops at once');
  const knock = `process.kill(1, 'SIGUSR1'); setTimeout(() => {}, 500)`;
  await run('docker', ['exec', NAME, 'node', '-e', knock]);
  await rejects(fetch('http://127.0.0.1:9229/json'));
  const logs = await run('docker', ['logs', NAME]);
  ok(!/error|EROFS|warn/i.test(logs), logs);
  const start = Date.now();
  await run('docker', ['stop', '--timeout=10', NAME]);
  ok(Date.now() - start < 5_000);
  // Next ends with the number of the signal and not with 0.
  match(await run('docker', ['inspect', '--format={{.State.ExitCode}}', NAME]), /^(0|143)\s*$/);

  say('Wrong settings');
  const { APP_NAME: _name, PORT: _port, ...needed } = production;
  const wrong: Settings[] = [
    ...Object.keys(needed).map((name) => ({ [name]: '' })),
    { API_URL: 'http://app.example.com' },
    { AUTH_PUBLISHABLE_KEY: 'sb_secret_hunter2' },
    { STRIPE_PUBLISHABLE_KEY: 'pk_test_hunter2' },
    { DATABASE_URL: 'postgres://app_service:hunter2@db.example.invalid:5432/app' },
    { SUPABASE_SECRET_KEY: 'sb_secret_hunter2' },
    { STRIPE_SECRET_KEY: 'sk_test_hunter2' },
    { PUSH_PRIVATE_KEY: 'hunter2' },
  ];
  interface Ended {
    code: number;
    stdout: string;
    stderr: string;
  }
  await Promise.all(
    wrong.map((change, index) =>
      // Next takes its port first and then looks at the settings.
      rejects(
        runOnce({ ...production, PORT: `${PORT + 1 + index}`, ...change }),
        ({ code, stdout, stderr }: Ended) => {
          strictEqual(code, 1);
          match(stderr, new RegExp(`- ${Object.keys(change)[0]}: `));
          ok(!(stdout + stderr).includes('hunter2'));
          return true;
        },
      ),
    ),
  );
  say('The image of the web app works.');
} catch (error) {
  say(await run('docker', ['logs', '--tail=30', NAME]).catch(() => 'not running'));
  throw error;
} finally {
  await remove();
}
