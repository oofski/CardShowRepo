import { globSync, readFileSync } from 'node:fs';

import { parseSync } from 'vite';
import { expect, test } from 'vitest';

// The place of a seller is a "booth" wherever a person reads it (docs/DECISIONS.md D71). The addresses, the names in the
// API and the columns of the database keep "table", so this looks only at what the code writes and not at its names.
const ROOT = new URL('../../../', import.meta.url);
const CODE = ['apps/*/{src,app}/**/*.{ts,tsx}', 'packages/*/src/**/*.ts'];
const OTHERS = ['apps/web/src/**/*.json', 'supabase/templates/**/*'];
/** Written by the API, and data for the tests. */
const NOT_OURS = ['apps/web/src/api/schema.ts', 'packages/*/src/testing/**'];

/** Every text with "table" that is not about the place of a seller, with the reason. */
const STAYS: Record<string, readonly string[]> = {
  'rows and columns': ['Show as a table', 'dash-table', 'dash-table sales-table'],
  'a paper of the lawyer with rows and columns': [
    'a table, or a wide gap (a tab or some spaces). Type one space there',
  ],
  'what a picture shows, which has the old word or a piece of furniture': [
    'A booth at a card show with the sign “Table 214” and six graded cards: LeBron James, James Harden, Mickey Mantle, Bryce Young, Rui Hachimura, and a wide one of Kobe Bryant and Michael Jordan.',
    'A sign on a table, next to a LeBron James card in a clear, graded case. It has a QR code and says: “Second Row Cards. Scan it to see all my cards.”',
    'The app: a Bryce Young football card with the grade 10 for $85, with “Table 214” at the Lakeport Card Show and the button “Make offer”.',
  ],
  'the past, under "What is new"': [
    'The pictures of cards are clearer: even light, and the card itself without its sleeve, its toploader or the table.',
    'Sellers have their inventory and their tables in the menu, and buyers have cards, booths and what they watch.',
    'Scan slabs, add cards, open a table at a show, make offers, chat, and sell at the booth.',
  ],
  'the table of a database, for whoever runs the app': [
    'pg-boss refused to build an index, see the table pgboss.bam',
  ],
  'a table that a card lies on, for whoever tries out photos': [
    'the rim is as bright as the table',
  ],
};
/** Names in the code that are one plain word, by file. In every other place such a word is one that people read. */
const NAMES: Record<string, readonly string[]> = {
  'apps/web/src/screens.ts': ['tables'],
  'apps/web/src/side.ts': ['tables'],
  'apps/web/src/screens/browse/find-table.ts': ['table'], // what a person can type
  'apps/web/src/site/Home.tsx': ['table'],
  'apps/web/src/site/Sellers.tsx': ['table'],
  'apps/web/src/screens/shop/tables.tsx': ['table'],
  'packages/observability/src/safe-error.ts': ['table'],
};
const TABLE = /\btables?\b/i;
/** An address, a file, and what goes to the database as plain text. */
const isForPeople = (text: string) =>
  !/^\.?\/[\w/{}.-]*$/.test(text) && !/^(?:select|grant|insert|update|delete) .*\bapp\b/.test(text);

interface Node {
  type: string;
  [part: string]: unknown;
}
const isNode = (value: unknown): value is Node =>
  typeof value === 'object' && value !== null && 'type' in value;

/** What the code writes: quoted, in a template or between tags. Not what it loads, its types and its SQL. */
function textsOf(node: Node): string[] {
  const { type, tag, value } = node;
  if (/^(?:TS\w*Type|TSTypeAlias|TSInterface)|^Import/.test(type)) return [];
  if (type === 'TaggedTemplateExpression' && isNode(tag) && String(tag['name']).startsWith('sql')) {
    return [];
  }
  const own =
    type === 'TemplateElement'
      ? [(value as { cooked: string }).cooked]
      : (type === 'Literal' || type === 'JSXText') && typeof value === 'string'
        ? [value]
        : [];
  const parts = Object.values(node).flat().filter(isNode);
  return [...own, ...parts.flatMap(textsOf)].map((text) => text.replaceAll(/\s+/g, ' ').trim());
}

function filesOf(patterns: readonly string[]): string[] {
  const files = globSync([...patterns], { cwd: ROOT, exclude: NOT_OURS });
  expect(files.length).toBeGreaterThan(1);
  return files.toSorted();
}
const read = (file: string) => readFileSync(new URL(file, ROOT), 'utf8');

test('the place of a seller is a booth in every text of the app', () => {
  const files = filesOf(CODE);
  expect(files.length).toBeGreaterThan(300);
  const known = Object.values(STAYS).flat();
  const used = new Set<string>();
  const found = files.flatMap((file) => {
    const { program, errors } = parseSync(file, read(file));
    expect({ file, errors }).toEqual({ file, errors: [] });
    return textsOf(program as unknown as Node)
      .filter((text) => TABLE.test(text) && isForPeople(text))
      .filter((text) => {
        used.add(text);
        return !known.includes(text) && !NAMES[file]?.includes(text);
      })
      .map((text) => `${file}: ${text}`);
  });
  expect(found).toEqual([]);
  // What nobody writes any more goes from the list too, or it would hide the next one.
  expect(known.filter((text) => !used.has(text))).toEqual([]);
});

test('and so it is in the refusals and in our mails', () => {
  const found = filesOf(OTHERS).flatMap((file) =>
    read(file)
      .split('\n')
      .filter((line) => TABLE.test(line))
      .map((line) => `${file}: ${line.trim()}`),
  );
  expect(found).toEqual([]);
});
