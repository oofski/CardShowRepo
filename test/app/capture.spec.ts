import { rm } from 'node:fs/promises';
import { dirname } from 'node:path';

import { type Locator, type Page } from '@playwright/test';

import {
  barcodeInView,
  boxInView,
  filmSlabs,
  holdCamera,
  pictureOf,
  labelInView,
  psaInView,
  putAway,
  slabInView,
  type TestCamera,
} from '../../apps/web/test/capture-camera.ts';
import { readEntries } from '../../apps/web/test/stock-waiting.ts';
import { code } from '../../apps/worker/test/slab/draw.ts';
import {
  check,
  cutConnection,
  expect as expectSoon,
  loseAnswer,
  type Person,
  refuse,
  reopen,
  restoreConnection,
  takePicture,
  test as base,
} from './person.ts';

/** The phone reads the codes itself, and a busy computer needs some seconds for that. */
const expect = expectSoon.configure({ timeout: 15_000 });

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
      // Or the next look finds the number that is still there, and takes it for one that came by again.
      await expect(numberOf(page, text)).toBeHidden();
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
  expect(new Set(items.map(({ slab }) => slab?.certNumber))).toEqual(new Set(numbers));
  expect(new Set(items.map(({ visibility }) => visibility))).toEqual(new Set(['private']));
  expect(
    items.map(({ priceCents }) => priceCents).toSorted((a, b) => Number(a) - Number(b)),
  ).toEqual(numbers.map((_, index) => (20 + index) * 100));
});

/** A phone with a camera of ours, on the page that scans. */
async function openScanner(seller: Person, { path = '/sell/scan', can = {} } = {}) {
  const page = await seller.open('/health'); // a page without the app
  const camera = await holdCamera(page, can);
  await page.goto(path);
  await expect(button(page, 'Open the camera')).toBeVisible();
  return { page, camera };
}

/** The same picture for more than a second of reading, however fast this computer is. */
async function read(camera: TestCamera): Promise<void> {
  const since = Date.now();
  await expect.poll(() => camera.readSince(since), { timeout: 20_000 }).toBeGreaterThan(1_300);
}
async function seeNothing(camera: TestCamera): Promise<void> {
  await camera.show();
  await read(camera);
}

test('the same slab counts again after a second away, and nothing counts while one is open', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const { page, camera } = await openScanner(seller);
  // Nobody has tapped on anything here, so nobody is asked for the camera.
  expect((await camera.tracks()).asked).toBe(0);
  await button(page, 'Open the camera').click();
  const [first, second] = [
    await pictureOf(labelInView('41852963')),
    await pictureOf(labelInView('52963074')),
  ];
  await camera.show(first);
  await expect(numberOf(page, 'PSA 41852963')).toBeVisible();
  const before = (await camera.read()).length;
  await camera.show(second);
  await type(page, '99');
  await expect(numberOf(page, 'PSA 41852963')).toBeVisible();
  // The reader rests, and only what was on its way has still come.
  expect((await camera.read()).length).toBeLessThanOrEqual(before + 1);
  await camera.show(first);
  // Two taps in a row add it once.
  await button(page, 'Next').dblclick({ force: true });
  await expect(page.getByText('1 added')).toBeVisible();

  // It still lies there. The reader has seen it again many times, and it is no new one.
  await read(camera);
  await expect(numberOf(page, /^PSA/)).toHaveCount(0);
  await camera.show(second);
  await expect(numberOf(page, 'PSA 52963074')).toBeVisible();
  await button(page, 'Do not add it').click();
  await seeNothing(camera);
  await camera.show(first);
  await expect(page.getByText('You have this one.')).toBeVisible();
  await expect.poll(async () => (await itemsOf(seller)).length).toBe(1);
});

