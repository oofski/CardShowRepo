import { rm } from 'node:fs/promises';
import { dirname } from 'node:path';

import type { Page } from '@playwright/test';

import type { Answer } from '../../apps/web/src/api/call.ts';
import {
  barcodeInView,
  filmSlabs,
  holdCamera,
  labelInView,
  pictureOf,
  slabInView,
  type TestCamera,
} from '../../apps/web/test/capture-camera.ts';
import { readEntries } from '../../apps/web/test/stock-waiting.ts';
import { code } from '../../apps/worker/test/slab/draw.ts';
import {
  check,
  cutConnection,
  expect as expectSoon,
  type Person,
  readCode,
  reopen,
  takePicture,
  test as base,
} from './person.ts';

// Looking up a slab that is not one's own. Nothing of it may become an item, and no code may open a page by itself.

/** The phone reads the codes itself, and a busy computer needs some seconds for that. */
const expect = expectSoon.configure({ timeout: 15_000 });

/** On the slabs that go by in front of the camera of the browser. */
const CERTS = ['41852963', '52963074'];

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

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const numberOf = (page: Page, name: string | RegExp) =>
  page.getByRole('heading', { level: 2, name });
const linkTo = (page: Page, grader: string) =>
  page.getByRole('link', { name: `Look it up at ${grader}`, exact: true });
const sheetOf = (page: Page) => page.getByRole('dialog', { name: 'Type the number' });

/** Everything that this phone asks of anybody: the kind, the address and what goes along. */
function watchSent(page: Page): string[] {
  const sent: string[] = [];
  page.context().on('request', (request) => {
    sent.push(`${request.method()} ${request.url()} ${request.postData() ?? ''}`);
  });
  return sent;
}

/** The page with a camera of ours. It is off, because nobody has tapped on anything. */
async function openWithCamera(page: Page) {
  const camera = await holdCamera(page);
  await page.goto('/look-up');
  await expect(button(page, 'Open the camera')).toBeVisible();
  return camera;
}

/** A slab that opens. The camera is given back at once, so nobody can wait for more of its pictures. */
const hold = async (camera: TestCamera, shapes: Parameters<typeof pictureOf>[0]) =>
  camera.show(await pictureOf(shapes), 0);

async function typeNumber(page: Page, grader: string, certNumber: string): Promise<void> {
  await button(page, 'Type the number').click();
  const sheet = sheetOf(page);
  await sheet.getByRole('button', { name: grader, exact: true }).click();
  await sheet.getByLabel('Certificate number').fill(certNumber);
  await sheet.getByRole('button', { name: 'Go on' }).click();
}

test('a visitor holds the camera over two slabs, and nothing is sent or kept', async ({ page }) => {
  const sent = watchSent(page);
  await page.goto('/cards');
  await page.getByRole('link', { name: 'Look up a slab' }).click();
  await expect(page).toHaveURL('/look-up');
  await expect(page.getByText('Nothing is saved.')).toBeVisible();
  await takePicture(page, 'look-up-camera');

  const seen: string[] = [];
  for (const turn of [1, 2]) {
    await expect(numberOf(page, /^PSA \d{8}$/)).toBeVisible();
    const certNumber = (await numberOf(page, /^PSA/).innerText()).replace('PSA ', '');
    seen.push(certNumber);
    const link = linkTo(page, 'PSA');
    await expect(link).toHaveAttribute('href', `https://www.psacard.com/cert/${certNumber}`);
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    await expect(page.getByText('A number that fits is no proof')).toBeVisible();
    // The camera is given back while nobody needs it.
    await expect(page.locator('video')).toHaveCount(0);
    await check(page);
    if (turn === 1) await takePicture(page, 'look-up-found');
    // The camera begins with the same slab again. It was dealt with, so the other one opens.
    if (turn === 1) await button(page, 'Look up another').click();
  }
  expect(seen.toSorted()).toEqual(CERTS);

  expect(sent.join('\n')).not.toMatch(/scan\/cert|psacard/);
  expect(sent.filter((one) => !/^(?:GET|HEAD|OPTIONS) /.test(one))).toEqual([]);
  expect(sent.join('\n')).not.toMatch(new RegExp(CERTS.join('|')));
  expect(await readEntries(page)).toEqual([]);
  expect(page.context().pages()).toHaveLength(1);
});

