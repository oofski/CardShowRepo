import { globSync, readFileSync } from 'node:fs';

import { expect, it } from 'vitest';

const FOLDER = new URL('../src/', import.meta.url);

/** The selectors of a file, without the conditions around them and without the steps of an animation. */
function selectorsOf(file: string): string[] {
  const text = readFileSync(new URL(file, FOLDER), 'utf8').replaceAll(/\/\*.*?\*\//gs, '');
  return Array.from(text.matchAll(/([^{};]+)\{/g), ([, selector = '']) => selector.trim())
    .filter((selector) => !selector.startsWith('@'))
    .flatMap((selector) => selector.split(/,(?![^(]*\))/))
    .filter((selector) => !/^(?:from|to|[\d.]+%)$/.test(selector.trim())); // the steps of an animation
}
const classesOf = (selector: string) =>
  Array.from(selector.matchAll(/\.([a-z][\w-]*)/gi), ([, name = '']) => name);

// The styles of all parts are on the page together. Two parts once had the same name for different things, and a price
// of more than a million broke in the middle.
it('no part changes how something of another part looks', () => {
  const files = globSync('**/*.css', { cwd: FOLDER }).map((file) => ({
    file,
    selectors: selectorsOf(file),
  }));
  expect(files.length).toBeGreaterThan(4);
  const filesOf = new Map<string, Set<string>>();
  for (const { file, selectors } of files) {
    for (const name of selectors.flatMap(classesOf)) {
      filesOf.set(name, (filesOf.get(name) ?? new Set()).add(file));
    }
  }
  const foreign = files
    .filter(({ file }) => !file.startsWith('look/'))
    .flatMap(({ file, selectors }) =>
      selectors
        .filter((selector) => !classesOf(selector).some((name) => filesOf.get(name)?.size === 1))
        .map((selector) => `${file}: ${selector.trim()}`),
    );
  expect(foreign).toEqual([]);
});