test('nothing opens over what somebody does, and what they have dealt with does not come back', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const { page, camera } = await openScanner(seller);
  await button(page, 'Open the camera').click();
  const [slab, other] = [
    await pictureOf(psaInView('41852963')),
    await pictureOf(psaInView('52963074')),
  ];
  await camera.show(slab);
  await expect(numberOf(page, 'PSA 41852963')).toBeVisible();
  await button(page, 'Photos').click();
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByText('Good. Take the photo.')).toBeVisible();
  // The reader rests while photos are taken, whatever is in front of the camera for a second.
  const before = (await camera.read()).length;
  await camera.show(other, 30);
  expect((await camera.read()).length).toBe(before);
  await camera.show(slab);
  await button(sheet, 'Take the photo').click();
  await expect(sheet.getByRole('heading', { name: /^Back of/ })).toBeVisible();
  await button(sheet, 'Take the photo').click();
  await expect(sheet).toHaveCount(0);
  // It lies there as before.
  await read(camera);
  await expect(numberOf(page, /^PSA/)).toHaveCount(0);

  await button(page, 'Type the number').click();
  await button(sheet, 'PSA').click();
  await sheet.getByLabel('Number on the label').fill('63074185');
  await camera.show(other, 30);
  await expect(sheet.getByLabel('Number on the label')).toHaveValue('63074185');
  await camera.show(slab);
  await button(sheet, 'Close').click();
  await read(camera);
  await expect(numberOf(page, /^PSA/)).toHaveCount(0);

  await putAway(page, true);
  await putAway(page, false);
  await camera.show(slab);
  await read(camera);
  await expect(numberOf(page, /^PSA/)).toHaveCount(0);
  await expect.poll(async () => (await itemsOf(seller)).length).toBe(1);
});

test('a photo of the code that takes long: nothing is lost and nothing opens twice', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const { page, camera } = await openScanner(seller);
  await button(page, 'Open the camera').click();
  await expect(page.locator('video')).toBeVisible();
  // A phone with little power, and a photo with 48 megapixels.
  await page.evaluate(() => {
    const images = HTMLImageElement.prototype;
    const decode = Reflect.get(images, 'decode') as () => Promise<void>; // the types leave out what it is called on
    images.decode = async function wait() {
      await new Promise((resolve) => addEventListener('decoded', resolve, { once: true }));
      await decode.call(this);
    };
  });
  const finish = () => page.evaluate(() => dispatchEvent(new Event('decoded')));
  const own = page.getByLabel('Use the phone’s camera');
  const take = async (certNumber: string) =>
    own.setInputFiles({
      name: 'photo.jpg',
      mimeType: 'image/jpeg',
      buffer: await pictureOf(labelInView(certNumber)),
    });
  const hasRead = (certNumber: string) =>
    expect.poll(async () => (await camera.read()).join(' ')).toContain(certNumber);

  // Two readers would open one slab each, and the second would take the price of the first.
  await take('41852963');
  await expect(page.getByText('Looking at the photo.')).toBeVisible();
  const before = (await camera.read()).length;
  await camera.show(await pictureOf(labelInView('52963074')), 30);
  // Only what was on its way has still come.
  expect((await camera.read()).length).toBeLessThanOrEqual(before + 1);
  await expect(numberOf(page, /^PSA/)).toHaveCount(0);
  await finish();
  await expect(numberOf(page, 'PSA 41852963')).toBeVisible();
  await type(page, '420');
  await button(page, 'Next').click();
  await expect(numberOf(page, 'PSA 52963074')).toBeVisible();
  await button(page, 'Do not add it').click();

  // Whoever types the number meanwhile does not wait for the photo any more.
  await camera.show();
  await take('63074185');
  await expect(page.getByText('Looking at the photo.')).toBeVisible();
  await button(page, 'Type the number').click();
  const sheet = page.getByRole('dialog', { name: 'Type the number' });
  await button(sheet, 'PSA').click();
  await sheet.getByLabel('Number on the label').fill('74185296');
  await finish();
  await hasRead('63074185');
  await expect(sheet.getByLabel('Number on the label')).toHaveValue('74185296');
  await button(sheet, 'Go on').click();
  await expect(numberOf(page, 'PSA 74185296')).toBeVisible();
  await type(page, '65');
  await button(page, 'Next').click();
  await expect(page.getByText('2 added')).toBeVisible();
  await expect
    .poll(async () =>
      (await itemsOf(seller)).map(({ slab, priceCents }) => [slab?.certNumber, priceCents]),
    )
    .toEqual([
      ['74185296', 6_500],
      ['41852963', 42_000],
    ]);

  // They leave before it is done. The picture for the reader is made, and nobody starts that again.
  await take('63074185');
  await button(page, 'Close').click();
  await expect(page).toHaveURL('/sell');
  await page.evaluate(() => {
    globalThis.createImageBitmap = new Proxy(createImageBitmap, {
      apply: async (make, self, how) => {
        const picture: unknown = await Reflect.apply(make, self, how);
        document.body.dataset['pictures'] = 'made';
        return picture;
      },
    });
  });
  await finish();
  await expect(page.locator('body')).toHaveAttribute('data-pictures', 'made');
  expect(await camera.readers()).toBe(0);
});