test('a seller looks up a slab from the page for selling, and has no new item', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const page = await seller.open('/sell');
  const sent = watchSent(page);
  const link = page.getByRole('link', { name: /^Look up a slab/ });
  await expect(link).toContainText('Only to look. Nothing is saved');
  await link.click();
  await expect(numberOf(page, /^PSA \d{8}$/)).toBeVisible();
  await button(page, 'Back').click();
  await expect(page).toHaveURL('/sell');
  expect(await readEntries(page)).toEqual([]);
  const { items } = await seller.ask('GET /v1/items', { query: { sellerId: seller.sellerId } });
  expect(items).toEqual([]);
  expect(sent.join('\n')).not.toMatch(/scan\/cert|POST \S+\/v1\/items/);

  // Whoever has no shop finds it there too.
  const other = await people.addPerson();
  const theirs = await other.open('/sell');
  await expect(theirs.getByRole('button', { name: 'Open my shop' })).toBeVisible();
  await theirs.getByRole('link', { name: /^Look up a slab/ }).click();
  await expect(theirs).toHaveURL('/look-up');
});

test('a code that is none of a slab shows nothing, and is never opened, kept or sent', async ({
  page,
}) => {
  const sent = watchSent(page);
  const said: string[] = [];
  page.on('console', (message) => said.push(message.text()));
  const camera = await openWithCamera(page);
  await button(page, 'Open the camera').click();
  for (const text of [
    'WIFI:T:WPA;S:Hall;P:hidden-word;;',
    'https://hidden-word.example/cert/41852963',
    'https://hidden-word-psacard.com/cert/41852963',
  ]) {
    const since = (await camera.read()).length;
    const shapes = slabInView(code({ type: 'qrcode', text, x: 450, y: 5 }), 'code');
    await camera.show(await pictureOf(shapes));
    const isRead = (one: string) => one.includes(text);
    await expect
      .poll(async () => (await camera.read()).slice(since).filter(isRead).length)
      .toBeGreaterThan(5);
    await expect(page.getByRole('heading')).toHaveText(['Look up a slab']);
  }
  // It says by itself how to go on.
  await expect(page.getByText('No luck? Type the number that you see.')).toBeVisible();

  await hold(camera, labelInView('41852963'));
  await expect(numberOf(page, 'PSA 41852963')).toBeVisible();
  const kept = await page.evaluate(() =>
    JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)]),
  );
  expect(kept).toContain('41852963');
  const all = [kept, await page.content(), ...sent, ...said].join(' ');
  expect(all).not.toContain('hidden-word');
  expect(page.context().pages()).toHaveLength(1);
});

test('a bare number needs its grader, each time', async ({ page }) => {
  const camera = await openWithCamera(page);
  await button(page, 'Open the camera').click();
  // Older labels of PSA have zeros in front, and its page does not know them.
  await hold(camera, barcodeInView('0041852963'));
  await expect(numberOf(page, '0041852963')).toBeVisible();
  const graders = page.getByRole('group', { name: 'Who graded it?' });
  // TAG has no such numbers.
  await expect(graders.getByRole('button')).toHaveText(['PSA', 'BGS', 'SGC', 'CGC']);
  await expect(page.getByRole('link', { name: /^Look it up/ })).toHaveCount(0);
  await check(page);
  await takePicture(page, 'look-up-grader');
  await graders.getByRole('button', { name: 'PSA' }).click();
  await expect(numberOf(page, 'PSA 41852963')).toBeVisible();
  await expect(linkTo(page, 'PSA')).toHaveAttribute(
    'href',
    'https://www.psacard.com/cert/41852963',
  );

  // The next slab in the hall can be of anybody.
  await button(page, 'Look up another').click();
  await button(page, 'Open the camera').click();
  await hold(camera, barcodeInView('0012345678'));
  await expect(numberOf(page, '0012345678')).toBeVisible();
  await graders.getByRole('button', { name: 'BGS' }).click();
  await expect(numberOf(page, 'BGS 0012345678')).toBeVisible();
  await expect(linkTo(page, 'BGS')).toHaveAttribute('href', /item_type=BGS&item_id=0012345678$/);
});

test('a slab of SGC that still lies there does not open again, and the next one does', async ({
  page,
}) => {
  const camera = await openWithCamera(page);
  await button(page, 'Open the camera').click();
  // Its barcode has no hyphen, and its number has one.
  await hold(camera, barcodeInView('1234567890'));
  await expect(numberOf(page, '1234567890')).toBeVisible();
  await button(page, 'SGC').click();
  await expect(numberOf(page, 'SGC 1234567-890')).toBeVisible();

  await button(page, 'Look up another').click();
  const since = (await camera.read()).length;
  await button(page, 'Open the camera').click();
  // As often as it would take to open three times.
  await expect
    .poll(async () => {
      const read = (await camera.read()).slice(since);
      return read.filter((one) => one.includes('1234567890')).length;
    })
    .toBeGreaterThan(9);
  await expect(page.getByRole('heading')).toHaveText(['Look up a slab']);
  await hold(camera, barcodeInView('4123456001'));
  await expect(numberOf(page, '4123456001')).toBeVisible();
});

