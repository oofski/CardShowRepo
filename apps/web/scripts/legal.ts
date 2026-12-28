/**
 * Looks through the terms and the privacy notice in apps/web/legal, as the web server does when it starts.
 *
 * --since HEAD^    fails too when a text whose day has come was changed, renamed or deleted since that commit. People have
 *                  read that one, or have agreed to it.
 */
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';

import { inForce } from '../src/legal.ts';
import { readLegal } from '../src/server/legal.ts';

const folder = new URL('../legal/', import.meta.url).pathname;
const { values: options } = parseArgs({ options: { since: { type: 'string' } } });

/** The texts that are not any more as they were in a commit. */
function changedSince(commit: string): string[] {
  // A renamed one counts as deleted. With a folder that is gone git would fail, so it looks from the one above.
  const command = ['diff', '--name-only', '--no-renames', '--diff-filter=a', commit, '--', 'legal'];
  const changed = execFileSync('git', command, {
    cwd: new URL('..', import.meta.url),
    encoding: 'utf8',
  });
  return changed.split('\n').flatMap((path) => /legal\/\w+\/[\d-]+\.md$/.exec(path) ?? []);
}

const read = readLegal(folder);
const problems = 'problems' in read ? read.problems : [];
if (options.since !== undefined) {
  for (const path of changedSince(options.since)) {
    const day = path.slice(-'2027-03-01.md'.length, -'.md'.length);
    if (inForce([day], Date.now()) === undefined) continue;
    problems.push(`${path}: its day has come, so it stays as it was. Add a file with a new day`);
  }
}
if (problems.length > 0) {
  process.stderr.write(`${problems.join('\n')}\n`);
  process.exitCode = 1;
}
