/**
 * Fails when src/schema differs from the newest migration. `drizzle-kit generate` cannot do this job in
 * CI: when it wants to ask whether a column was renamed, it prints the question and exits with code 0.
 *
 * Also fails when a migration takes something away that the version before can need, without a word about it.
 */
import { readFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';

import { generateDrizzleJson } from 'drizzle-kit/api';

import * as schema from '../src/schema/index.ts';
import { findBreakingSql } from './breaking-sql.ts';

interface Journal {
  entries: { tag: string; when: number }[];
}
type Snapshot = Record<string, unknown>;

/** Nobody had put this app to use before, so these could still change everything. */
const LAST_FREE_MIGRATION = 9;

const readText = (path: string) =>
  readFile(new URL(`../migrations/${path}`, import.meta.url), 'utf8');
const readJson = async (path: string): Promise<unknown> => JSON.parse(await readText(path));

/** id and prevId are random. _meta only records renames that a person confirmed. */
function comparable({ id: _id, prevId: _prevId, _meta, ...rest }: Snapshot): Snapshot {
  return rest;
}

const problems: string[] = [];
const { entries } = (await readJson('meta/_journal.json')) as Journal;

for (const [i, entry] of entries.entries()) {
  const previous = entries[i - 1];
  if (previous !== undefined && entry.when <= previous.when) {
    problems.push(`${entry.tag} is dated before ${previous.tag}, so production would skip it.`);
  }
  if (i <= LAST_FREE_MIGRATION) continue;
  const broken = findBreakingSql(await readText(`${entry.tag}.sql`));
  if (broken !== undefined) {
    problems.push(
      `${entry.tag} can stop the version that runs next to it (${broken}).\n` +
        'Say in its first line why that one does not need it: "-- contract: <why>". See docs/RUNBOOK.md, "Deploy".',
    );
  }
}

const last = entries.at(-1);
if (last === undefined) throw new Error('There are no migrations.');
const number = last.tag.slice(0, last.tag.indexOf('_'));
const committed = (await readJson(`meta/${number}_snapshot.json`)) as Snapshot;
// The round trip drops undefined values, as drizzle-kit does when it writes the file.
const current = JSON.parse(
  JSON.stringify(generateDrizzleJson(schema, undefined, ['app'], 'snake_case')),
) as Snapshot;
if (!isDeepStrictEqual(comparable(committed), comparable(current))) {
  problems.push('src/schema has changes without a migration. Run: npm run db:generate');
}

if (problems.length > 0) {
  process.stderr.write(`${problems.join('\n')}\n`);
  process.exitCode = 1;
} else {
  process.stdout.write(`The schema matches migration ${last.tag}.\n`);
}
