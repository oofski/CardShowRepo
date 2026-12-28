import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { z } from 'zod';

export type LegalKind = 'terms' | 'privacy';
const KINDS = ['terms', 'privacy'] as const;
/** The days from which our texts hold, the oldest first. */
export type Legal = Record<LegalKind, string[]>;

/** Where the server runs, its texts are next to it. */
export const legalFolder = (): string => join(process.cwd(), 'legal');

const isDay = (text: string) => z.iso.date().safeParse(text).success;
const FIRST_LINE = /^Reviewed by a lawyer: (\S+) *$/;

/** What is left of a draft, and what LegalText.tsx would show as it is typed. */
const UNWANTED: readonly (readonly [RegExp, string])[] = [
  [/\bD(?:raft|RAFT)\b|^\W*draft\b/m, '“Draft”'], // a draft in the middle of a sentence is that of a bank
  [/\btodo\b/i, '“TODO”'],
  [/\btbd\b/i, '“TBD”'],
  [/lorem ipsum/i, '“lorem ipsum”'],
  [/___/, 'a blank'],
  [/\{/, '“{”'],
  [/\[[^\]]*\]/, 'square brackets, as a blank, a link or a picture has them'],
  [/<[a-z/!]/i, 'a tag'],
  [/^#(?!##? )/m, 'a heading that is not ## or ###'],
  [/\|/, 'a table'],
  [/\uFFFD/, 'a letter that nobody can read (save the file as UTF-8)'],
];

/** The first line, which is for us, and the text. */
function readText(path: string): { first: string; body: string } {
  const text = readFileSync(path, 'utf8')
    .replace(/^\uFEFF/, '')
    .replaceAll('\r\n', '\n');
  const [first = ''] = text.split('\n', 1);
  return { first, body: text.slice(first.length).trim() };
}

function problemsOf(path: string, day: string): string[] {
  if (!isDay(day)) {
    return ['the name has to be the day from which the text holds, such as 2027-03-01.md'];
  }
  const { first, body } = readText(path);
  const reviewed = FIRST_LINE.exec(first)?.[1] ?? '';
  const problems: string[] = [];
  if (!isDay(reviewed)) {
    problems.push(
      'the first line has to be “Reviewed by a lawyer: ” and the day, such as 2027-02-20',
    );
  } else if (reviewed > day) {
    problems.push('the lawyer has seen it only after the day from which it holds');
  }
  if (body.length < 1_000) problems.push('it has fewer than 1,000 characters');
  if (!/^## /m.test(body)) problems.push('it has no heading (a line that begins with “## ”)');
  for (const [pattern, what] of UNWANTED) if (pattern.test(body)) problems.push(`it has ${what}`);
  return problems;
}

const namesIn = (folder: string) => (existsSync(folder) ? readdirSync(folder).toSorted() : []);

/** Looks through all texts. Names the files that nobody may read yet, and never says what is in them. */
export function readLegal(folder: string): Legal | { problems: string[] } {
  const legal: Legal = { terms: [], privacy: [] };
  const problems = namesIn(folder)
    .filter((name) => !['README.md', ...KINDS].includes(name))
    .map((name) => `legal/${name}: only README.md and the folders terms and privacy belong here`);
  for (const kind of KINDS) {
    for (const name of namesIn(`${folder}/${kind}`)) {
      const day = name.replace(/\.md$/, '');
      const found = problemsOf(`${folder}/${kind}/${name}`, name === day ? '' : day);
      problems.push(...found.map((problem) => `legal/${kind}/${name}: ${problem}`));
      legal[kind].push(day);
    }
  }
  return problems.length > 0 ? { problems } : legal;
}

/** The text of a version, without its first line. undefined: there is none of this day, whatever an address says. */
export function legalText(kind: LegalKind, version: string): string | undefined {
  const folder = `${legalFolder()}/${kind}`;
  if (!isDay(version) || !namesIn(folder).includes(`${version}.md`)) return undefined;
  return readText(`${folder}/${version}.md`).body;
}