test('a photo of the code that nobody reads says so after a while', async ({ people }) => {
  const seller = await people.addSeller();
  const { page } = await openScanner(seller);
  await page.addInitScript(() => {
    globalThis.Worker = class extends EventTarget {
      postMessage(): void {}
      terminate(): void {}
    } as unknown as typeof Worker; // its file hangs
  });
  await page.clock.install();
  await page.reload();
  await page.getByLabel('Use the phone’s camera').setInputFiles({
    name: 'photo.jpg',
    mimeType: 'image/jpeg',
    buffer: await pictureOf(labelInView('41852963')),
  });
  await expect(page.getByText('Looking at the photo.')).toBeVisible();
  await expect(async () => {
    await page.clock.fastForward(20_000);
    await expect(page.getByText('The scanner did not load.')).toBeVisible({ timeout: 500 });
  }).toPass();
});

test('a bare number needs its grader, once for the whole table', async ({ people }) => {
  const seller = await people.addSeller();
  const { page, camera } = await openScanner(seller);
  await button(page, 'Open the camera').click();
  await camera.show(await pictureOf(barcodeInView('0012345678')));
  await expect(numberOf(page, '0012345678')).toBeVisible();
  await expect(button(page, 'Next')).toBeDisabled();
  const graders = page.getByRole('group', { name: 'Who graded it?' });
  // TAG has no such numbers.
  await expect(graders.getByRole('button')).toHaveText(['PSA', 'BGS', 'SGC', 'CGC']);
  await check(page);
  await button(graders, 'BGS').click();
  await expect(numberOf(page, 'BGS 0012345678')).toBeVisible();
  await expect(button(page, '10 Black Label')).toBeVisible();
  await button(page, 'Next').click();
  await camera.show(await pictureOf(barcodeInView('0087654321')));
  await expect(numberOf(page, 'BGS 0087654321')).toBeVisible();
  // A link knows better.
  await button(page, 'Do not add it').click();
  await camera.show(await pictureOf(labelInView('41852963')));
  await expect(numberOf(page, 'PSA 41852963')).toBeVisible();
});

test('a code that is none of a slab is never shown, kept or sent', async ({ people }) => {
  const seller = await people.addSeller();
  const { page, camera } = await openScanner(seller);
  const sent: string[] = [];
  page.context().on('request', (request) => sent.push(request.url(), request.postData() ?? ''));
  const said: string[] = [];
  page.on('console', (message) => said.push(message.text()));
  await button(page, 'Open the camera').click();
  const secret = 'WIFI:T:WPA;S:Hall;P:hidden-word;;';
  const wifi = code({ type: 'qrcode', text: secret, x: 450, y: 5 });
  await camera.show(await pictureOf(slabInView(wifi, 'code')));
  await expect
    .poll(async () => (await camera.read()).filter((one) => one.includes('hidden-word')).length)
    .toBeGreaterThan(5);
  await expect(numberOf(page, /./)).toHaveText(['Scan slabs']);
  await camera.show(await pictureOf(labelInView('41852963')));
  await expect(numberOf(page, 'PSA 41852963')).toBeVisible();
  await button(page, 'Next').click();
  await expect.poll(async () => (await itemsOf(seller)).length).toBe(1);
  const kept = await page.evaluate(() => JSON.stringify(Object.entries(localStorage)));
  const all = [
    kept,
    JSON.stringify(await readEntries(page)),
    await page.content(),
    ...sent,
    ...said,
  ];
  expect(all.join(' ')).toContain('41852963');
  expect(all.join(' ')).not.toContain('hidden-word');
});

