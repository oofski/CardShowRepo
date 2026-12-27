import { spawnSync } from 'node:child_process';
import { appendFile, cp, mkdtemp, readFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, it, onTestFinished } from 'vitest';

import { findBreakingSql } from '../scripts/breaking-sql.ts';

const ITEMS = 'ALTER TABLE "app"."items"';

it.for([
  'DROP TABLE "app"."items" CASCADE;',
  `${ITEMS} DROP COLUMN "price_cents";`,
  `${ITEMS} RENAME COLUMN "price_cents" TO "price";`,
  `${ITEMS} RENAME TO "things";`,
  `${ITEMS} ALTER COLUMN "price_cents" SET DATA TYPE bigint;`,
  `${ITEMS} alter column price_cents\n  type bigint;`,
  `${ITEMS} ALTER "price_cents" TYPE bigint;`,
  `ALTER TABLE IF EXISTS "app"."items" ALTER price_cents SET DATA TYPE bigint;`,
  `ALTER TYPE "app"."kind" ADD VALUE 'new';`,
  `${ITEMS} ALTER COLUMN "price_cents" SET NOT NULL;`,
  `${ITEMS} ADD COLUMN "size" integer NOT NULL;`,
  `${ITEMS} ADD size integer NOT NULL;`,
  `${ITEMS} ADD COLUMN "size" integer DEFAULT 1 NOT NULL, ADD COLUMN "weight" integer NOT NULL;`,
  `${ITEMS} ADD CONSTRAINT "items_size_check" CHECK ("size" > 0);`,
  `${ITEMS} ADD UNIQUE ("size");`,
])('needs a reason for: %s', (sql) => {
  const file = `CREATE TABLE "app"."new" ("id" uuid);--> statement-breakpoint\n${sql}`;
  expect(findBreakingSql(file)).toBeDefined();
  expect(findBreakingSql(`-- contract:\n${file}`)).toBeDefined();
  expect(findBreakingSql(`${file}\n-- contract: too late to be read`)).toBeDefined();
  expect(findBreakingSql(`-- contract: 1.4 does not read it any more\n${file}`)).toBeUndefined();
});

it.for([
  `${ITEMS} ADD COLUMN "size" integer;`,
  `${ITEMS} ADD COLUMN "size" text DEFAULT 'drop' NOT NULL, ADD COLUMN "weight" integer;`,
  'CREATE INDEX "items_drop_index" ON "app"."items" ("id") WHERE "size" is not null;',
  `-- We drop nothing here.\nUPDATE "app"."items" SET "note" = 'rename; drop';`,
  // How drizzle-kit writes a new table that points to an old one.
  `CREATE TABLE "app"."new" ("id" uuid NOT NULL);--> statement-breakpoint
   ALTER TABLE "app"."new" ADD CONSTRAINT "new_id_fk" FOREIGN KEY ("id") REFERENCES "app"."items"("id");`,
])('lets the version before go on: %s', (sql) => {
  expect(findBreakingSql(sql)).toBeUndefined();
});

it('finds what our own migrations have changed', async () => {
  const read = (name: string) =>
    readFile(new URL(`../migrations/${name}.sql`, import.meta.url), 'utf8');
  expect(findBreakingSql(await read('0006_payments'))).toBeDefined();
  expect(findBreakingSql(await read('0010_harden'))).toBeUndefined();
});

it('stops the check that CI runs', async () => {
  const root = fileURLToPath(new URL('../../..', import.meta.url));
  const copy = await mkdtemp(join(tmpdir(), 'drift-'));
  onTestFinished(() => rm(copy, { recursive: true }));
  await symlink(join(root, 'node_modules'), join(copy, 'node_modules'));
  const db = join(copy, 'packages/db');
  await cp(join(root, 'packages/db'), db, { recursive: true });
  const check = () =>
    spawnSync(process.execPath, [join(db, 'scripts/check-drift.ts')], { encoding: 'utf8' });
  expect(check()).toMatchObject({ status: 0, stderr: '' });

  await appendFile(
    join(db, 'migrations/0010_harden.sql'),
    `;\n${ITEMS} DROP COLUMN "price_cents";`,
  );
  const { status, stderr } = check();
  expect(stderr).toMatch(/^0010_harden can stop the version .*\(drop: /);
  expect(status).toBe(1);
});