test('without the camera: a photo from the phone and typing, and the result is still there later', async ({
  page,
}) => {
  const camera = await openWithCamera(page);
  await camera.refuse('NotAllowedError');
  await button(page, 'Open the camera').click();
  await expect(page.getByRole('main').getByRole('alert')).toContainText('The camera is blocked');
  await check(page);
  const take = async (buffer: Buffer) =>
    page
      .getByLabel('Use the phone’s camera')
      .setInputFiles({ name: 'photo.jpg', mimeType: 'image/jpeg', buffer });
  await take(await pictureOf([]));
  await expect(page.getByText('We cannot read a code in this photo.')).toBeVisible();
  await take(await pictureOf(labelInView('41852963')));
  await expect(numberOf(page, 'PSA 41852963')).toBeVisible();

  // An iPhone throws the app away while somebody reads the page of the grader.
  await page.reload();
  await expect(numberOf(page, 'PSA 41852963')).toBeVisible();
  await expect(linkTo(page, 'PSA')).toHaveAttribute(
    'href',
    'https://www.psacard.com/cert/41852963',
  );
  expect(new URL(page.url()).search).toBe('');
  expect((await camera.tracks()).asked).toBe(0);
  await button(page, 'Look up another').click();
  await expect(numberOf(page, /./)).toHaveCount(0);
  await page.reload();
  await expect(button(page, 'Open the camera')).toBeVisible();

  await button(page, 'Type the number').click();
  await sheetOf(page).getByLabel('Certificate number').fill('F6396638');
  await sheetOf(page).getByRole('button', { name: 'Go on' }).click();
  await expect(sheetOf(page).getByText('Who graded this slab?')).toBeVisible();
  await sheetOf(page).getByRole('button', { name: 'TAG' }).click();
  await sheetOf(page).getByRole('button', { name: 'Go on' }).click();
  await expect(numberOf(page, 'TAG F6396638')).toBeVisible();
  await expect(linkTo(page, 'TAG')).toHaveAttribute(
    'href',
    'https://my.taggrading.com/card/F6396638',
  );

  // Whoever goes on in the app comes back for the next slab, and not for the one from before.
  await page.reload();
  await expect(numberOf(page, 'TAG F6396638')).toBeVisible();
  await button(page, 'Back').click();
  await expect(page).toHaveURL('/cards');
  await page.getByRole('link', { name: 'Look up a slab' }).click();
  await expect(button(page, 'Open the camera')).toBeVisible();
  await expect(numberOf(page, /./)).toHaveCount(0);

  // Whatever else stands there is no slab.
  for (const other of ['PSA 123', 'XYZ 41852963', 'PSA https://evil.example', '{}', 'PSA']) {
    await page.evaluate((text) => sessionStorage.setItem('look-up', text), other);
    await page.reload();
    await expect(button(page, 'Open the camera')).toBeVisible();
    await expect(numberOf(page, /./)).toHaveCount(0);
  }
});

test('whoever has opened the page once can use it without a connection', async ({
  page: first,
}) => {
  await openWithCamera(first);
  // The reader of codes comes last, and only for whoever wants to scan.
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
  const camera = await openWithCamera(page);
  await expect(page.getByText('No connection.')).toBeVisible();
  await typeNumber(page, 'CGC', '4123456001');
  await expect(numberOf(page, 'CGC 4123456001')).toBeVisible();
  await expect(linkTo(page, 'CGC')).toHaveAttribute(
    'href',
    'https://www.cgccards.com/certlookup/4123456001/',
  );
  await button(page, 'Look up another').click();
  await button(page, 'Open the camera').click();
  await hold(camera, labelInView('41852963'));
  await expect(numberOf(page, 'PSA 41852963')).toBeVisible();
});