test('without the camera there is a sentence and a way on', async ({ people }) => {
  const seller = await people.addSeller();
  const { page, camera } = await openScanner(seller);
  const reasons = {
    NotAllowedError: 'The camera is blocked for this app.',
    NotFoundError: 'We cannot find a camera here.',
    NotReadableError: 'Another app is using the camera.',
  };
  for (const [name, text] of Object.entries(reasons)) {
    await camera.refuse(name);
    await button(page, /^(Open the camera|Try again)$/).click();
    await expect(page.getByRole('main').getByRole('alert')).toContainText(text);
    await check(page);
  }
  // The number itself.
  await button(page, 'Type the number').click();
  const sheet = page.getByRole('dialog', { name: 'Type the number' });
  await sheet.getByLabel('Number on the label').fill('4185296');
  await button(sheet, 'Go on').click();
  await expect(sheet.getByText('Who graded this slab?')).toBeVisible();
  await button(sheet, 'TAG').click();
  await button(sheet, 'Go on').click();
  await expect(sheet.getByText('This is not the number of a slab.')).toBeVisible();
  await check(page);
  await button(sheet, 'PSA').click();
  await sheet.getByLabel('Number on the label').press('Enter');
  await expect(numberOf(page, 'PSA 04185296')).toBeVisible();
  await button(page, 'Next').click();

  // The phone's own camera, for a link and for a bare number.
  const own = page.getByLabel('Use the phone’s camera');
  await expect(own).toHaveAttribute('capture', 'environment');
  await expect(own).toHaveAttribute('accept', 'image/jpeg');
  const take = async (picture: Buffer) =>
    own.setInputFiles({ name: 'photo.jpg', mimeType: 'image/jpeg', buffer: picture });
  await take(await pictureOf([]));
  await expect(page.getByText('We cannot read a code in this photo.')).toBeVisible();
  await take(Buffer.from('no picture'));
  await expect(page.getByText('This is not a photo.')).toBeVisible();
  await take(await pictureOf(barcodeInView('52963074')));
  await expect(numberOf(page, 'PSA 52963074')).toBeVisible();
  await button(page, 'Next').click();

  // It works again as soon as the phone lets it.
  await camera.refuse(undefined);
  await button(page, 'Try again').click();
  await expect(page.locator('video')).toBeVisible();
  // And is taken away in the middle.
  await camera.lose();
  await expect(page.getByText('The camera has stopped.')).toBeVisible();
  expect((await camera.tracks()).states).toEqual(['ended']);
  // A call does the same without saying that it is over.
  await button(page, 'Try again').click();
  await expect(page.locator('video')).toBeVisible();
  await camera.mute();
  await expect(page.getByText('The camera has stopped.')).toBeVisible();
  await button(page, 'Try again').click();
  await expect(page.locator('video')).toBeVisible();
  // The camera app of the phone could not open while we have it.
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), own.click()]);
  expect((await camera.tracks()).states).not.toContain('live');
  await chooser.element().dispatchEvent('cancel');
  await camera.show(await pictureOf(labelInView('63074185')));
  await expect(numberOf(page, 'PSA 63074185')).toBeVisible();
  await button(page, 'Done').or(button(page, 'Do not add it')).click();
  const found = (await itemsOf(seller)).map(({ slab }) => slab?.certNumber);
  expect(new Set(found)).toEqual(new Set(['04185296', '52963074']));
});

test('the camera is given back when the app is put away, the page is left and the sheet is closed', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const { id } = await people.addItem(seller);
  const { page, camera } = await openScanner(seller, {
    can: { torch: true, zoom: { min: 1, max: 5 } },
  });
  await button(page, 'Open the camera').click();
  await expect(page.locator('video')).toBeVisible();
  await button(page, 'Light').click();
  await button(page, 'Zoom 1x').click();
  await expect(button(page, 'Zoom 2x')).toBeVisible();
  expect(await camera.settings()).toEqual({ torch: true, zoom: 2 });
  await expect(button(page, 'Light')).toHaveAttribute('aria-pressed', 'true');

  await putAway(page, true);
  await expect.poll(camera.tracks).toEqual({ asked: 1, states: ['ended'] });
  await putAway(page, false);
  // It comes back by itself, and still reads.
  await camera.show(await pictureOf(labelInView('41852963')));
  await expect(numberOf(page, 'PSA 41852963')).toBeVisible();
  expect(await camera.tracks()).toEqual({ asked: 2, states: ['ended', 'live'] });

  // The photos take the same camera, so nobody is asked again.
  await button(page, 'Photos').click();
  await expect(page.getByRole('dialog').locator('video')).toBeVisible();
  await button(page.getByRole('dialog'), 'Close').click();
  expect(await camera.tracks()).toEqual({ asked: 2, states: ['ended', 'live'] });
  await button(page, 'Close').click();
  await expect(page).toHaveURL('/sell');
  await expect.poll(async () => (await camera.tracks()).states).toEqual(['ended', 'ended']);

  await page.goto(`/inventory/${id}`);
  await button(page, 'Front and back').click();
  await expect(page.getByRole('dialog').locator('video')).toBeVisible();
  await expect.poll(async () => (await camera.tracks()).states).toEqual(['live']);
  await page.keyboard.press('Escape');
  await expect.poll(async () => (await camera.tracks()).states).toEqual(['ended']);

  // They leave while the phone is still asking whether it may.
  await page.evaluate(() => {
    const { mediaDevices } = navigator;
    const ask = mediaDevices.getUserMedia.bind(mediaDevices);
    Object.defineProperty(mediaDevices, 'getUserMedia', {
      value: async (how: MediaStreamConstraints) => {
        await new Promise((resolve) => addEventListener('allowed', resolve, { once: true }));
        return ask(how);
      },
    });
  });
  await button(page, 'Front and back').click();
  await expect(page.getByText('Your phone may ask you first.')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.evaluate(() => dispatchEvent(new Event('allowed')));
  await expect.poll(async () => (await camera.tracks()).states).toEqual(['ended', 'ended']);
});

