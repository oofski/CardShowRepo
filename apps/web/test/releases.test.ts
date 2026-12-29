import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { RELEASES } from '../src/releases.ts';

const read = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8');

describe('the versions', () => {
  it('begin with the one in package.json, and go down', () => {
    expect(JSON.parse(read('package.json'))).toMatchObject({ version: RELEASES[0].version });
    expect(JSON.parse(read('apps/web/package.json'))).toMatchObject({
      version: RELEASES[0].version,
    });
    const order = RELEASES.map(({ version }) =>
      version.split('.').reduce((sum, part) => sum * 1_000 + Number(part), 0),
    );
    expect(order).toEqual(order.toSorted((a, b) => b - a));
    expect(new Set(order).size).toBe(order.length);
  });

  it('are the same in CHANGELOG.md', () => {
    const text = RELEASES.map(
      ({ version, date, points }) =>
        `\n## ${version} (${date})\n\n${points.map((point) => `- ${point}\n`).join('')}`,
    ).join('');
    const log = read('CHANGELOG.md');
    expect(log.slice(log.indexOf('\n## '))).toBe(text);
  });
});
