// Makes a backup, loses everything, and brings it back into a project that is new. `docker build -t card-show .` and
// `docker build -t card-show-backup backup` come first.
import { deepStrictEqual, doesNotMatch, match, ok, rejects, strictEqual } from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  addSeller,
  addSlab,
  FIRST_PORT,
  migrate,
  openPhoto,
  PREFIX,
  removeServices,
  run,
  runOnce,
  say,
  showLogs,
  type Servers,
  signIn,
  startServers,
  startService,
  waitFor,
} from './containers.ts';

const BACKUP_IMAGE = process.env['BACKUP_IMAGE'] ?? 'card-show-backup';
const API_PORT = `${FIRST_PORT + 8}`;
const api = `http://127.0.0.1:${API_PORT}`;
/** Other names for this machine. A database that is not local has to show a certificate, and it has one for the first. */
const [REMOTE, STRANGER] = ['db.example.invalid', 'stranger.example.invalid'];
const store = await mkdtemp(join(tmpdir(), 'backups-'));
await mkdir(join(store, 'backups'));
/** The place for the backups. As at many companies, whoever tries to make a bucket is refused. */
const PLACE = `${PREFIX}-place`;
const PLACE_PORT = `${FIRST_PORT + 9}`;
const asMe = `--user=${process.getuid?.()}`; // so that we may delete the folder at the end
const serve = `rclone serve s3 /store --addr=127.0.0.1:${PLACE_PORT} --auth-key=the_key,the_secret`;
await run('docker', ['rm', '--force', PLACE]); // of a run that was stopped
await run('docker', [
  'run',
  '--detach',
  '--network=host',
  `--name=${PLACE}`,
  `--volume=${store}:/store`,
  asMe,
  BACKUP_IMAGE,
  ...serve.split(' '),
]);

const [old, fresh] = [await startServers('old', 10), await startServers('new', 20)];

/**
 * Hears of each good backup, as the monitor would. By then nothing of it may be open in the database any more. It can
 * also stand in for a place for the backups that is not there: every path below /old or /new gets 503.
 */
const stillOpen: string[] = [];
const monitor = createServer(({ url = '' }, res) => {
  const open = `select count(*) from pg_stat_activity where application_name = 'psql' and state like 'idle in %'`;
  (url.startsWith('/old') ? old : fresh).query(open).then(
    (count) => {
      stillOpen.push(count);
      res.writeHead(['/old', '/new'].includes(url) ? 200 : 503).end();
    },
    () => res.destroy(),
  );
});
monitor.listen(0, '127.0.0.1');
await once(monitor, 'listening');
const monitorUrl = `http://127.0.0.1:${(monitor.address() as AddressInfo).port}`;

/** backup.sh or restore.sh, as in the RUNBOOK. */
function runBackup(servers: Servers, command: string[], change: Record<string, string> = {}) {
  const settings = {
    DATABASE_URL: servers.owner,
    STORAGE_S3_URL: `${servers.settings.STORAGE_URL}/s3`,
    STORAGE_S3_KEY_ID: 'local-development-only',
    STORAGE_S3_SECRET: 'local-development-only',
    BACKUP_TO: 'elsewhere:backups',
    RCLONE_CONFIG_ELSEWHERE_TYPE: 's3',
    RCLONE_CONFIG_ELSEWHERE_PROVIDER: 'Rclone',
    RCLONE_CONFIG_ELSEWHERE_USE_ALREADY_EXISTS: 'true', // so that this refusal is an error
    RCLONE_CONFIG_ELSEWHERE_ENDPOINT: `http://127.0.0.1:${PLACE_PORT}`,
    RCLONE_CONFIG_ELSEWHERE_ACCESS_KEY_ID: 'the_key',
    RCLONE_CONFIG_ELSEWHERE_SECRET_ACCESS_KEY: 'the_secret',
    BACKUP_PASSWORD: 'four words that nobody guesses',
    BACKUP_PING_URL: `${monitorUrl}/${servers === old ? 'old' : 'new'}`,
    ...change,
  };
  return run('docker', [
    'run',
    '--rm',
    '--network=host',
    ...[REMOTE, STRANGER].map((name) => `--add-host=${name}:127.0.0.1`),
    ...Object.entries(settings).map(([name, value]) => `--env=${name}=${value}`),
    BACKUP_IMAGE,
    ...command,
  ]);
}