test('a slab from the inventory: sold, opened, or added once more', async ({ people }) => {
  const seller = await people.addSeller();
  const item = await people.addItem(seller, {
    slab: { grader: 'PSA', certNumber: '41852963', grade: '10' },
  });
  const { page, camera } = await openScanner(seller);
  await button(page, 'Open the camera').click();
  await camera.show(await pictureOf(labelInView('41852963')));
  await expect(page.getByText('You have this one.')).toBeVisible();
  await expect(page.getByRole('main')).toContainText(item.player);
  await expect(page.getByRole('main')).toContainText('$420');
  await expect(button(page, 'Next')).toHaveCount(0);
  await check(page);
  await button(page, 'Add it again').click();
  await expect(button(page, 'Next')).toBeVisible();
  await button(page, 'Do not add it').click();

  await seeNothing(camera);
  await camera.show(await pictureOf(labelInView('41852963')));
  await button(page, 'Sold').click();
  const sheet = page.getByRole('dialog', { name: 'Sold', exact: true });
  await button(sheet, 'Yes, sold for $420').click();
  await expect(sheet).toHaveCount(0);
  await expect.poll(async () => (await itemsOf(seller))[0]?.saleState).toBe('completed');

  // The phone does not have it any more. The API knows it, and nobody has to wait for that.
  await seeNothing(camera);
  await camera.show(await pictureOf(labelInView('41852963')));
  await expect(page.getByText('Your shop had this number before.')).toBeVisible();
  await expect(button(page, 'Next')).toBeEnabled();
  await page.getByRole('link', { name: 'Open it' }).click();
  await expect(page.getByText('This card is sold.')).toBeVisible();
});

