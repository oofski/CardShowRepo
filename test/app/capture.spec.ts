import { rm } from 'node:fs/promises';
import { dirname } from 'node:path';

import { type Locator, type Page } from '@playwright/test';

import {
  barcodeInView,
  filmSlabs,
  holdCamera,
  pictureOf,
  labelInView,
  psaInView,
  putAway,
  slabInView,
} from '../../apps/web/test/capture-camera.ts';
import { readEntries } from '../../apps/web/test/stock-waiting.ts';
import { code } from '../../apps/worker/test/slab/draw.ts';
import {
  check,
  cutConnection,
  expect,
  loseAnswer,
  type Person,
  readCode,
  reopen,
  restoreConnection,
  takePicture,
  test as base,
} from './person.ts';

/** On the four slabs that go by in front of the camera of the browser. */
const CERTS = ['41852963', '52963074', '63074185', '74185296'];

const test = base.extend<object, { film: string }>({
  film: [
    // oxlint-disable-next-line eslint/no-empty-pattern -- Playwright reads the names of the parts from here
    async ({}, use) => {
      const film = await filmSlabs(CERTS);
      await use(film);
      await rm(dirname(film), { recursive: true });
    },
    { scope: 'worker' },
  ],
  launchOptions: [
    async ({ film }, use) =>
      use({
        args: [
          '--use-fake-ui-for-media-stream',
          '--use-fake-device-for-media-stream',
          `--use-file-for-fake-video-capture=${film}`,
        ],
      }),
    { scope: 'worker' },
  ],
});

const numberOf = (page: Page, name: string | RegExp) => page.getByRole('heading', { name });
const button = (page: Page | Locator, name: string | RegExp) =>
  page.getByRole('button', typeof name === 'string' ? { name, exact: true } : { name });
const pad = (page: Page) => page.getByRole('group', { name: 'Number pad' });
async function type(page: Page, amount: string): Promise<void> {
  for (const key of amount) {
    await button(pad(page), key === '.' ? 'Point' : key).click();
  }
}
/** Everything that a shop has, as the API knows it. */
const itemsOf = async (seller: Person) =>
  (await seller.ask('GET /v1/items', { query: { sellerId: seller.sellerId, limit: 100 } })).items;
const hasWorker = (page: Page) =>
  page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');

test('scans four slabs with the camera, each once with number, grade and price', async ({
  people,
}) => {
  const seller = await people.addSeller({ table: '214' });
  const page = await seller.open('/sell');
  let taps = 0;
  const tap = async (target: Locator) => {
    taps += 1;
    await target.click();
  };
  await tap(page.getByRole('link', { name: 'Scan a slab' }));

  const wanted = new Map([
    ['41852963', { grade: '10', price: '420' }],
    ['52963074', { grade: '9', price: '65' }],
    ['63074185', { grade: '8.5', price: '12.5' }],
    ['74185296', { grade: '10', price: '' }],
  ]);
  const left = new Set(CERTS);
  await expect(async () => {
    // The hand begins anew when all four are done, so one that is added already can come by again.
    const text = (await numberOf(page, /^PSA/).textContent({ timeout: 10_000 })) ?? '';
    const certNumber = text.replace('PSA ', '');
    const about = wanted.get(certNumber);
    if (about === undefined) throw new Error(`Read ${text}`);
    if (!left.has(certNumber)) {
      await expect(page.getByText('You have this one.')).toBeVisible();
      await button(page, 'Do not add it').click();
    } else {
      await tap(button(page.getByRole('group', { name: 'Grade' }), about.grade));
      taps += about.price.length;
      await type(page, about.price);
      if (left.size === 4) await takePicture(page, 'scan');
      await tap(button(page, 'Next'));
      left.delete(certNumber);
    }
    expect(left.size).toBe(0);
  }).toPass({ intervals: [0] });
  await tap(button(page, 'Done'));

  // One tap to begin, one for the grade, one for each digit, "Next", and "Done" at the end.
  expect(taps).toBe(1 + 4 * 2 + 3 + 2 + 4 + 1);
  await expect(page).toHaveURL('/inventory?show=unnamed');
  await expect(page.getByRole('listitem').filter({ hasText: 'PSA 41852963' })).toContainText(
    '$420',
  );
  await expect.poll(async () => (await itemsOf(seller)).length).toBe(4);
  const items = (await itemsOf(seller)).toSorted((a, b) =>
    (a.slab?.certNumber ?? '') < (b.slab?.certNumber ?? '') ? -1 : 1,
  );
  expect(
    items.map(({ slab, priceCents, visibility, ships }) => ({
      number: slab?.certNumber,
      grade: slab?.grade,
      priceCents,
      visibility,
      ships,
    })),
  ).toEqual(
    [
      { number: '41852963', grade: '10', priceCents: 42_000 },
      { number: '52963074', grade: '9', priceCents: 6_500 },
      { number: '63074185', grade: '8.5', priceCents: 1_250 },
      { number: '74185296', grade: '10', priceCents: null },
    ].map((one) => ({ ...one, visibility: 'private', ships: false })),
  );

  await page.getByRole('link', { name: /PSA 41852963/ }).click();
  await expect(page.getByRole('heading', { name: 'Which card is it?' })).toBeVisible();
  await takePicture(page, 'form');
});

test('twenty slabs without a connection, after a restart: in the inventory once, and only their seller sees them', async ({
  people,
}) => {
  test.slow();
  const seller = await people.addSeller();
  const first = await seller.open('/sell');
  await hasWorker(first);
  // The reader is kept for a hall without Wi-Fi as soon as somebody with a shop has the app open.
  await expect
    .poll(() =>
      first.evaluate(async () => {
        const names = await caches.keys();
        const all = await Promise.all(names.map(async (name) => (await caches.open(name)).keys()));
        return all.flat().filter(({ url }) => url.endsWith('.wasm')).length;
      }),
    )
    .toBe(1);
  await cutConnection(first);
  const page = await reopen(first);
  const camera = await holdCamera(page);
  await page.goto('/sell/scan');
  await button(page, 'Open the camera').click();
  const numbers = Array.from({ length: 20 }, (_, index) => String(31_000_017 + index * 1_013));
  for (const [index, certNumber] of numbers.entries()) {
    await camera.show(await pictureOf(labelInView(certNumber)));
    await expect(numberOf(page, `PSA ${certNumber}`)).toBeVisible();
    await type(page, String(20 + index));
    await button(page, 'Next').click();
  }
  await expect(page.getByText('20 added')).toBeVisible();
  expect(await itemsOf(seller)).toHaveLength(0);

  // The answer to one of them gets lost on its way back.
  await loseAnswer(page, 'POST /v1/items');
  await restoreConnection(page);
  await expect.poll(async () => (await itemsOf(seller)).length, { timeout: 30_000 }).toBe(20);
  await expect
    .poll(async () => (await readEntries(page)).every(({ state }) => state === 'done'))
    .toBe(true);
  const items = await itemsOf(seller);
  expect(items.map(({ slab }) => slab?.certNumber).toSorted()).toEqual(numbers);
  expect(new Set(items.map(({ visibility }) => visibility))).toEqual(new Set(['private']));
  expect(
    items.map(({ priceCents }) => priceCents).toSorted((a, b) => Number(a) - Number(b)),
  ).toEqual(numbers.map((_, index) => (20 + index) * 100));
});
