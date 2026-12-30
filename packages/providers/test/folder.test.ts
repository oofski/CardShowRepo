import { afterAll, beforeAll, expect, it } from 'vitest';

import { createSupabaseStorage, inFolder, type PhotoStorage } from '../src/index.ts';
import { type FakeStorage, startFakeStorage } from '../src/testing/index.ts';

// R6 of the test world (D73): every file that it writes, reads, lists or deletes is in its own folder.

let server: FakeStorage;
let real: PhotoStorage;
let testing: PhotoStorage;
beforeAll(async () => {
  server = await startFakeStorage();
  real = createSupabaseStorage({ url: server.url, secretKey: 'sb_secret_test', maxBytes: 1_000 });
  await real.prepare();
  testing = inFolder(real, 'testing');
});
afterAll(() => server.close());

const file = (text: string) => new Uint8Array(Buffer.from(text));
const read = async (link: string | undefined) => (await fetch(link ?? '')).text();

it('keeps the files of both apart, although they have the same names', async () => {
  await real.upload('photos/1/1-large.webp', file('real'), 'image/webp');
  await testing.upload('photos/1/1-large.webp', file('test'), 'image/webp');
  expect([...server.files.keys()]).toEqual([
    'photos/1/1-large.webp',
    'testing/photos/1/1-large.webp',
  ]);
  expect(String(await real.download('photos/1/1-large.webp'))).toBe('real');
  expect(String(await testing.download('photos/1/1-large.webp'))).toBe('test');
  expect(await testing.download('photos/2/1-large.webp')).toBeUndefined();

  // Whoever asks reads the names that they know.
  const links = await testing.createViewLinks(['photos/1/1-large.webp', 'photos/2/none'], 60);
  expect([...links.keys()]).toEqual(['photos/1/1-large.webp']);
  expect(links.get('photos/1/1-large.webp')).toContain('/testing/photos/1/1-large.webp?');
  expect(await read(links.get('photos/1/1-large.webp'))).toBe('test');
  const files = await testing.list('photos/1', 10);
  expect(files.map(({ key }) => key)).toEqual(['photos/1/1-large.webp']);

  await testing.remove(files.map(({ key }) => key));
  expect([...server.files.keys()]).toEqual(['photos/1/1-large.webp']);
});

it('gives a link to upload into the folder', async () => {
  const link = await testing.createUploadLink('incoming/2');
  expect(link).toContain('/testing/incoming/2?');
  const sent = await fetch(link, {
    method: 'PUT',
    headers: { 'content-type': 'image/webp' },
    body: 'new',
  });
  expect(sent.status).toBe(200);
  expect(server.files.has('testing/incoming/2')).toBe(true);
  expect((await real.list('incoming', 10)).length).toBe(0);
  expect((await testing.list('incoming', 10)).map(({ key }) => key)).toEqual(['incoming/2']);
});

it('is the same bucket, with the same rules', async () => {
  expect(await testing.findProblems()).toEqual([]);
  if (server.bucket !== undefined) server.bucket['public'] = true;
  expect(await testing.findProblems()).toEqual(await real.findProblems());
});