test('sealed boxes: a known one, a new one, and one without a connection', async ({ people }) => {
  const seller = await people.addSeller();
  const known = {
    sport: 'basketball',
    boxType: 'hobby_box',
    brand: 'Panini',
    name: 'Prizm',
    year: '2024-25',
    upc: '012345678905',
  } as const;
  await seller.ask('POST /v1/items', {
    body: { sellerId: seller.sellerId, sealedProduct: known, ships: false },
  });
  const { page, camera } = await openScanner(seller, { path: '/sell/scan?what=box' });
  await button(page, 'Open the camera').click();
  await camera.show(await pictureOf(boxInView(known.upc)));
  await expect(numberOf(page, 'Box 012345678905')).toBeVisible();
  await expect(page.getByText('Panini Prizm, 2024-25 · Hobby box')).toBeVisible();
  await page.getByLabel('How many?').selectOption('3');
  await type(page, '289.5');
  await check(page);
  await takePicture(page, 'box');
  await button(page, 'Next').click();
  await expect(page.getByText('3 added')).toBeVisible();

  // Nobody has this one, so somebody writes what it is.
  await camera.show(await pictureOf(boxInView('036000291452')));
  await expect(page.getByText('Nobody has added this box yet.')).toBeVisible();
  await button(page, 'Write what it is').click();
  const sheet = page.getByRole('dialog', { name: 'Which box is it?' });
  await sheet.getByLabel('Year').fill('25');
  await sheet.getByLabel('Brand').fill('Topps');
  await sheet.getByLabel('Name').fill('Chrome');
  await button(sheet, 'That is it').click();
  await expect(sheet.getByText('Please choose one.')).toHaveCount(2);
  await sheet.getByLabel('Sport').selectOption('Baseball');
  await sheet.getByLabel('What kind of box?').selectOption('Blaster box');
  // The API would refuse it, and nobody would hear of that before the box is packed away.
  await button(sheet, 'That is it').click();
  await expect(sheet.getByText('Write the year as 2024 or 2024-25.')).toBeVisible();
  await expect(sheet.getByLabel('Year')).toBeFocused();
  await sheet.getByLabel('Year').fill('2025');
  await check(page);
  await button(sheet, 'That is it').click();
  await expect(page.getByText('Topps Chrome, 2025 · Blaster box')).toBeVisible();
  await button(page, 'Next').click();
  await expect.poll(async () => (await itemsOf(seller)).length).toBe(5);
  const [newest] = await itemsOf(seller);
  expect(newest).toMatchObject({
    sealedProduct: { name: 'Chrome', upc: '00036000291452' },
    priceCents: null,
    visibility: 'private',
  });

  // Without a connection the phone keeps the digits, and asks later.
  await cutConnection(page);
  await camera.show(await pictureOf(boxInView('042100005264')));
  await expect(numberOf(page, 'Box 042100005264')).toBeVisible();
  await expect(page.getByText('No connection. We ask you later which box it is.')).toBeVisible();
  await type(page, '50');
  await button(page, 'Next').click();
  await expect(page.getByText('5 added')).toBeVisible();
  // The one that this phone knows has its name also now.
  await camera.show(await pictureOf(boxInView(known.upc)));
  await expect(page.getByText('Panini Prizm, 2024-25 · Hobby box')).toBeVisible();
  await button(page, 'Do not add it').click();
  await button(page, 'Done').click();
  await expect(page).toHaveURL('/inventory');
  await restoreConnection(page);
  await page.getByRole('link', { name: /needs you/ }).click();
  await expect(page.getByText('Which box is it? We look for its barcode.')).toBeVisible();
  expect(await itemsOf(seller)).toHaveLength(5);
});

test('one box stays one when its photos are taken, and only a lost connection is called one', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const { page, camera } = await openScanner(seller, { path: '/sell/scan?what=box' });
  await button(page, 'Open the camera').click();
  await camera.show(await pictureOf(boxInView('071641000018')));
  await expect(numberOf(page, 'Box 071641000018')).toBeVisible();
  await button(page, 'Photos').click();
  for (const side of ['Front', 'Back']) {
    await expect(page.getByRole('heading', { name: new RegExp(`^${side} of`) })).toBeVisible();
    await button(page, 'Take the photo').click();
    await button(page, 'Use this photo').click();
  }
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await read(camera);
  await expect(numberOf(page, /^Box/)).toHaveCount(0);
  await expect(page.getByText('1 added')).toBeVisible();
  // The API is there, and has only no time now.
  await refuse(page, 'POST /v1/scan/upc', { status: 429, retryAfter: 600 });
  await camera.show(await pictureOf(boxInView('042100005264')));
  await expect(page.getByText('We ask you later which box it is.')).toBeVisible();
  await expect(page.getByRole('main')).not.toContainText('No connection');

  // Then the connection goes, and the next time it is another reason.
  await button(page, 'Do not add it').click();
  await seeNothing(camera);
  await cutConnection(page);
  await camera.show(await pictureOf(boxInView('042100005264')));
  await expect(page.getByText('No connection. We ask you later which box it is.')).toBeVisible();
});

test('only the owner is asked what a card has cost, and nobody at the table sees it', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const staff = await people.addStaff(seller);
  const { page, camera } = await openScanner(seller);
  await button(page, 'Open the camera').click();
  await page.getByRole('switch', { name: /Also ask what I paid/ }).click();
  await camera.show(await pictureOf(labelInView('41852963')));
  await expect(numberOf(page, 'PSA 41852963')).toBeVisible();
  await type(page, '420');
  await page.getByLabel('You paid').click();
  await type(page, '3000');
  await button(pad(page), 'Delete').click();
  await expect(page.getByLabel('Price')).toHaveValue('$420');
  await expect(page.getByLabel('You paid')).toHaveValue('$300');
  await check(page);
  await button(page, 'Next').click();
  await expect(page.getByText('1 added')).toBeVisible();
  await expect(page.getByRole('main')).not.toContainText('300');
  await expect.poll(async () => (await itemsOf(seller))[0]?.costCents).toBe(30_000);

  const { page: theirs, camera: other } = await openScanner(staff);
  const sent: string[] = [];
  theirs.on('request', (request) => sent.push(request.postData() ?? ''));
  await button(theirs, 'Open the camera').click();
  await expect(theirs.getByRole('switch')).toHaveCount(0);
  await other.show(await pictureOf(labelInView('52963074')));
  await expect(numberOf(theirs, 'PSA 52963074')).toBeVisible();
  await expect(theirs.getByLabel('You paid')).toHaveCount(0);
  // A real keyboard works too. Nobody has to tap on the field first.
  await theirs.keyboard.type('65');
  await theirs.keyboard.press('Enter');
  await expect(theirs.getByText('1 added')).toBeVisible();
  await expect.poll(async () => (await itemsOf(seller)).length).toBe(2);
  expect(sent.join(' ')).toContain('52963074');
  expect(sent.join(' ')).not.toContain('costCents');
});