/** For a server that is away, so that rclone does not try for minutes. */
const TRY_ONCE = { RCLONE_RETRIES: '1', RCLONE_LOW_LEVEL_RETRIES: '1' };

/** A line of shell that can reach the storage and the backups. */
const shell = (servers: Servers, line: string, change: Record<string, string> = {}) =>
  runBackup(servers, ['bash', '-c', `. ./settings.sh; ${line}`], change);

/** Every file in the place for the backups, with its size and its time. */
const everyBackup = () => shell(old, 'rclone lsf -R --files-only --format pst "$BACKUP_TO" | sort');

const givePassword = (servers: Servers, DATABASE_URL = servers.settings['DATABASE_URL'] ?? '') =>
  runBackup(servers, ['./app-password.sh'], { DATABASE_URL, MIGRATE_DATABASE_URL: servers.owner });

const prepareStorage = ({ settings }: Servers) =>
  runOnce(settings, 'node', 'apps/worker/scripts/prepare-storage.ts');

const runbook = await readFile(new URL('../docs/RUNBOOK.md', import.meta.url), 'utf8');
/** For when the migration ran too early. It has to stop where people are. */
const TAKE_TABLES_AWAY =
  /```sql\n\s*(do \$\$.*?drop schema.*?)```/s.exec(runbook)?.[1] ?? 'missing';
/** For when a restore broke off after the database: what comes first at "Accounts and tables". */
const GO_ON =
  /\*\*Accounts and tables:.*?card-show-backup (.*?)\n/s.exec(runbook)?.[1] ?? 'missing';

/** As it was before the restore, but the files stay. */
const EMPTY =
  'drop schema app, drizzle, pgboss cascade; truncate auth.users, auth.audit_log_entries cascade';

/** One line for each table of ours, and for the sign-ins and the photos. */
const EVERYTHING = `
  select (select count(*) from information_schema.tables where table_schema in ('app', 'pgboss', 'drizzle')) as tables,
    (select count(*) from auth.users) as users, (select count(*) from storage.objects) as files`;

/** An online sale that is paid, and whose seller had time until an hour ago. Without Stripe no route can make one. */
const saleOf = (itemId: string, saleId: string) => `
  with buyer as (
    insert into app.users (id, handle, display_name, age_confirmed, age_confirmed_at)
    values (gen_random_uuid(), 'the_buyer', 'Somebody', 18, now()) returning id
  ), address as (
    insert into app.addresses (id, user_id, name, line1, city, region, postal_code)
    select gen_random_uuid(), id, 'Somebody', '1 Main St', 'Dallas', 'TX', '75201' from buyer returning id, user_id
  ), item as (
    update app.items set sale_state = 'sold' where id = '${itemId}' returning id, seller_id
  ), offer as (
    insert into app.offers (id, item_id, seller_id, buyer_id, made_by, item_title, channel, status, amount_cents,
      shipping_paid_by, payment_method_ref, expires_at)
    select gen_random_uuid(), item.id, seller_id, user_id, 'buyer', 'A card', 'online', 'accepted', 5000, 'seller',
      'pm_x', now() from item, address returning id, item_id, seller_id, buyer_id
  )
  insert into app.sales (id, item_id, seller_id, buyer_id, offer_id, sold_by, channel, state, payment_state, price_cents,
    shipping_paid_by, processing_cents, app_fee_cents, due_at, sold_at, ship_to_id)
  select '${saleId}', item_id, offer.seller_id, buyer_id, offer.id, account.owner_user_id, 'online', 'sold', 'paid',
    5000, 'seller', 175, 25, now() - interval '1 hour', now() - interval '6 days', address.id
  from offer, address, app.seller_accounts account where account.id = offer.seller_id`;

/** People use the app during a backup, so a table that is read later has more in it. */
const WRITE_FOR_SECONDS = `do $$ begin for i in 1..1000 loop
  insert into app.audit_log (action, entity, entity_id) values ('test', 'test', gen_random_uuid());
  commit; perform pg_sleep(0.005); end loop; end $$`;

