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

/** What stands between two pairs of stars is bold, on the page too (LegalText.tsx). */
export const BOLD = /\*\*([^*\n]+)\*\*/g;

/** What is left of a draft, what a program has broken, and what LegalText.tsx would show as it is typed. */
const UNWANTED: readonly (readonly [RegExp, string])[] = [
  [/\bD(?:raft|RAFT)\b|^[^\w\n]*draft\b/m, '“Draft”'], // a draft in the middle of a sentence is that of a bank
  [/\btodo\b/i, '“TODO”'],
  [/\btbd\b/i, '“TBD”'],
  [/lorem ipsum/i, '“lorem ipsum”'],
  [/^Reviewed by a lawyer:/m, 'the first line twice'],
  [/___/, 'a blank'],
  [/\{/, '“{”'],
  [/[[\]]/, 'square brackets, as a blank, a link or a picture has them'],
  [/<[a-z/!]/i, 'a tag (a “<” right in front of a letter)'],
  [/&(?:#\w+|[a-z]{2,}\d*);/, 'code for web pages, such as “&amp;”'],
  [
    /^(?!#{2,3} +\S)[^\S\n]*#/m,
    'a heading that is not ## or ### at the beginning of its line, and a space',
  ],
  [/^[^\S\n]+- /m, 'a list in a list. Put each “- ” at the very beginning of its line'],
  [/^[^\S\n]*[*+•·▪●○◦‣–—][^\S\n]|^-[^\s-]/m, 'a point that does not begin with “- ”'],
  [/^[^\S\n]*(?:-{3,}|={3,}|\*{3,})[^\S\n]*$/m, 'a line of signs, such as “---”'],
  // The number of a clause may have some room after it.
  [
    /\||(?<=\S)(?<!^\s*(?:[#•-]+\s+)?(?:\(?\w{1,5}[.)]|[\d.]+|[#•-]+))(?:[ \xA0]{3,}|[ \xA0]*\t[ \xA0]*)(?=\S)/m,
    'a table, or columns made of spaces',
  ],
  // From an email or a PDF. On a phone each second line would be short.
  [
    /[a-z,;-][^\S\n]*\n[^\S\n]*(?=[a-z]{2,}[ ,.;:])/,
    'a line that ends in the middle of a sentence. Write the whole paragraph in one line',
  ],
  [/\*\*/, 'bold that does not end in the same line (**)'],
  [
    /(?<![*\w])\*[^*\s](?:[^*\n]*[^*\s])?\*(?!\*)|(?<!\w)_[^_\s](?:[^_\n]*[^_\s])?_(?!\w)/,
    '“*” or “_” around words. Only ** makes them bold',
  ],
  [/\\/, '“\\”'],
  [/`/, '“`”'],
  [/^[^\S\n]*>/m, 'a line that begins with “>”'],
  [
    /[\uFFFD\p{Co}\p{Cf}]|[^\P{Cc}\n\t]|â€|Ã[\x80-\xBF]|Â[\xA0-\xBF]/u,
    'a letter that nobody can read or see. Save the file as UTF-8, or type the word again',
  ],
];

/** The first line, which is for us, and all that comes after it. */
function readText(path: string): { first: string; rest: string } {
  const text = readFileSync(path, 'utf8')
    .replace(/^\uFEFF/, '')
    .replaceAll(/\r\n?|[\v\f\x85\u2028\u2029]/g, '\n'); // all that begins a new line in Windows and in Word
  const [first = ''] = text.split('\n', 1);
  return { first, rest: text.slice(first.length) };
}

function problemsOf(path: string, day: string): string[] {
  if (!isDay(day)) {
    return ['the name has to be the day from which the text holds, such as 2027-03-01.md'];
  }
  const { first, rest } = readText(path);
  const reviewed = FIRST_LINE.exec(first)?.[1] ?? '';
  const problems: string[] = [];
  if (!isDay(reviewed)) {
    problems.push(
      'the first line has to be “Reviewed by a lawyer: ” and the day, such as 2027-02-20',
    );
  } else if (reviewed > day) {
    problems.push('the lawyer has seen it only after the day from which it holds');
  }
  if (rest.trim().length < 1_000) problems.push('it has fewer than 1,000 characters');
  const [large, small] = [rest.indexOf('\n## '), rest.indexOf('\n### ')];
  if (large === -1) problems.push('it has no heading (a line that begins with “## ”)');
  else if (small !== -1 && small < large) {
    problems.push('it has a small heading (###) before the first large one (##)');
  }
  const text = rest.replaceAll(BOLD, '$1');
  for (const [pattern, what] of UNWANTED) {
    const found = pattern.exec(text);
    if (found === null) continue;
    const line = text.slice(0, found.index).split('\n').length;
    problems.push(`line ${line}: there is ${what}`);
  }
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
  return readText(`${folder}/${version}.md`).rest.trim();
}
