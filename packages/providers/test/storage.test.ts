import { gzipSync } from 'node:zlib';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  createSupabaseStorage,
  type PhotoStorage,
  ProviderUnavailableError,
} from '../src/index.ts';
import { type FakeStorage, startFakeStorage } from '../src/testing/index.ts';

const RULES = { maxBytes: 1_000 };
let server: FakeStorage;
let storage: PhotoStorage;
beforeEach(async () => {
  server = await startFakeStorage();
  storage = createSupabaseStorage({ url: server.url, secretKey: 'sb_secret_test', ...RULES });
  await storage.prepare();
});
afterEach(() => server.close());

const put = (link: string, body: Uint8Array<ArrayBuffer>, headers = {}) =>
  fetch(link, { method: 'PUT', body, headers: { 'content-type': 'image/jpeg', ...headers } });
const file = (text: string) => new Uint8Array(Buffer.from(text));

it('takes an upload through a link, once, and gives it back', async () => {
  const link = await storage.createUploadLink('incoming/a');
  expect((await put(link, file('first'))).status).toBe(200);
  expect((await put(link, file('second'))).status).toBe(400);
  expect(String(await storage.download('incoming/a'))).toBe('first');
  expect(await storage.download('incoming/b')).toBeUndefined();
});

it('does not unpack a file that grows beyond the limit', async () => {
  const bomb = new Uint8Array(gzipSync(Buffer.alloc(5_000_000)));
  const small = new Uint8Array(gzipSync(Buffer.alloc(900)));
  // Packed 5 megabytes of zeros are more than a kilobyte here, so the real limit is raised a little.
  const roomy = createSupabaseStorage({
    url: server.url,
    secretKey: 'sb_secret_test',
    ...RULES,
    maxBytes: 10_000,
  });
  await roomy.prepare();
  for (const [key, body] of [
    ['a', bomb],
    ['b', small],
  ] as const) {
    const link = await roomy.createUploadLink(key);
    expect((await put(link, body, { 'content-encoding': 'gzip' })).status).toBe(200);
  }
  expect(await roomy.download('a')).toBe('too_large');
  expect(await roomy.download('b')).toHaveLength(900);
});

it('makes links to look at many files, and none for a file that is gone', async () => {
  const keys = Array.from({ length: 1_001 }, (_, index) => `photos/${index}.webp`);
  for (const key of keys) await storage.upload(key, file(key), 'image/webp');
  const links = await storage.createViewLinks([...keys, 'photos/none'], 60);
  expect(links.size).toBe(1_001);
  const link = links.get('photos/1000.webp') ?? '';
  expect(await (await fetch(link)).text()).toBe('photos/1000.webp');
  await storage.remove(keys);
  expect((await fetch(link)).status).toBe(400);
  expect(server.files.size).toBe(0);
  await storage.remove(keys); // again is fine
});

it('gives up links that take long, because someone waits for the page', async () => {
  server.mode = 'silent';
  const keys = Array.from({ length: 3_000 }, (_, index) => `photos/${index}.webp`);
  const startedAt = performance.now();
  await expect(storage.createViewLinks(keys, 60)).rejects.toThrow(ProviderUnavailableError);
  expect(performance.now() - startedAt).toBeLessThan(2_500); // not two seconds for each thousand
});

it('lists the oldest files of a folder', async () => {
  for (const key of ['incoming/1', 'incoming/2', 'photos/3'])
    await storage.upload(key, file(key), 'image/webp');
  const old = server.files.get('incoming/2');
  if (old !== undefined) old.createdAt = new Date('2026-01-01T00:00:00Z');
  expect(await storage.list('incoming', 1)).toEqual([
    { key: 'incoming/2', createdAt: new Date('2026-01-01T00:00:00Z') },
  ]);
  expect(await storage.list('incoming', 10)).toHaveLength(2);
});

describe('the settings of the bucket', () => {
  it('are put right by the set-up', async () => {
    expect(await storage.findProblems()).toEqual([]);
    server.bucket = {
      ...server.bucket,
      public: true,
      file_size_limit: null,
      allowed_mime_types: null,
      versioning_status: 'ENABLED',
    };
    expect(await storage.findProblems()).toHaveLength(4);
    await storage.prepare();
    expect(await storage.findProblems()).toEqual([
      'the bucket keeps old versions, so deleted photos stay',
    ]);
    server.bucket = undefined;
    expect(await storage.findProblems()).toEqual([
      'the bucket for photos is missing, run npm run storage:prepare',
    ]);
  });
});

it('blames the service for its failures, and never shows the key', async () => {
  const wrong = createSupabaseStorage({ url: server.url, secretKey: 'sb_secret_wrong', ...RULES });
  await expect(wrong.list('incoming', 1)).rejects.toThrow(ProviderUnavailableError);
  server.mode = 'down';
  const failure = await storage.download('a').catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(ProviderUnavailableError);
  expect(JSON.stringify(failure, Object.getOwnPropertyNames(failure))).not.toContain('sb_secret');
});