/** Stops a restore after all rows are there, and before the end. */
const BREAK_OFF = `
  create function public.break_off() returns event_trigger language plpgsql as
    'begin raise exception ''the connection is gone''; end';
  create event trigger break_off on ddl_command_end when tag in ('CREATE INDEX') execute function public.break_off()`;

/** The storage goes away once the database is filled. */
const NO_UPLOADS = `
  create function public.no_uploads() returns trigger language plpgsql as
    'begin raise exception ''the storage is gone''; end';
  create trigger no_uploads before insert on storage.objects execute function public.no_uploads()`;

const MAKE_CERTIFICATE = `cd $PGDATA && openssl req -new -x509 -nodes -days 2 -subj /CN=${REMOTE} \
  -addext subjectAltName=DNS:${REMOTE} -keyout server.key -out server.crt 2> /dev/null && cat server.crt`;

const DAY_MS = 86_400_000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY_MS).toISOString().slice(0, 10);

try {
  say('A marketplace with people, photos and a sale');
  await migrate(old);
  await run(process.execPath, ['packages/db/scripts/seed.ts'], {
    APP_ENV: 'local',
    DATABASE_URL: old.owner,
  });
  await givePassword(old);
  await prepareStorage(old);
  let service = await startService('api', { ...old.settings, API_PORT });
  let worker = await startService('worker', old.settings);
  const seller = await addSeller(old, api, 'restore_check');
  const [kept, deleted] = [await addSlab(seller), await addSlab(seller)];
  await openPhoto(seller, deleted.itemId);

  const begin = await runBackup(old, ['./backup.sh']);
  match(begin, /BACKUP_TO is for 127\.0\.0\.1:\d+ \S+ \S+ from now on\. Before: nobody\n/);
  const first = /backup (\S+):/.exec(begin)?.[1] ?? '';
  await seller.ask('DELETE', `/items/${deleted.itemId}`);
  await waitFor(
    'the photo is deleted',
    async () => (await old.query('select count(*) from storage.objects')) === '3',
  );
  await worker.stop();
  const saleId = randomUUID();
  await old.query(saleOf(kept.itemId, saleId));

  say('What is no backup');
  await rejects(runBackup(fresh, ['./restore.sh']), /has no bucket/);
  await prepareStorage(fresh);
  const [oldFiles, newFiles] = [old, fresh].map(({ settings }) => ({
    STORAGE_S3_URL: `${settings.STORAGE_URL}/s3`,
  }));
  const untouched = await everyBackup();
  const wrong: [Record<string, string>, RegExp][] = [
    [{ DATABASE_URL: 'postgres://postgres:postgres@127.0.0.1:1/app' }, /does not answer/],
    [{ DATABASE_URL: 'postgres://postgres:postgres@127.0.0.1:6543/app' }, /must have port 5432/],
    [{ DATABASE_URL: `${old.owner}?sslmode=disable` }, /must have port 5432/],
    [{ BACKUP_TO: '/proc/nowhere' }, /mkdir/],
    [{ BACKUP_TO: 'elsewhere:not-there' }, /BACKUP_TO does not answer/],
    [{ BACKUP_PASSWORD: 'guessed' }, /BACKUP_PASSWORD cannot open/],
    [{ ...newFiles }, /Nothing was saved, moved or deleted/],
  ];
  // Taken as they are, the first two would delete every backup.
  for (const KEEP_DAYS of ['0', '-1', '30d', 'forever'])
    wrong.push([{ KEEP_DAYS }, /must be a number of days/]);
  for (const [change, problem] of wrong) {
    await rejects(runBackup(old, ['./backup.sh'], change), problem);
  }
  // Only half of the settings are of the other project.
  await rejects(runBackup(old, ['./backup.sh', 'new-project'], newFiles), /two different projects/);
  await rejects(runBackup(fresh, ['./restore.sh'], oldFiles), /two different projects/);
  strictEqual(await everyBackup(), untouched);

  say('A database that is not local has to prove who it is');
  const askAway = (name: string, DATABASE_CA_CERT = '') =>
    shell(old, 'run -c "select 1"', {
      DATABASE_URL: old.owner.replace('127.0.0.1', name),
      DATABASE_CA_CERT,
    });
  await rejects(askAway(REMOTE), /does not support SSL/);
  const certificate = (await old.exec('bash', '-c', MAKE_CERTIFICATE))
    .trim()
    .replaceAll('\n', '\\n');
  await old.query('alter system set ssl = on');
  await old.query('select pg_reload_conf()');
  await waitFor('TLS', async () => (await old.query('show ssl')) === 'on');
  await rejects(askAway(REMOTE), /certificate verify failed/);
  await rejects(askAway(STRANGER, certificate), /does not match host name/);
  await askAway(REMOTE, certificate);

  say('A small picture is made again under the same name, as in D82');
  await shell(
    old,
    `small=$(rclone lsf photos:photos/photos/${kept.photoId} --include '*-thumbnail.webp')
    large=$(rclone lsf photos:photos/photos/${kept.photoId} --include '*-large.webp')
    rclone copyto "photos:photos/photos/${kept.photoId}/$large" "photos:photos/photos/${kept.photoId}/$small"`,
  );
  const pictures = await openPhoto(seller, kept.itemId);
  deepStrictEqual(pictures[1], pictures[0]);

  say('A second backup has the sale, and still the photo that somebody deleted');
  // The last database of 30 days ago is not 30 days old yet, so what was deleted on that day has to stay as well.
  const [stays, goes] = [daysAgo(30), daysAgo(31)];
  await shell(
    old,
    `for day in ${stays} ${goes}; do
      rclone copyto safe:db/${first}.dump safe:db/$day.dump
      rclone touch --no-create -t "$day"T23:59:59 safe:db/$day.dump
      rclone copyto safe:db/${first}.txt safe:deleted/$day/photos/one
    done
    for other in incoming/${randomUUID()} white/${kept.photoId}-1.jpg; do
      rclone copyto photos:photos/photos/${kept.photoId}/original photos:photos/$other
    done`,
  );
  let isBusy = true;
  const people = (async () => {
    while (isBusy) await old.query(WRITE_FOR_SECONDS);
  })();
  const second = /backup (\S+):/.exec(await runBackup(old, ['./backup.sh']))?.[1] ?? '';
  isBusy = false;
  await people;
  deepStrictEqual(stillOpen, ['0', '0']); // from the two good ones, and from no other
  // rclone can try for many minutes when the place for the backups is away. Nothing may be open meanwhile.
  stillOpen.length = 0;
  const away = { RCLONE_CONFIG_ELSEWHERE_ENDPOINT: `${monitorUrl}/old`, ...TRY_ONCE };
  await rejects(runBackup(old, ['./backup.sh'], away), /BACKUP_TO does not answer/);
  ok(stillOpen.length > 0);
  ok(stillOpen.every((count) => count === '0'));
  const list = (what: string) => shell(old, `rclone lsf -R --files-only safe:${what} | sort`);
  strictEqual(
    await list('db --include "*.dump"'),
    [stays, first, second].map((name) => `${name}.dump\n`).join(''),
  );
  match(await list('photos'), new RegExp(`^(photos/${kept.photoId}/.*\\n){3}$`));
  match(
    await list('deleted'),
    new RegExp(
      `^${stays}/photos/one\\n(\\S+/photos/(${deleted.photoId}|${kept.photoId}(?=/\\S+-thumbnail))/.*\\n){4}$`,
    ),
  );
  const tables = await shell(
    old,
    `rclone copy safe:db/${second}.dump $work; pg_restore -l $work/*.dump`,
  );
  match(tables, / TABLE DATA auth users /);
  doesNotMatch(tables, / TABLE DATA auth \w*(sessions|tokens|challenges|flow_state|amr_claims) /);
  await service.stop();
  await old.stop();

  say('What must not happen to the new project');
  const isEmpty = async () => strictEqual(await fresh.query(EVERYTHING), '0|0|0');
  await rejects(runBackup(fresh, ['./restore.sh'], { BACKUP_PASSWORD: 'guessed' }), /no such/);
  await rejects(
    runBackup(fresh, ['./restore.sh', first], { BACKUP_PASSWORD: 'guessed' }),
    /no such/,
  );
  // Of these two only the database is there, or only its numbers.
  await shell(fresh, `rclone copyto safe:db/${first}.txt safe:db/half.txt`);
  for (const half of [stays, 'half']) {
    await rejects(runBackup(fresh, ['./restore.sh', half]), /no such backup/);
  }
  // It would be the newest one, and the restore would take it.
  await rejects(runBackup(fresh, ['./backup.sh']), /none of our tables/);
  // What a migration leaves that broke off at once, and what a whole one makes.
  await fresh.query('create schema drizzle');
  await rejects(runBackup(fresh, ['./restore.sh']), /not empty\. It has tables \(drizzle\)/);
  await fresh.query(TAKE_TABLES_AWAY);
  await migrate(fresh);
  await rejects(
    runBackup(fresh, ['./restore.sh']),
    /not empty\. It has tables \(app, drizzle, pgboss\)/,
  );
  await fresh.query(TAKE_TABLES_AWAY);
  await isEmpty();
  await fresh.query(BREAK_OFF);
  await rejects(runBackup(fresh, ['./restore.sh']), /the connection is gone/);
  await fresh.query('drop event trigger break_off');
  await isEmpty();

  say('The restore');
  const report = await runBackup(fresh, ['./restore.sh']);
  say(report);
  match(report, /photos that are missing: 0 of 3/);
  const before = await fresh.query(EVERYTHING);
  const used = /not empty\. It has accounts \(1\) and tables \(app, drizzle, pgboss\)/;
  await rejects(runBackup(fresh, ['./restore.sh']), used);
  await rejects(runBackup(fresh, ['./restore.sh', first]), used);
  await rejects(fresh.query(TAKE_TABLES_AWAY), /People use this project/);
  strictEqual(await fresh.query(EVERYTHING), before);
  await rejects(runOnce(fresh.settings, 'node', 'apps/worker/src/main.ts')); // it has no rights yet

  await migrate(fresh);
  await fresh.query('alter role app_service connection limit 0');
  await rejects(givePassword(fresh), /app_service cannot sign in/);
  await fresh.query('alter role app_service connection limit -1');
  await fresh.query(`alter system set log_statement = 'ddl'`); // as at Supabase
  await fresh.query('select pg_reload_conf()');
  await rejects(givePassword(fresh, fresh.owner), /must be that of the API and the worker/);
  await rejects(givePassword(fresh, old.settings.DATABASE_URL), /must be the same address/);
  await givePassword(fresh);
  service = await startService('api', { ...fresh.settings, API_PORT });
  strictEqual((await fetch(`${api}/ready`)).status, 200);
  worker = await startService('worker', fresh.settings);
  const again = await signIn(fresh, api, seller.login);
  deepStrictEqual(await openPhoto(again, kept.itemId), pictures);

  say('The clock of the sales runs, and takes nothing from anybody');
  const clock = `select count(*) from pgboss.job where name = 'sales.advance' and completed_on > now() - interval '1 minute'`;
  await waitFor('the clock', async () => Number(await fresh.query(clock)) > 0, 100);
  await waitFor('/status is fine', async () => (await fetch(`${api}/status`)).ok, 100);
  strictEqual(
    await fresh.query(
      `select state, payment_state, due_at > now() + interval '71 hours' from app.sales where id = '${saleId}'`,
    ),
    'sold|paid|t',
  );

  say('A new password for the app');
  const DATABASE_URL = fresh.settings.DATABASE_URL.replace(':app_service@', ':No%23body%25knows@');
  await givePassword(fresh, DATABASE_URL);
  // Whoever is connected with the old one is thrown out, and cannot come back.
  await waitFor('they are out', async () => (await fetch(`${api}/ready`)).status === 503);
  await service.stop();
  await worker.stop();
  service = await startService('api', { ...fresh.settings, DATABASE_URL, API_PORT });
  worker = await startService('worker', { ...fresh.settings, DATABASE_URL });
  strictEqual((await fetch(`${api}/ready`)).status, 200);
  const log = await run('docker', ['logs', `${PREFIX}-new-postgres-1`]);
  strictEqual(log.match(/ PASSWORD 'SCRAM-SHA-256\$/g)?.length, 2);
  doesNotMatch(log, /PASSWORD '(?!SCRAM)|No#body/i);

  say('A backup of the restored project, before a person has said that it is the real one');
  const kept30Days = await everyBackup();
  // With one day, there would be something to delete.
  await rejects(
    runBackup(fresh, ['./backup.sh'], { KEEP_DAYS: '1' }),
    /BACKUP_TO is for \S+ \S+ \S+, and these settings are of /,
  );
  strictEqual(await everyBackup(), kept30Days);

  say('Two projects that begin in the same place at the same time');
  // The second one is the same under another name.
  const race = { BACKUP_TO: 'elsewhere:backups/race' };
  const other = newFiles?.STORAGE_S3_URL.replace('127.0.0.1', 'localhost') ?? '';
  const ends = await Promise.allSettled([
    runBackup(fresh, ['./backup.sh'], race),
    runBackup(fresh, ['./backup.sh'], { ...race, STORAGE_S3_URL: other }),
  ]);
  ok(ends.some(({ status }) => status === 'rejected'));

  say('A backup of the restored project, once a person has said that it is the real one');
  const takeOver = () => runBackup(fresh, ['./backup.sh', 'new-project']);
  match(await takeOver(), /from now on\. Before: 127\..*\n.* backup \S+: /);
  await rejects(takeOver(), /for this project already/); // it cannot stay in a schedule
  // Two at once: neither takes the name of the other.
  const files = async () => (await list('db')).split('\n').length;
  const filesBefore = await files();
  await Promise.all([runBackup(fresh, ['./backup.sh']), runBackup(fresh, ['./backup.sh'])]);
  strictEqual(await files(), filesBefore + 4);

  say('A mark that was only half changed, one that nobody can read, and none at all');
  await shell(fresh, 'rclone touch "safe:project/another one"');
  await rejects(runBackup(fresh, ['./backup.sh']), /BACKUP_TO is for .* and another one, and/);
  await takeOver();
  await shell(fresh, 'rclone purge "$BACKUP_TO"', race);
  await shell(
    fresh,
    `name=$(rclone cryptdecode --reverse safe: project | cut -f 2) # as it is there, encrypted
    rclone touch "$BACKUP_TO/\${name// /}/a name that nobody can read"`,
  );
  await rejects(runBackup(fresh, ['./backup.sh']), /its mark cannot be read/);
  await shell(fresh, 'rclone purge safe:project');
  match(await runBackup(fresh, ['./backup.sh']), /Before: a project that it did not name\n/);

  say('A backup that stops at the photos has the whole database');
  const late = await addSlab(again);
  await openPhoto(again, late.itemId);
  const heard = stillOpen.length;
  await rejects(runBackup(fresh, ['./backup.sh'], { STORAGE_S3_SECRET: 'guessed' }), /Signature/);
  strictEqual(stillOpen.length, heard);

  await service.stop();
  await worker.stop();
  const third = await startServers('new', 20);
  await prepareStorage(third);
  match(await runBackup(third, ['./restore.sh']), /photos that are missing: 3 of 6/);
  // It has the address of the project before, and is another one.
  await rejects(runBackup(third, ['./backup.sh']), /Nothing was saved, moved or deleted/);

  say('The older backup, into another new project');
  await third.query(EMPTY);
  await shell(third, 'rclone delete photos:photos/photos');
  await third.query(NO_UPLOADS);
  await rejects(runBackup(third, ['./restore.sh', first], TRY_ONCE), {
    stdout: /copying the photos/,
  });
  await third.query('drop function public.no_uploads cascade');
  await rejects(runBackup(third, ['./restore.sh', first]), used);
  ok((await runBackup(third, GO_ON.split(' '))).includes('photos that are missing: 0 of 6'));
  await shell(third, 'rclone delete photos:photos/photos --include "*-large.webp"');
  strictEqual(await third.query('select count(*) from storage.objects'), '4');
  ok(
    (await runBackup(third, ['./restore.sh', 'photos'])).includes(
      'photos that are missing: 0 of 6',
    ),
  );

  say('One that lost a row on its way');
  await third.query(EMPTY);
  await shell(
    third,
    `rclone cat safe:db/${first}.txt | sed '1s/$/0/' | rclone rcat safe:db/short.txt
    rclone copyto safe:db/${first}.dump safe:db/short.dump`,
  );
  await rejects(runBackup(third, ['./restore.sh', 'short']), /numbers are different/);
  say('The backup works.');
} catch (error) {
  await showLogs();
  throw error;
} finally {
  monitor.close();
  await run('docker', ['rm', '--force', PLACE]);
  await removeServices();
  await old.stop();
  await fresh.stop();
  await rm(store, { recursive: true });
}
