import { globSync, readFileSync } from 'node:fs';

import { expect, it } from 'vitest';

const ROOT = new URL('../../../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, ROOT), 'utf8');
const LAW = read('docs/LAW.md');

it('says first that nobody may take it for a text of a lawyer', () => {
  expect(LAW.split('\n')[0]).toBe(
    'Draft. Not in force. Written from the code by the builder, for the lawyer. No legal advice, and no text for the website.',
  );
});

it('names every table that we have, and none that we do not have', () => {
  const schema = globSync('packages/db/src/schema/*.ts', { cwd: ROOT }).map(read).join('\n');
  const tables = Array.from(schema.matchAll(/appSchema\.table\(\s*'(\w+)'/g), ([, name]) => name);
  expect(tables.length).toBeGreaterThan(30);
  const named = Array.from(LAW.matchAll(/`app\.(\w+)`/g), ([, name]) => name);
  expect(new Set(named)).toEqual(new Set(tables));
});

it('has the numbers that the software has', async () => {
  const file = new URL('packages/config/src/business.ts', ROOT).href;
  const { businessConfig } = (await import(file)) as { businessConfig: unknown };
  const numbers = Array.from(
    LAW.matchAll(/`([a-z][\w.]*)` = ([^\s,;)]+)/gi),
    ([, key = '', value]) => {
      const found = key
        .split('.')
        .reduce<unknown>(
          (part, name) => (part as Record<string, unknown> | undefined)?.[name],
          businessConfig,
        );
      return { key, value, is: String(found) };
    },
  );
  expect(numbers.length).toBeGreaterThan(30);
  expect(numbers.filter(({ value, is }) => value !== is)).toEqual([]);
});

it('says where each thing was read, in files that are there', () => {
  const files = Array.from(
    LAW.matchAll(/`([\w./-]+\/[\w./-]+\.(?:ts|tsx|sh|toml|md))`/g),
    ([, file = '']) => file,
  );
  expect(files.length).toBeGreaterThan(30);
  expect(files.filter((file) => globSync(file, { cwd: ROOT }).length === 0)).toEqual([]);
});

it('names every file of the app that keeps something on the phone', () => {
  const keeps = /\b(?:useOwn|writeOwn|usePhone)\b|= keepOpen\(|(?<!sessionStorage)\.setItem\(/;
  const files = globSync('apps/web/src/**/*.{ts,tsx}', { cwd: ROOT }).filter((file) =>
    keeps.test(read(file)),
  );
  expect(files.length).toBeGreaterThan(10);
  expect(files.filter((file) => !LAW.includes(`\`${file}\``))).toEqual([]);
});

it('gets into no image', () => {
  for (const file of ['.dockerignore', 'apps/web/Dockerfile.dockerignore']) {
    // Docker takes only what one of these lines names.
    const lines = read(file).split('\n');
    expect(lines).toContain('*');
    expect(lines.filter((line) => /^!(?:docs|\*)/.test(line))).toEqual([]);
  }
});