test('SGC has only a form, so its number can be copied: here, on a card and in a form', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const slab = { grader: 'SGC', certNumber: '1234567-890', grade: '10' } as const;
  const card = await people.addItem(seller, { slab });
  const other = await people.addItem(seller);
  const page = await seller.open('/look-up');
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  const copyAndCheck = async () => {
    await expect(linkTo(page, 'SGC')).toHaveAttribute(
      'href',
      'https://www.gosgc.com/cert-code-lookup',
    );
    await expect(page.getByText('SGC asks for the number on its page.')).toBeVisible();
    await page.evaluate(() => navigator.clipboard.writeText('nothing'));
    await button(page, 'Copy the number').click();
    await expect(page.getByText('The number is copied.')).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('1234567-890');
    await check(page);
  };
  await typeNumber(page, 'SGC', '1234567890');
  await expect(numberOf(page, 'SGC 1234567-890')).toBeVisible();
  await copyAndCheck();
  await takePicture(page, 'look-up-sgc');

  await page.goto(`/items/${card.id}`);
  await copyAndCheck();
  await expect(page.getByText('fakes copy real numbers. Compare the photo.')).toBeVisible();
  await page.goto(`/inventory/${card.id}`);
  await copyAndCheck();
  // Everybody else has a page for each slab.
  await page.goto(`/items/${other.id}`);
  await expect(linkTo(page, 'PSA')).toBeVisible();
  await expect(button(page, 'Copy the number')).toHaveCount(0);
});

const addIt = (page: Page) => button(page, 'Add to my shop');
const PAGE_OF_SCANNER = { name: 'Scan slabs', level: 1 } as const;
/** Everything that a shop has, as the API knows it. */
const itemsOf = async (seller: Person, sellerId = seller.sellerId) =>
  (await seller.ask('GET /v1/items', { query: { sellerId } })).items;

async function signIn(page: Page, { email }: Person): Promise<void> {
  await page.getByLabel('Email').fill(email);
  await button(page, 'Send the code').click();
  const field = page.getByLabel('Code', { exact: true });
  await field.waitFor();
  await field.fill(await readCode(email));
  await button(page, 'Go on').click();
}
/** Neither on the page for selling, which is open, nor in the scanner. */
async function nothingWaits(page: Page): Promise<void> {
  await expect(page.getByRole('link', { name: /^Scan a slab/ })).toBeVisible();
  await expect(page.getByText(/waits\./)).toHaveCount(0);
  await holdCamera(page); // it can be on by itself in a test, and would find the slabs of the film
  await page.goto('/sell/scan');
  await expect(page.getByRole('heading', PAGE_OF_SCANNER)).toBeVisible();
  await expect(button(page, 'Type the number')).toBeVisible();
  await expect(numberOf(page, /./)).toHaveCount(0);
}

test('a shop adds the slab that it looked up, and there is no item before "Next"', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const page = await seller.open('/look-up');
  await typeNumber(page, 'PSA', '0041852963');
  await expect(numberOf(page, 'PSA 41852963')).toBeVisible();
  await addIt(page).click();
  await expect(page).toHaveURL('/sell/scan');
  await expect(page.getByRole('heading', PAGE_OF_SCANNER)).toBeVisible();
  // As the scanner shows one that it has read itself, and without the camera.
  await expect(numberOf(page, 'PSA 41852963')).toBeVisible();
  await expect(page.locator('video')).toHaveCount(0);
  await expect(button(page, 'Open the camera')).toHaveCount(0);
  await expect(button(page, 'Next')).toBeEnabled();
  await check(page);
  await takePicture(page, 'look-up-to-shop');
  expect(await readEntries(page)).toEqual([]);
  expect(await itemsOf(seller)).toEqual([]);

  await page.getByRole('group', { name: 'Grade' }).getByRole('button', { name: '9' }).click();
  for (const key of '65') await button(page, key).click();
  await button(page, 'Next').click();
  await expect(page.getByText('1 added')).toBeVisible();
  await expect(numberOf(page, /./)).toHaveCount(0);
  await expect(button(page, 'Open the camera')).toBeVisible();
  await expect.poll(async () => (await itemsOf(seller)).length).toBe(1);
  const [item] = await itemsOf(seller);
  expect(item).toMatchObject({
    slab: { grader: 'PSA', certNumber: '41852963', grade: '9' },
    priceCents: 6_500,
    visibility: 'private',
  });

  // The same one again: the scanner says it as always, and nothing new comes of it.
  await page.goto('/look-up');
  await typeNumber(page, 'PSA', '41852963');
  await addIt(page).click();
  await expect(page.getByText('You have this one.')).toBeVisible();
  await expect(button(page, 'Next')).toHaveCount(0);
  expect(await itemsOf(seller)).toHaveLength(1);
});

