import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { expect, it } from 'vitest';

const pathOf = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const lines = readdirSync(pathOf('../src')).flatMap((file) =>
  readFileSync(pathOf(`../src/${file}`), 'utf8').split('\n'),
);

// The app runs this code on the phone. A Buffer or a file of Node would only fail there, when somebody takes a photo.
it('needs nothing that only Node has', () => {
  const tsc = pathOf('../../../node_modules/typescript/bin/tsc');
  const args = [tsc, '--project', pathOf('..')];
  const { status, stdout } = spawnSync(process.execPath, args, { encoding: 'utf8' });
  expect([status, stdout]).toEqual([0, '']);
});

// Not every phone has it. The compiler says nothing, because the types of @app/domain need it.
it('does without Temporal', () => {
  expect(lines.filter((line) => line.includes('Temporal'))).toEqual([]);
});

it('takes nothing from another package but our rules', () => {
  const imports = lines.filter((line) => /\bfrom '|^import '|\bimport\(/.test(line));
  expect(imports.length).toBeGreaterThan(15);
  expect(imports.filter((line) => !/ from '(?:\.\/.*|@app\/domain)';$/.test(line))).toEqual([]);
});