test('nothing is lost silently: a price of $0, a phone that is full, a reader that does not come', async ({
  people,
  errors,
}) => {
  const seller = await people.addSeller();
  const { page, camera } = await openScanner(seller);
  await page.addInitScript(() => {
    Object.defineProperty(navigator.storage, 'estimate', {
      value: async () => ({ quota: 1e9, usage: 0.96e9 }),
    });
  });
  await page.reload();
  await expect(
    page.getByText('This phone is nearly full, so it may not keep your photos.'),
  ).toBeVisible();
  await page.context().route('**/*.wasm', (route) => route.abort());
  await button(page, 'Open the camera').click();
  await expect(page.getByText('The scanner did not load.')).toBeVisible({ timeout: 15_000 });
  // The reader says it to the console, once for each try.
  expect(errors.splice(0).every((text) => /wasm/.test(text) || /ArrayBuffer/.test(text))).toBe(
    true,
  );
  await check(page);
  await page.context().unroute('**/*.wasm');
  await page.getByRole('status').filter({ hasText: 'The scanner' }).getByRole('button').click();
  await camera.show(await pictureOf(labelInView('41852963')));
  await expect(numberOf(page, 'PSA 41852963')).toBeVisible();

  await type(page, '0');
  await button(page, 'Next').click();
  await button(page.getByRole('dialog', { name: 'Really $0?' }), 'No').click();
  await expect(numberOf(page, 'PSA 41852963')).toBeVisible();
  await button(pad(page), 'Delete').click();
  await type(page, '5');
  await page.evaluate(() => {
    const stores = IDBObjectStore.prototype;
    const put = Object.getOwnPropertyDescriptor(stores, 'put') ?? {};
    Object.defineProperty(stores, 'put', {
      ...put,
      value: () => {
        throw new DOMException('Full', 'QuotaExceededError');
      },
    });
    addEventListener('room', () => Object.defineProperty(stores, 'put', put), { once: true });
  });
  await button(page, 'Next').click();
  await expect(page.getByText('This phone could not keep it.')).toBeVisible();
  await expect(page.getByLabel('Price')).toHaveValue('$5');
  await page.evaluate(() => dispatchEvent(new Event('room')));
  await button(page, 'Next').click();
  await expect(page.getByText('1 added')).toBeVisible();
  await expect.poll(async () => (await itemsOf(seller))[0]?.priceCents).toBe(500);

  // One card: its page opens.
  await button(page, 'Done').click();
  await expect(page.getByRole('heading', { name: 'Which card is it?' })).toBeVisible();
  await expect(page).toHaveURL(`/inventory/${(await itemsOf(seller))[0]?.id}`);
});

test('a shop opens with one tap, once email and phone are confirmed', async ({
  people,
  phoneNumber,
}) => {
  const person = await people.addPerson({ hasPhone: false });
  const page = await person.open('/sell');
  await expect(page.getByText('You can show 50 cards at the same time.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Scan a slab' })).toHaveCount(0);
  await check(page);
  // Looking at the page alone asks nobody for a phone number.
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await button(page, 'Open my shop').click();
  const sheet = page.getByRole('dialog');
  await sheet.getByRole('textbox').fill(phoneNumber);
  await button(sheet, 'Send the code').click();
  await sheet.getByLabel('Code', { exact: true }).fill('123456');
  await button(sheet, 'Go on').click();
  await expect(page.getByRole('link', { name: 'Scan a slab' })).toBeVisible();
  await expect(page.getByText('Where are you next?')).toBeVisible();
  await check(page);
  expect((await person.ask('GET /v1/me')).sellers).toHaveLength(1);
  // Whoever has no shop and opens the scanner by its address reads what is missing.
  const other = await people.addPerson();
  const theirs = await other.open('/sell/scan');
  await expect(theirs.getByText('Open your shop first.')).toBeVisible();
  await theirs.goto('/sell/type');
  await expect(theirs.getByText('Open your shop first.')).toBeVisible();
});