test('a slab that is not added is forgotten: when it is closed, and when the page loads again', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const page = await seller.open('/look-up');
  const nothingIsOpen = async () => {
    await expect(button(page, 'Type the number')).toBeVisible();
    await expect(page.getByRole('heading', PAGE_OF_SCANNER)).toBeVisible();
    await expect(numberOf(page, /./)).toHaveCount(0);
  };
  await typeNumber(page, 'CGC', '4123456001');
  await addIt(page).click();
  await expect(numberOf(page, 'CGC 4123456001')).toBeVisible();
  await button(page, 'Do not add it').click();
  await nothingIsOpen();
  await expect(button(page, 'Open the camera')).toBeVisible();
  await page.reload();
  await nothingIsOpen();

  await page.goto('/look-up');
  await typeNumber(page, 'CGC', '4123456001');
  await addIt(page).click();
  // The page before has the same number on it, and until the scanner is there the slab still waits.
  await expect(button(page, 'Next')).toBeVisible();
  await expect(numberOf(page, 'CGC 4123456001')).toBeVisible();
  await page.reload();
  await nothingIsOpen();
  await page.goto('/sell');
  await expect(page.getByRole('link', { name: /^Scan a slab/ })).toBeVisible();
  await expect(page.getByText(/waits\./)).toHaveCount(0);
  expect(await readEntries(page)).toEqual([]);
  expect(await itemsOf(seller)).toEqual([]);
});

test('a key that is held or pressed twice adds nothing, and the price comes from the keyboard', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const page = await seller.open('/look-up');
  await page.setViewportSize({ width: 1_440, height: 900 });
  const price = page.getByLabel('Price');
  await typeNumber(page, 'PSA', '41852963');
  await addIt(page).focus();
  await page.keyboard.down('Enter');
  await expect(price).toBeFocused();
  // Until somebody lets go of it, a browser says the same key again and again.
  await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  await page.keyboard.press('Enter');
  await page.keyboard.type('65');
  await expect(price).toHaveValue('$65');
  await expect(numberOf(page, 'PSA 41852963')).toBeVisible();
  expect(await readEntries(page)).toEqual([]);
  await page.keyboard.press('Enter');
  await expect(page.getByText('1 added')).toBeVisible();

  // One that was typed into the scanner: a key that is held does nothing either, and it would be there without a price.
  await button(page, 'Type the number').click();
  await sheetOf(page).getByRole('button', { name: 'PSA', exact: true }).click();
  await sheetOf(page).getByLabel('Certificate number').fill('52963074');
  await page.keyboard.down('Enter');
  await expect(price).toBeFocused();
  await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  await page.keyboard.type('7');
  await page.keyboard.press('Enter');
  await expect(page.getByText('2 added')).toBeVisible();
  // For this one the next press is enough, as always.
  await button(page, 'Type the number').click();
  await sheetOf(page).getByLabel('Certificate number').fill('60000001');
  await page.keyboard.press('Enter');
  await expect(price).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByText('3 added')).toBeVisible();
  const numbersAndPrices = async () =>
    (await itemsOf(seller)).map(({ slab, priceCents }) => `${slab?.certNumber} ${priceCents}`);
  await expect
    .poll(async () => (await numbersAndPrices()).toSorted())
    .toEqual(['41852963 6500', '52963074 700', '60000001 null']);
});

test('a second tap on "Add to my shop" types no price', async ({ people }) => {
  const seller = await people.addSeller();
  const page = await seller.open('/look-up');
  for (const [width, height, key, reducedMotion] of [
    [390, 844, '2', 'no-preference'],
    [844, 390, '1', 'no-preference'],
    // Whoever wants no movement gets it just as suddenly.
    [1_440, 900, '5', 'reduce'],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ reducedMotion });
    await page.goto('/look-up');
    await typeNumber(page, 'PSA', '41852963');
    await expect(addIt(page)).toBeVisible();
    // The finger comes down again as soon as the number pad is there, on whichever key has come to lie below it.
    const { x, y, hit } = await addIt(page).evaluate(async (element, words) => {
      if (element instanceof HTMLElement) element.click();
      while (!document.querySelector('.pad')) await new Promise(requestAnimationFrame);
      const keys = [...document.querySelectorAll('.pad button')];
      const box = keys.find((one) => one.textContent === words)?.getBoundingClientRect();
      if (box === undefined) throw new Error(`No ${words}`);
      const [x, y] = [box.left + box.width / 2, box.top + box.height / 2];
      const hit = document.elementFromPoint(x, y)?.closest('button');
      return { x, y, hit: hit?.textContent };
    }, key);
    expect(hit).toBeUndefined();
    await expect(page.getByLabel('Price')).toBeFocused();
    // Whoever has seen the number pad uses it with the same tap.
    await expect
      .poll(() =>
        page.evaluate(
          ([left = 0, top = 0]) =>
            document.elementFromPoint(left, top)?.closest('button')?.textContent,
          [x, y],
        ),
      )
      .toBe(key);
    await page.touchscreen.tap(x, y);
    await expect(page.getByLabel('Price')).toHaveValue(`$${key}`);
  }
});

