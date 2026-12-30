import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { RELEASES } from '../src/releases.ts';
import { VERSION } from '../src/version.ts';

const read = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8');

describe('the versions', () => {
  it('begin with the one that people see, and go down', () => {
    expect(RELEASES[0].version).toBe(VERSION);
    expect(VERSION).toMatch(/^\d+\.\d+\.\d+$/);
    expect(JSON.parse(read('package.json'))).toMatchObject({ version: VERSION });
    expect(JSON.parse(read('apps/web/package.json'))).toMatchObject({
      version: VERSION,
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
    const all = log.slice(log.indexOf('\n## '));
    expect(all.slice(0, text.length)).toBe(text);
    // The older ones are only there.
    expect(RELEASES.length).toBeLessThanOrEqual(12);
    expect(all).toContain('\n## 1.0.0 (');
  });
});