test('somebody who is wanted on a team joins it', async ({ people, world }) => {
  const seller = await people.addSeller({ displayName: 'Northside Cards' });
  await world.query("update app.seller_accounts set plan = 'team' where id = $1", [
    seller.sellerId,
  ]);
  const person = await people.addPerson();
  await seller.ask('POST /v1/seller/invites', { body: { email: person.email } });
  const page = await person.open('/sell');
  await expect(page.getByText('Northside Cards')).toBeVisible();
  await check(page);
  await button(page, 'Join').click();
  await expect(page.getByRole('link', { name: 'Scan a slab' })).toBeVisible();
  await expect(button(page, 'Join')).toHaveCount(0);
  const [shop] = (await person.ask('GET /v1/me')).sellers;
  expect(shop).toMatchObject({ sellerId: seller.sellerId, role: 'staff' });
});

test('an invite says what is true: they are on the team, also after a lost answer, or it is over', async ({
  people,
  world,
}) => {
  const seller = await people.addSeller({ displayName: 'Northside Cards' });
  await world.query("update app.seller_accounts set plan = 'team' where id = $1", [
    seller.sellerId,
  ]);
  const [friend, late] = [await people.addPerson(), await people.addPerson()];
  const invites = [];
  for (const { email } of [friend, late]) {
    invites.push(await seller.ask('POST /v1/seller/invites', { body: { email } }));
  }
  const page = await friend.open('/sell');
  const { done } = await loseAnswer(page, 'POST /v1/invites/{inviteId}/accept');
  await button(page, 'Join').click();
  await done;
  await expect(page.getByRole('link', { name: 'Scan a slab' })).toBeVisible();
  await expect(button(page, 'Join')).toHaveCount(0);
  await expect(page.locator('.note.bad')).toHaveCount(0);

  const other = await late.open('/sell');
  await expect(button(other, 'Join')).toBeVisible();
  await seller.ask('DELETE /v1/seller/invites/{inviteId}', {
    path: { inviteId: invites[1]?.id ?? '' },
  });
  await button(other, 'Join').click();
  await expect(other.getByText('This invite is used or over.')).toBeVisible();
  await expect(button(other, 'Join')).toHaveCount(0);
});

for (const [width, height, text] of [
  [320, 640, 100],
  [390, 844, 200],
  [844, 390, 100],
  [1_200, 850, 100],
] as const) {
  test(`every page of selling fits ${width} x ${height} with ${text}% text`, async ({ people }) => {
    const seller = await people.addSeller();
    const { id } = await people.addItem(seller, { costCents: 30_000, hasPhoto: true });
    const { id: unnamed } = await seller.ask('POST /v1/items', {
      body: { sellerId: seller.sellerId, slab: { grader: 'PSA', certNumber: '87654321' } },
    });
    const page = await seller.open('/health');
    const camera = await holdCamera(page);
    await page.setViewportSize({ width, height });
    const pages = {
      '/sell': 'Scan a sealed box',
      '/sell/type': 'It is not in the list',
      [`/inventory/${id}`]: 'Look it up at PSA',
      [`/inventory/${unnamed}`]: 'Same card as the last one',
      '/sell/scan': 'Use the phone’s camera',
    };
    for (const [path, word] of Object.entries(pages)) {
      await page.goto(path);
      await page.evaluate((size) => {
        document.documentElement.style.fontSize = `${size}%`;
      }, text);
      await expect(page.getByText(word).first()).toBeVisible();
      await check(page);
      await takePicture(page, `fit-${text}${path.replaceAll('/', '-').slice(0, 14)}`);
    }
    // The last one goes on: a slab is open.
    await button(page, 'Open the camera').click();
    await camera.show(await pictureOf(labelInView('41852963')));
    await expect(numberOf(page, 'PSA 41852963')).toBeVisible();
    await check(page);
    await takePicture(page, `fit-${text}-open`);
  });
}