test('whoever looks up another slab has forgotten the one before', async ({ page, people }) => {
  const seller = await people.addSeller();
  await page.goto('/look-up');
  await typeNumber(page, 'CGC', '4123456001');
  await addIt(page).click();
  await expect(page).toHaveURL('/sign-in?next=%2Fsell%2Fscan');
  await page.goto('/look-up');
  await typeNumber(page, 'PSA', '41852963');
  await expect(numberOf(page, 'PSA 41852963')).toBeVisible();

  await page.goto('/sign-in?next=/sell');
  await signIn(page, seller);
  await nothingWaits(page);
});

test('the next person on this phone hears nothing of the slab of the one before', async ({
  page,
  people,
}) => {
  test.setTimeout(120_000); // two people sign in by code
  const [first, second] = [await people.addPerson(), await people.addSeller()];
  await page.goto('/look-up');
  await typeNumber(page, 'CGC', '4123456001');
  await addIt(page).click();
  await expect(page).toHaveURL('/sign-in?next=%2Fsell%2Fscan');
  await signIn(page, first);
  await expect(page.getByText('Open your shop first. It is free.')).toBeVisible();
  await page.goto('/account');
  await button(page, 'Sign out').click();
  await expect(page).toHaveURL('/cards');

  await page.goto('/sign-in?next=/sell');
  await signIn(page, second);
  await nothingWaits(page);
});

test('a slab that has waited for too long is not offered any more', async ({ people }) => {
  const seller = await people.addSeller();
  const page = await seller.open('/sell');
  await page.evaluate(() => sessionStorage.setItem('passed-on', `PSA 41852963 ${Date.now()}`));
  await page.reload();
  await expect(page.getByText('PSA 41852963 waits.')).toBeVisible();
  // The page stays open until the hour is over.
  await page.evaluate(() => {
    const [grader, certNumber, at, ...rest] = (sessionStorage.getItem('passed-on') ?? '').split(
      ' ',
    );
    const before = Number(at) - 60 * 60_000;
    sessionStorage.setItem('passed-on', [grader, certNumber, before, ...rest].join(' '));
  });
  await page.getByText('Add it now').click();
  await expect(page.getByText(/waits\./)).toHaveCount(0);
  await expect(page).toHaveURL('/sell');
});

test('somebody without a shop opens one, and the slab waits for them', async ({ people }) => {
  const person = await people.addPerson();
  const page = await person.open('/look-up');
  await typeNumber(page, 'PSA', '41852963');
  await addIt(page).click();
  await expect(page).toHaveURL('/sell/scan');
  await expect(page.getByText('Open your shop first. It is free.')).toBeVisible();
  await page.getByRole('link', { name: 'Open my shop' }).click();
  await expect(page.getByRole('heading', { name: 'Sell your cards' })).toBeVisible();
  await expect(page.getByText(/waits\./)).toHaveCount(0);
  await button(page, 'Open my shop').click();
  await expect(page.getByText('PSA 41852963 waits.')).toBeVisible();
  await check(page);
  await takePicture(page, 'look-up-waits');

  // It is no box, so the scanner for those knows nothing of it.
  await page.getByRole('link', { name: 'Scan a sealed box' }).click();
  await expect(page.getByRole('heading', { name: 'Scan boxes' })).toBeVisible();
  await expect(button(page, 'Type the number')).toBeVisible();
  await expect(numberOf(page, /./)).toHaveCount(0);
  await button(page, 'Close').click();
  await button(page, 'Add it now').click();
  await expect(numberOf(page, 'PSA 41852963')).toBeVisible();
  await expect(page.locator('video')).toHaveCount(0);
  const { sellers } = await person.ask('GET /v1/me');
  const sellerId = sellers[0]?.sellerId ?? '';
  expect(await itemsOf(person, sellerId)).toEqual([]);
  await button(page, 'Next').click();
  await expect(page.getByText('1 added')).toBeVisible();
  await expect
    .poll(async () => (await itemsOf(person, sellerId)).map(({ slab }) => slab?.certNumber))
    .toEqual(['41852963']);
  // It has been dealt with.
  await page.goto('/sell');
  await expect(page.getByRole('link', { name: /^Scan a slab/ })).toBeVisible();
  await expect(page.getByText(/waits\./)).toHaveCount(0);
});

