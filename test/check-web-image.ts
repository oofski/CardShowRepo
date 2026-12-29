// Tries the image of the web app as a host runs it. `docker build -f apps/web/Dockerfile -t card-show-web .` comes first.
// The second half of `npm run image:check`. It needs no other server: the app has to open when the API is away.
import { match, ok, rejects, strictEqual } from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';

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
  APP_URL: 'https://app.example.com',
  APP_NAME: 'Some Name',
  PORT: `${PORT}`,
};
const runOnce = (settings: Settings, ...command: string[]) =>
  run('docker', ['run', '--rm', ...options, ...asOptions(settings), IMAGE, ...command]);
const remove = () => run('docker', ['rm', '--force', '--volumes', NAME]);

say('What is in the image of the web app');
const unwanted = ['.env*', '.git', 'test', '*.ts', '*.tsx', '@app', 'sharp', 'LAW.md'];
const names = unwanted.flatMap((name) => ['-o', '-name', name]);
// Next itself brings folders with these names.
const ours = ['find', '/app', '-path', '/app/node_modules/next', '-prune', '-false', ...names];
strictEqual(await runOnce({}, ...ours), '');
strictEqual(await runOnce({}, 'ls', '/usr/local/bin'), 'docker-entrypoint.sh\nnode\nnodejs\n');
strictEqual((await runOnce({}, 'id', '-u')).trim(), '1000');
match(await runOnce({}, 'ls', 'apps/web/legal'), /^README\.md$/m); // and the texts of the lawyer next to it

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
  // A host that uses a connection again in the moment in which we close it has no answer for somebody.
  strictEqual(page.headers.get('keep-alive'), 'timeout=72');
  match(page.headers.get('content-security-policy') ?? '', /upgrade-insecure-requests/);
  match(await page.text(), /<title>Some Name<\/title>/);
  strictEqual(
    ((await (await get('/manifest.webmanifest')).json()) as { name: string }).name,
    'Some Name',
  );
  const website = await get('/');
  strictEqual(website.status, 200);
  match(await website.text(), /<link rel="canonical" href="https:\/\/app\.example\.com"\/>/);

  say('Everything that a phone keeps is there, and the pictures of the website');
  const files = (await (await get('/sw.js')).text()).match(/\/_next\/static\/[^"]+/g) ?? [];
  ok(files.length > 10);
  for (const path of [
    ...files,
    '/shell',
    '/icons/icon-192.png',
    '/robots.txt',
    '/site/preview.jpg',
    '/site/slab-640.avif',
  ]) {
    strictEqual((await get(path)).status, 200, path);
  }

  say('A signal does not open the debugger, and nothing went wrong until now');
  const knock = `process.kill(1, 'SIGUSR1'); setTimeout(() => {}, 500)`;
  await run('docker', ['exec', NAME, 'node', '-e', knock]);
  await rejects(fetch('http://127.0.0.1:9229/json'));
  const logs = await run('docker', ['logs', NAME]);
  ok(!/error|EROFS|warn/i.test(logs), logs);

  say(
    '200 phones that open the app at once, and strangers who send a lot, do not use up its memory',
  );
  const crowd = Array.from({ length: 4_000 }, async (_, n) => {
    const answer = await get(files[n % 20] ?? '');
    await answer.arrayBuffer();
    return answer.status;
  });
  ok((await Promise.all(crowd)).every((status) => status === 200));
  const strangers = Array.from({ length: 60 }, () => {
    const stranger = connect(PORT, '127.0.0.1').on('error', () => {});
    stranger.write('POST /waitlist HTTP/1.1\r\nhost: a\r\ncontent-length: 90000000\r\n\r\n');
    stranger.write(Buffer.alloc(9_500_000)); // and it never ends
    return stranger;
  });
  await waitFor('all of it has arrived', async () =>
    strangers.every(({ writableLength }) => writableLength === 0),
  );
  strictEqual((await get('/cards')).status, 200);
  for (const stranger of strangers) stranger.destroy();

  say('It stops at once, also while it answers somebody who keeps the connection');
  const last = Promise.allSettled(Array.from({ length: 50 }, () => get('/')));
  await setTimeout(20);
  const start = Date.now();
  await run('docker', ['stop', '--timeout=10', NAME]);
  ok(Date.now() - start < 5_000);
  await last;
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

  say('A text of the lawyer that is not finished');
  const folder = await mkdtemp(join(tmpdir(), 'legal-'));
  await chmod(folder, 0o755); // the user in the container is another one
  await mkdir(join(folder, 'terms'));
  await writeFile(join(folder, 'terms/2027-03-01.md'), 'hunter2');
  const mount = `--volume=${folder}:/app/apps/web/legal:ro`;
  await rejects(
    run('docker', ['run', '--rm', ...options, mount, ...asOptions(production), IMAGE]),
    ({ code, stderr }: Ended) => {
      strictEqual(code, 1);
      match(stderr, /- legal\/terms\/2027-03-01\.md: the first line/);
      ok(!stderr.includes('hunter2'));
      return true;
    },
  );
  await rm(folder, { recursive: true });
  say('The image of the web app works.');
} catch (error) {
  say(await run('docker', ['logs', '--tail=30', NAME]).catch(() => 'not running'));
  throw error;
} finally {
  await remove();
}
