import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, expect, it } from 'vitest';

import { type WebConfig, readSettings } from '../src/server/settings.ts';
import { describeVersion } from '../src/server/version.ts';

let folder: string;
const config = readSettings({ APP_ENV: 'local' }, { terms: [], privacy: [] }) as WebConfig;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'build-'));
  await mkdir(join(folder, 'static/chunks'), { recursive: true });
  const files = {
    BUILD_ID: 'one',
    'build-manifest.json': JSON.stringify({ polyfillFiles: ['static/chunks/old-browsers.js'] }),
    'static/chunks/app.js': '',
    'static/chunks/app.js.map': '',
    'static/chunks/old-browsers.js': '',
    'static/chunks/reader.wasm': '',
    'static/chunks/look.css': '',
  };
  for (const [name, text] of Object.entries(files)) await writeFile(join(folder, name), text);
});
afterEach(() => rm(folder, { recursive: true }));

/** What the service worker is told. */
const valuesOf = (script: string) =>
  JSON.parse(/\)\(self, (\{.*\})\);\n$/.exec(script)?.[1] ?? '') as Record<string, unknown>;

it('lists what a phone needs, and the large file apart', async () => {
  const { id, script } = await describeVersion(folder, config);
  expect(valuesOf(script)).toMatchObject({
    version: id,
    files: ['/_next/static/chunks/app.js', '/_next/static/chunks/look.css'],
    later: ['/_next/static/chunks/reader.wasm'],
  });
});

it('is another version after each change that phones have to learn of', async () => {
  const first = await describeVersion(folder, config);
  expect(await describeVersion(folder, config)).toEqual(first);
  const ids = [first.id];
  const settings = { ...config.settings, turnstileKey: '0x1' };
  ids.push((await describeVersion(folder, { ...config, settings })).id);
  const newTerms = { ...config.settings, terms: ['2027-03-01'] };
  ids.push((await describeVersion(folder, { ...config, settings: newTerms })).id);
  ids.push((await describeVersion(folder, { ...config, hasServiceWorker: false })).id);
  await writeFile(join(folder, 'static/chunks/new.js'), '');
  ids.push((await describeVersion(folder, config)).id);
  await writeFile(join(folder, 'BUILD_ID'), 'two');
  ids.push((await describeVersion(folder, config)).id);
  expect(new Set(ids).size).toBe(ids.length);
});

it('has empty lists when it is switched off, also without a build', async () => {
  const { script } = await describeVersion('/nowhere', { ...config, hasServiceWorker: false });
  expect(valuesOf(script)).toMatchObject({ files: [], later: [], screens: [] });
});