test('a seller signs in on the way, and hears that the slab is there already', async ({
  page,
  people,
}) => {
  const seller = await people.addSeller();
  const slab = { grader: 'PSA', certNumber: '41852963', grade: '10' } as const;
  await people.addItem(seller, { slab });
  await page.goto('/look-up');
  await typeNumber(page, 'PSA', '41852963');
  await addIt(page).click();
  await expect(page).toHaveURL('/sign-in?next=%2Fsell%2Fscan');
  await signIn(page, seller);
  await expect(page).toHaveURL('/sell/scan');
  await expect(numberOf(page, 'PSA 41852963')).toBeVisible();
  // This phone gets the cards of the shop only now.
  await expect(page.getByText('You have this one.')).toBeVisible();
  expect(await itemsOf(seller)).toHaveLength(1);
});

const PLACE = 'Look up sold prices';
const placesOf = (page: Page) => page.getByRole('link', { name: PLACE, exact: true });
const wordsOf = (page: Page) => page.getByText(/^Type this there:/);
const gradeOf = (page: Page) => page.getByLabel('Grade', { exact: true });
const search = async (page: Page, words: string) => {
  await page.getByLabel('Search the list of cards').fill(words);
  await page.keyboard.press('Enter');
};

/** Only sales over the app count, and they need payments, so they come from us here. Gives what was asked for. */
async function makeUpSales(page: Page): Promise<string[]> {
  const asked: string[] = [];
  await page.route(/\/v1\/cards\/[^/]+\/comps\b/, async (route) => {
    const { searchParams } = new URL(route.request().url());
    const [grader, grade] = [searchParams.get('grader'), searchParams.get('grade') ?? ''];
    asked.push(`${grader} ${grade}`);
    const answer = await route.fetch();
    const comps = (await answer.json()) as Answer<'GET /v1/cards/{cardId}/comps'>;
    const sales = [410, 395].map((dollars, index) => ({
      source: 'own' as const,
      slab: { grader: 'PSA' as const, grade },
      totalCents: dollars * 100,
      soldOn: `2026-12-0${8 - index}`,
    }));
    await route.fulfill({ response: answer, json: { ...comps, sales, count: 2 } });
  });
  return asked;
}

test('what it sold for: a card of the list, always for one grade', async ({ page, people }) => {
  const seller = await people.addSeller();
  const { player } = await people.addItem(seller);
  const asked = await makeUpSales(page);
  await page.goto('/look-up');
  await typeNumber(page, 'PSA', '41852963');
  await expect(numberOf(page, 'What it sold for')).toBeVisible();
  await search(page, player);
  await page.getByRole('button', { name: player }).click();
  await expect(gradeOf(page)).toHaveValue('');
  await expect(gradeOf(page).getByRole('option').first()).toHaveText('Choose the grade');
  await expect(placesOf(page)).toHaveCount(0);
  await check(page);
  expect(asked).toEqual([]);

  await gradeOf(page).selectOption('9');
  await expect(page.getByText(/^2 sales on Dealt Cards in the last 365 days\./)).toBeVisible();
  await expect(page.getByRole('term')).toHaveText([/^PSA 9, /, /^PSA 9, /]);
  await expect(page.getByRole('definition')).toHaveText(['$410', '$395']);
  await expect(placesOf(page)).toHaveCount(2);
  await expect(wordsOf(page)).toHaveText(new RegExp(`${player}.* PSA 9$`));
  await check(page);
  await takePicture(page, 'look-up-sold');
  await gradeOf(page).selectOption('10');
  await expect(page.getByRole('term')).toHaveText([/^PSA 10, /, /^PSA 10, /]);
  await expect(wordsOf(page)).toHaveText(/ PSA 10$/);
  expect(asked).toEqual(['PSA 9', 'PSA 10']);

  // It was the wrong one.
  await button(page, 'It is another one').click();
  await expect(page.getByLabel('Search the list of cards')).toBeVisible();
  await expect(placesOf(page)).toHaveCount(0);
  await expect(page.getByRole('term')).toHaveCount(0);
});

test('a seller goes on to the market of the card, in the grade of the slab, and a visitor has no such way', async ({
  page,
  people,
}) => {
  const seller = await people.addSeller();
  const { player } = await people.addItem(seller);
  const way = (on: Page) => on.getByRole('link', { name: 'See the market', exact: true });
  const find = async (on: Page) => {
    await on.goto('/look-up');
    await typeNumber(on, 'PSA', '41852963');
    await search(on, player);
    await on.getByRole('button', { name: player }).click();
    await gradeOf(on).selectOption('10');
    await expect(placesOf(on)).toHaveCount(2);
  };
  const own = await seller.open('/inventory');
  await find(own);
  await expect(way(own)).toHaveAttribute('href', /^\/cards\/[\da-f-]{36}\?grader=PSA&grade=10$/);
  await check(own);
  await way(own).click();
  await expect(own.getByRole('heading', { level: 1 })).toHaveText(player);
  await expect(own.getByRole('main').getByText('$420').first()).toBeVisible();

  await find(page);
  await expect(way(page)).toHaveCount(0);
});

