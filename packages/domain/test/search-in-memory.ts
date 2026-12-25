import type { Need, Search } from '../src/index.ts';

// What Postgres does with the texts of toTsQuery() and toBetterTsQuery(). A test in search-cases.test.ts
// compares the two.

const hasAll = (words: string[], text: string) =>
  text.split(' ').every((word) => words.includes(word));

export function fits({ needs, not }: Search, words: string[]): boolean {
  const has = ({ anyOf, later = [], start }: Need) =>
    [...anyOf, ...later].some((text) => hasAll(words, text)) ||
    (start !== undefined && words.some((word) => word.startsWith(start)));
  return needs.every(has) && !not.some((group) => group.every(has));
}

export const isBetter = ({ needs }: Search, words: string[]) =>
  needs.every(({ anyOf }) => anyOf.some((text) => hasAll(words, text)));

/** Pieces that mean something in a search or to Postgres, and other scripts. */
const PIECES = [' ', ' -', '\0', '\n', '\u0301', '\u200b', '\u202e', '\ud800'].concat(
  "ohtani psa 10 9.5 2023 of gem mint x-fractor # / - . _ % ' \\ & | ! ( ) :* <->".split(' '),
  '😀 ❤️ 1️⃣ 大谷 が ㌖ محمد ﷺ Ω ① ½ İ ß'.split(' '),
);

/** The same 1,000 texts every time. */
function* generate(): Generator<string> {
  let state = 1;
  const next = (below: number) => {
    state = (state * 48_271) % 2_147_483_647;
    return state % below;
  };
  for (let count = 0; count < 1_000; count += 1) {
    yield Array.from({ length: 1 + next(12) }, () => PIECES[next(PIECES.length)]).join('');
  }
}

export const HOSTILE = [
  '',
  ' ',
  '\0',
  '-',
  '#',
  '/',
  "'; drop table listings; --",
  '!'.repeat(200),
  'a b '.repeat(50),
  '1 '.repeat(100),
  '-a '.repeat(66),
  'a-'.repeat(100),
  '㌖'.repeat(200), // each gives six letters, and Postgres refuses very long words
  '😀'.repeat(100),
].concat(
  PIECES.map((piece) => piece.repeat(100)),
  [...generate()],
);
