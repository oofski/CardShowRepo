// Makes a backup, loses everything, and brings it back into a project that is new. `docker build -t card-show .` and
// `docker build -t card-show-backup backup` come first.
import { deepStrictEqual, match, ok, rejects, strictEqual } from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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
  type Servers,
  signIn,
  startServers,
  startService,
  waitFor,
} from './containers.ts';

const BACKUP_IMAGE = process.env['BACKUP_IMAGE'] ?? 'card-show-backup';
const API_PORT = `${FIRST_PORT + 8}`;
const api = `http://127.0.0.1:${API_PORT}`;
const store = await mkdtemp(join(tmpdir(), 'backups-'));

/** backup.sh or restore.sh, as in the RUNBOOK. */
function runBackup(servers: Servers, command: string[], change: Record<string, string> = {}) {
  const settings = {
    DATABASE_URL: servers.owner,
    STORAGE_S3_URL: `${servers.settings.STORAGE_URL}/s3`,
    STORAGE_S3_KEY_ID: 'local-development-only',
    STORAGE_S3_SECRET: 'local-development-only',
    BACKUP_TO: '/store',
    BACKUP_PASSWORD: 'four words that nobody guesses',
    ...change,
  };
  return run('docker', [
    'run',
    '--rm',
    '--network=host',
    `--user=${process.getuid?.()}`, // so that we may delete the folder at the end
    `--volume=${store}:/store`,
    ...Object.entries(settings).map(([name, value]) => `--env=${name}=${value}`),
    BACKUP_IMAGE,
    ...command,
  ]);
}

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

const [old, fresh] = [await startServers('old', 10), await startServers('new', 20)];
try {
  say('A marketplace with people, photos and a sale');
  await migrate(old);
  await run(process.execPath, ['packages/db/scripts/seed.ts'], {
    APP_ENV: 'local',
    DATABASE_URL: old.owner,
  });
  await old.query(`alter role app_service login password 'app_service'`);
  await runOnce(old.settings, 'node', 'apps/worker/scripts/prepare-storage.ts');
  let service = await startService('api', { ...old.settings, API_PORT });
  let worker = await startService('worker', old.settings);
  const seller = await addSeller(old, api, 'restore_check');
  const [kept, deleted] = [await addSlab(seller), await addSlab(seller)];
  const pictures = await openPhoto(seller, kept.itemId);
  await openPhoto(seller, deleted.itemId);

  const first = /backup (\S+):/.exec(await runBackup(old, ['./backup.sh']))?.[1] ?? '';
  await seller.ask('DELETE', `/items/${deleted.itemId}`);
  await waitFor(
    'the photo is deleted',
    async () => (await old.query('select count(*) from storage.objects')) === '3',
  );
  await worker.stop();
  const saleId = randomUUID();
  await old.query(saleOf(kept.itemId, saleId));

  say('A second backup has the sale, and still the photo that somebody deleted');
  await runBackup(old, ['./backup.sh']);
  const list = (what: string) =>
    runBackup(old, ['bash', '-c', `. ./settings.sh; rclone lsf -R --files-only safe:${what}`]);
  match(await list('photos'), new RegExp(`^(photos/${kept.photoId}/.*\\n){3}$`));
  match(await list('deleted'), new RegExp(`^(\\S+/photos/${deleted.photoId}/.*\\n){3}$`));
  const isGone = { DATABASE_URL: 'postgres://postgres:postgres@127.0.0.1:1/app' };
  await rejects(runBackup(old, ['./backup.sh'], isGone));
  await rejects(runBackup(old, ['./backup.sh'], { BACKUP_TO: '/proc/nowhere' }));
  await service.stop();
  await old.stop();

  say('What must not happen to the new project');
  const isEmpty = async () => strictEqual(await fresh.query(EVERYTHING), '0|0|0');
  await rejects(runBackup(fresh, ['./restore.sh']), /has no bucket/);
  await runOnce(fresh.settings, 'node', 'apps/worker/scripts/prepare-storage.ts');
  await rejects(runBackup(fresh, ['./restore.sh'], { BACKUP_PASSWORD: 'guessed' }), /no such/);
  await rejects(
    runBackup(fresh, ['./restore.sh', first], { BACKUP_PASSWORD: 'guessed' }),
    /no such/,
  );
  await isEmpty();

  say('The restore');
  const report = await runBackup(fresh, ['./restore.sh']);
  say(report);
  match(report, /photos that are missing: 0 of 3/);
  const before = await fresh.query(EVERYTHING);
  await rejects(runBackup(fresh, ['./restore.sh']), /not empty/);
  await rejects(runBackup(fresh, ['./restore.sh', first]), /not empty/);
  strictEqual(await fresh.query(EVERYTHING), before);
  await rejects(runOnce(fresh.settings, 'node', 'apps/worker/src/main.ts')); // it has no rights yet

  await migrate(fresh);
  await fresh.query(`alter role app_service login password 'app_service'`);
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

  say('The older backup, into another new project');
  await service.stop();
  await worker.stop();
  const third = await startServers('new', 20);
  await runOnce(third.settings, 'node', 'apps/worker/scripts/prepare-storage.ts');
  ok((await runBackup(third, ['./restore.sh', first])).includes('photos that are missing: 0 of 6'));
  const lose = '. ./settings.sh; rclone delete photos:photos/photos --include "*-large.webp"';
  await runBackup(third, ['bash', '-c', lose]);
  strictEqual(await third.query('select count(*) from storage.objects'), '4');
  ok(
    (await runBackup(third, ['./restore.sh', 'photos'])).includes(
      'photos that are missing: 0 of 6',
    ),
  );
  say('The backup works.');
} catch (error) {
  await showLogs();
  throw error;
} finally {
  await removeServices();
  await old.stop();
  await fresh.stop();
  await rm(store, { recursive: true });
}