test('what it sold for: a card that is not in the list, and nobody hears what was typed', async ({
  page,
}) => {
  const sent = watchSent(page);
  await page.goto('/look-up');
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await typeNumber(page, 'BGS', '0012345678');
  await search(page, 'Quartermain');
  await expect(page.getByText('No card fits.')).toBeVisible();
  const since = sent.length;
  await button(page, 'It is not in the list').click();
  const field = page.getByLabel('Player, year, set and number');
  await field.fill('Topps "Okonjo" -1986 (topps) & #57');
  await expect(gradeOf(page).getByRole('option').first()).toHaveText('Choose the grade');
  await expect(placesOf(page)).toHaveCount(0);
  await expect(wordsOf(page)).toHaveCount(0);

  await gradeOf(page).selectOption('10 Black Label');
  await expect(placesOf(page)).toHaveCount(2);
  const [ebay, fanatics] = [placesOf(page).first(), placesOf(page).last()];
  await expect(ebay).toHaveAccessibleDescription('eBay');
  await expect(ebay).toHaveAttribute(
    'href',
    'https://www.ebay.com/sch/i.html?_nkw=Topps+Okonjo+1986+%26+%2357+BGS+10+Black+Label&LH_Sold=1&LH_Complete=1',
  );
  await expect(fanatics).toHaveAccessibleDescription('Fanatics Collect');
  await expect(fanatics).toHaveAttribute('href', 'https://sales-history.fanaticscollect.com/');
  for (const place of [ebay, fanatics]) {
    await expect(place).toHaveAttribute('target', '_blank');
    await expect(place).toHaveAttribute('rel', 'noopener noreferrer');
  }
  const words = 'Topps Okonjo 1986 & #57 BGS 10 Black Label';
  await expect(wordsOf(page)).toHaveText(`Type this there: ${words}`);
  await button(page, 'Copy the words').click();
  await expect(page.getByText('The words are copied.')).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(words);
  await check(page);
  await takePicture(page, 'look-up-sold-typed');

  // Only signs are no words. The grade alone would find every card.
  await field.fill('"" -');
  await expect(placesOf(page)).toHaveCount(0);
  await field.fill('Okonjo');
  await expect(placesOf(page)).toHaveCount(2);

  // What they have searched for in our list is all that was sent, and nothing is kept.
  expect(sent.slice(since).join('\n')).not.toMatch(/Okonjo|1986|comps|ebay|fanatics/i);
  expect(sent.join('\n')).not.toMatch(/Okonjo|12345678/);
  expect(sent.filter((one) => !/^(?:GET|HEAD|OPTIONS) /.test(one))).toEqual([]);
  const kept = await page.evaluate(() =>
    JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)]),
  );
  expect(kept).not.toContain('Okonjo');
  expect(await readEntries(page)).toEqual([]);
  expect(page.context().pages()).toHaveLength(1);
  await page.reload();
  await expect(numberOf(page, 'BGS 0012345678')).toBeVisible();
  await expect(page.getByLabel('Search the list of cards')).toBeVisible();
});

for (const [width, height, text] of [
  [320, 568, 100],
  [390, 844, 200],
  [844, 390, 100],
  [1_440, 900, 100],
] as const) {
  test(`with the keyboard alone, it fits ${width} x ${height} with ${text}% text`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await openWithCamera(page);
    await page.evaluate((percent) => {
      document.documentElement.style.fontSize = `${percent}%`;
    }, text);
    await check(page);
    await takePicture(page, `look-up-fit-${text}`);
    await button(page, 'Type the number').focus();
    await page.keyboard.press('Enter');
    await expect(sheetOf(page).getByRole('heading')).toBeFocused();
    await sheetOf(page).getByRole('button', { name: 'CGC' }).focus();
    await page.keyboard.press('Space');
    await page.keyboard.press('Tab'); // past TAG
    await page.keyboard.press('Tab');
    await expect(sheetOf(page).getByLabel('Certificate number')).toBeFocused();
    await page.keyboard.type('1234567890123');
    await check(page);
    await page.keyboard.press('Enter');
    await expect(numberOf(page, 'CGC 1234567890123')).toBeVisible();
    // The button that opened the sheet has gone, and a screen reader goes on at the top of the page.
    await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
    await check(page);
    await takePicture(page, `look-up-fit-${text}-found`);
    await button(page, 'Look up another').focus();
    await page.keyboard.press('Enter');
    await expect(button(page, 'Type the number')).toBeVisible();
  });
}
