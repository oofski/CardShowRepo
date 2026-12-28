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

/** The number of a clause, such as "(a)", "iv.", "1.1" or "Article IV". Some room may come after it. */
const CLAUSE = String.raw`(?:article|section|clause|part|schedule|exhibit|§)\s+\w{1,7}[.):]?|\(?\w{1,7}[.)]|[\w.()§]*\d[\w.()]*`;

/** What is left of a draft, what a program has broken, and what LegalText.tsx would show as it is typed. */
const UNWANTED: readonly (readonly [RegExp, string])[] = [
  [/\bD(?:raft|RAFT)\b|^[^\w\n]*draft\b/gm, '“Draft”'], // a draft in the middle of a sentence is that of a bank
  [/\btodo\b/gi, '“TODO”'],
  [/\btbd\b/gi, '“TBD”'],
  [/lorem ipsum/gi, '“lorem ipsum”'],
  [/^Reviewed by a lawyer:/gm, 'the first line twice'],
  [/___|(?<![\w/])__?(?![\w/])/g, 'a blank'],
  [/\{/g, '“{”'],
  [/[[\]]/g, 'square brackets, as a blank, a link or a picture has them'],
  [/<[a-z/!]/gi, 'a tag (a “<” right in front of a letter)'],
  [/&(?:#\w+|[a-z]{2,}\d*);/g, 'code for web pages, such as “&amp;”'],
  [
    /^(?!#{2,3} +(?!#+\s)\S)[^\S\n]*#/gm,
    'a heading that is not ## or ### at the beginning of its line, and a space',
  ],
  [/^-?[^\S\n]+-[^\S\n]/gm, 'a list in a list. Put each “- ” at the very beginning of its line'],
  // The "o" is the second level of a list in Word.
  [
    /^[^\S\n]*(?:-[^\S\n]+)?(?:[•·‣∙⁃→\u25A0-\u25FF☐-☒✓-✘➔-➾]|[*+−–—o][^\S\n])|^[^\S\n]*-(?!\s|[-\s]*$)/gm,
    'a point that does not begin with “- ”',
  ],
  [
    /^(?=.*\S)[^\p{L}\p{N}\n#]+$/gmu,
    'a line of signs without a word, such as “---” or an empty “- ”',
  ],
  [
    new RegExp(
      String.raw`\||(?<=\S)(?<!^\s*(?:[^\w\s]+\s+)?(?:${CLAUSE}|[^\w\s]+|o))(?:[ \xA0]{3,}|[ \xA0]*\t[ \xA0]*)(?=\S)`,
      'gim',
    ),
    'a table, or a wide gap (a tab or some spaces). Type one space there',
  ],
  // From an email or a PDF. On a phone each second line would be short. "ii." and "bb." are no words.
  [
    /[a-z,;-][^\S\n]*\n[^\S\n]*(?!(?:[ivxl]+|([a-z])\1+)\b)(?=[a-z]{2,}(?: |[,.;:](?:\s|$)))/g,
    'a line that ends in the middle of a sentence. Write the whole paragraph in one line, or “- ” in front of each point',
  ],
  [
    /\*\*/g,
    'bold that does not end in the same line, or that is around a whole heading or point (**). Its “## ” or “- ” comes first',
  ],
  [
    /(?<![*\w])\*[^*\s](?:[^*\n]*[^*\s])?\*(?!\*)|(?<!\w)_{1,2}[^_\s](?:[^_\n]*[^_\s])?_{1,2}(?!\w)/g,
    '“*” or “_” around words. Only ** makes them bold',
  ],
  [/~~/g, '“~~”. Words that are crossed out have to go'],
  [/\\/g, '“\\”'],
  [/`/g, '“`”'],
  [/^[^\S\n]*>/gm, 'a line that begins with “>”'],
  [
    /[\uFFFD\p{Co}\p{Cf}]|[^\P{Cc}\n\t]|â€|Ã[\x80-\xBF]|Â[\xA0-\xBF]/gu,
    'a letter that nobody can read or see. Save the file as UTF-8, or type the word again',
  ],
];

/** A text from a PDF can have hundreds that are wrong, and nobody finds the words behind so many numbers. */
const MOST_LINES = 20;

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
  // The page looks for “## ” and “- ” before it looks for bold.
  const text = rest.replaceAll(BOLD, (typed, words: string) =>
    /^\s*(?:#{2,3}|-)\s/.test(words) ? typed : words,
  );
  for (const [pattern, what] of UNWANTED) {
    const lineOf = ({ index }: { index: number }) => text.slice(0, index).split('\n').length;
    const lines = [...new Set(Array.from(text.matchAll(pattern), lineOf))];
    if (lines.length === 0) continue;
    const more = lines.length > MOST_LINES ? ` and ${lines.length - MOST_LINES} more` : '';
    const where = lines.slice(0, MOST_LINES).join(', ') + more;
    problems.push(`line${lines.length > 1 ? 's' : ''} ${where}: there is ${what}`);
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
