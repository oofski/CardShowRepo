import { readdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';

import type { Page } from '@playwright/test';
import { prepareZXingModule, readBarcodes } from 'zxing-wasm/reader';

import {
  check,
  expect as quickExpect,
  loseAnswer,
  type Person,
  refuse,
  reopen,
  takePicture,
  test,
  type World,
} from './person.ts';
import { BUILT_APP } from './web.ts';

// Running a shop: a list of cards, tables at shows, the team and the money. payments-on.spec.ts has plans and payouts.

// Nothing on these pages loads again by itself. So a longer wait hides nothing, and a slow machine can need one to open a
// page: the app starts, and then asks who somebody is, and then for the page.
const expect = quickExpect.configure({ timeout: 20_000 });

const HOUR = 60 * 60_000;
const letters = () => crypto.randomUUID().replaceAll(/[\d-]/g, '');
const at = (hours: number) => new Date(Date.now() + hours * HOUR);

const IMPORT = 'POST /v1/items/import';
/** What the page sends to add a list, with whether it only looks through it. */
function importsOf(page: Page): ('look' | 'add')[] {
  const sent: ('look' | 'add')[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (request.method() !== 'POST' || url.pathname !== '/v1/items/import') return;
    sent.push(url.searchParams.get('dryRun') === 'true' ? 'look' : 'add');
  });
  return sent;
}
/** The size of the letters that somebody has chosen in their phone. */
const setText = (page: Page, percent: number) =>
  page.evaluate((size) => {
    document.documentElement.style.fontSize = `${size}%`;
  }, percent);
const chooseFile = (page: Page, text: string | Buffer, name = 'cards.csv') =>
  page.getByLabel('File with your list').setInputFiles({
    name,
    mimeType: 'text/csv',
    buffer: typeof text === 'string' ? Buffer.from(text) : text,
  });
/** A list with one card that no other list has. */
const oneCard = () =>
  `Sport,Brand,Year,Set,Card Number,Player,Price\nGolf,Topps,2024,Chrome ${letters()},1,Ty Reed,90`;
const itemsOf = async (person: Person) =>
  (await person.ask('GET /v1/items', { query: { sellerId: person.sellerId, limit: 100 } })).items;

/** An admin gives it, as long as nobody can buy one. */
const givePlan = (world: World, seller: Person, plan: 'seller' | 'team') =>
  world.query('update app.seller_accounts set granted_plan = $2, plan = $2 where id = $1', [
    seller.sellerId,
    plan,
  ]);

test('a list with mistakes says the row and the column, and is added once it is right', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const page = await seller.open('/sell/import');
  const sent = importsOf(page);
  const set = `Chrome ${letters()}`;
  await expect(page.getByText('Only you see what a card cost.')).toBeVisible();
  await check(page);

  await chooseFile(
    page,
    'Brand,Year,Set,Card Number,Player,Price\n' +
      `Topps,2024,${set},1,Marcus Vale,abc\n` +
      `Topps,24-,${set},2,Dre Holloway,45\n` +
      `Topps,2024,${set},3,,45\n`,
  );
  await expect(page.getByText('5 cells need a correction. Nothing was added yet.')).toBeVisible();
  for (const line of [
    'Row 2, Price: This is not a price. Write 45 or 45.50.',
    'Row 4, Player: This cell is empty.',
    'Rows 2 to 4, Sport: This cell is empty.',
  ]) {
    await expect(page.getByText(line, { exact: true })).toBeVisible();
  }
  await check(page);

  // The sport of all of them is chosen right there, and the same list is looked through again.
  await page.getByLabel('Which sport is it?').selectOption('Baseball');
  await expect(page.getByText('3 cells need a correction.')).toBeVisible();
  await expect(page.getByText('Row 3, Year: Write 2024 or 2024-25.')).toBeVisible();
  await expect(page.getByLabel('Which sport is it?')).toBeHidden();

  const right =
    'Brand,Year,Set,Card Number,Player,Price,Cost,Notes\n' +
    `Topps,2024,${set},1,Marcus Vale,45.50,"1,020",mine\n` +
    `Topps,2024,${set},2,Dre Holloway,ask,,\n`;
  await chooseFile(page, right);
  // The form is gone, and a screen reader goes on with what was found.
  await expect(page.getByRole('heading', { name: 'We found 2 cards.' })).toBeFocused();
  await expect(page.getByText('We did not use: Notes')).toBeVisible();
  await expect(
    page.getByText('Where your list does not name the sport, it is Baseball.'),
  ).toBeVisible();
  await check(page);
  expect(await itemsOf(seller)).toEqual([]);
  expect(sent).toEqual(['look', 'look', 'look']);

  await page.getByRole('button', { name: 'Add 2 cards' }).click();
  await expect(page.getByText('2 cards added. Buyers do not see them')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open my inventory' })).toHaveAttribute(
    'href',
    '/inventory',
  );
  expect(sent).toEqual(['look', 'look', 'look', 'add']);
  const items = await itemsOf(seller);
  expect(
    items.map(({ card, priceCents, costCents, visibility, ships }) => ({
      player: card?.player,
      priceCents,
      costCents,
      visibility,
      ships,
    })),
  ).toEqual(
    expect.arrayContaining(
      [
        { player: 'Marcus Vale', priceCents: 4_550, costCents: 102_000 },
        { player: 'Dre Holloway', priceCents: null, costCents: null },
      ].map((item) => ({ ...item, visibility: 'private', ships: false })),
    ),
  );
  expect(items).toHaveLength(2);

  // The next list can be about another sport, so nobody guesses it.
  await page.getByRole('button', { name: 'Add another list' }).click();
  await chooseFile(page, `Brand,Year,Set,Player\nTopps,2024,${set},Lena Ortiz`);
  await expect(page.getByLabel('Which sport is it?')).toHaveValue('');
});

test('a mistake says what stands against it, in the catalog and in another row', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const page = await seller.open('/sell/import');
  const set = `Chrome ${letters()}`;
  const list = (...rows: string[]) =>
    ['Sport,Brand,Year,Set,Card Number,Player,Price,Autograph', ...rows].join('\n');
  const card = `Golf,Topps,2024,${set},1`;
  await chooseFile(page, list(`${card},Ty Reed,45,yes`, `${card},Ty Reed,45,no`));
  await expect(page.getByText('One cell needs a correction. Nothing was added yet.')).toBeVisible();
  const lines = page.getByRole('main').locator('.cell-lines li');
  await expect(lines).toHaveText([
    'Row 3, Autograph: Another row says something else about the same card: yes (same card as row 2).',
  ]);
  await chooseFile(page, list(`${card},Ty Reed,45,yes`));
  await page.getByRole('button', { name: 'Add 1 card' }).click();
  await page.getByRole('button', { name: 'Add another list' }).click();
  // The API also says which card that is, by an id. Nobody can do anything with it.
  await chooseFile(page, list(`${card},Bob Smith,45,`));
  await expect(page.getByText('One cell needs a correction.')).toBeVisible();
  await expect(lines).toHaveText(['Row 2, Player: The catalog has Ty Reed under this number.']);

  // The same after a list that never arrived. Then it is no question any more whether it did.
  const next = `Golf,Topps,2024,${set} Update,1`;
  await chooseFile(page, list(`${next},Bob Smith,45,`));
  await expect(page.getByRole('button', { name: 'Add 1 card' })).toBeVisible();
  await page.route('**/v1/items/import?*', (route) => route.abort(), { times: 1 });
  await page.getByRole('button', { name: 'Add 1 card' }).click();
  const { sellerId } = seller;
  await seller.ask(IMPORT, { query: { sellerId }, body: list(`${next},Ty Reed,45,`) });
  await page.getByRole('button', { name: 'See whether it arrived' }).click();
  await expect(lines).toHaveText(['Row 2, Player: The catalog has Ty Reed under this number.']);
  await expect(page.getByText('We do not know whether that arrived.')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Choose a file' })).toBeVisible();
});

test('pasted cells with Ships = yes say what that means while nobody can pay online', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const page = await seller.open('/sell/import');
  const field = page.getByLabel('Or paste cells from your sheet');
  await expect(field).toBeVisible();
  // Nobody reads a word about it before it matters.
  expect(await page.getByRole('main').innerText()).not.toMatch(/ship/i);
  await field.fill(
    `Sport\tBrand\tYear\tSet\tCard Number\tPlayer\tPrice\tShips\nGolf\tUpper Deck\t2001\tGolf ${letters()}\t1\tTy Reed\t90\tyes`,
  );
  await page.getByRole('button', { name: 'Look through it' }).click();
  await expect(page.getByRole('heading', { name: 'We found 1 card.' })).toBeVisible();
  await expect(
    page.getByText('Cards with yes in the column Ships cannot be shown for sale while nobody'),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Add 1 card' }).click();
  await expect(page.getByText('1 card added. Buyers do not see it')).toBeVisible();
  expect((await itemsOf(seller))[0]).toMatchObject({ ships: true, visibility: 'private' });
});

test('a cost in the list of somebody on the team is refused, and nothing is added', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const staff = await people.addStaff(seller);
  const page = await staff.open('/sell/import');
  await expect(page.getByText('Leave out what the cards cost.')).toBeVisible();
  const row = (cost: string) =>
    `Sport,Brand,Year,Set,Card Number,Player,Price${cost && ',Cost'}\nGolf,Topps,2024,Chrome ${letters()},1,Ty Reed,90${cost}`;
  await chooseFile(page, row(',40'));
  await expect(
    page.getByText('This list says what your cards cost, and only the owner can add that.'),
  ).toBeVisible();
  await check(page);
  await expect(page.getByRole('button', { name: /^Add / })).toHaveCount(0);
  expect(await itemsOf(seller)).toEqual([]);
  await chooseFile(page, row(''));
  await page.getByRole('button', { name: 'Add 1 card' }).click();
  await expect(page.getByText('1 card added.')).toBeVisible();
  expect(await itemsOf(seller)).toHaveLength(1);
});

test('files that are no list say what to do with them', async ({ people }) => {
  const seller = await people.addSeller();
  const page = await seller.open('/sell/import');
  const sent = importsOf(page);
  await chooseFile(page, Buffer.from([0x50, 0x4b, 3, 4, 0, 0]), 'cards.xlsx');
  await expect(page.getByText("In Excel choose 'Save as' and then 'CSV UTF-8'.")).toBeVisible();
  await chooseFile(page, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16]), 'photo.jpg');
  await expect(page.getByText('This is not a list. Save your sheet as CSV first.')).toBeVisible();
  // One that is still in a cloud, or that somebody has just deleted.
  await page.evaluate(() => {
    const before = Object.getOwnPropertyDescriptor(Blob.prototype, 'slice') ?? {};
    Blob.prototype.slice = () => {
      Object.defineProperty(Blob.prototype, 'slice', before);
      throw new DOMException('Not there', 'NotReadableError');
    };
  });
  await chooseFile(page, 'Player,Price\nTy Reed,45');
  await expect(
    page.getByText('We cannot read this file. Save it on this phone first'),
  ).toBeVisible();
  expect(sent).toEqual([]); // the phone knows all of them without us

  await chooseFile(page, 'only,some\nwords,here');
  await expect(page.getByText('The first line has to name the columns')).toBeVisible();
  await chooseFile(page, 'Player,Price,Price\na,1,2');
  await expect(page.getByText('The column Price is there twice. Delete one.')).toBeVisible();
  // A column that is missing is one line and not hundreds.
  const row = 'Golf,2024,Chrome,,Ty Reed,45\n';
  await chooseFile(page, `Sport,Year,Set,Card Number,Player,Price\n${row.repeat(300)}`);
  await expect(page.getByText('200 or more cells need a correction.')).toBeVisible();
  await expect(page.getByText('Rows 2 to 201, Brand: This cell is empty.')).toBeVisible();
  await chooseFile(
    page,
    'Sport,Brand,Year,Set,Card Number,Player,Quantity\nGolf,Topps,2024,Chrome,1,Ty Reed,5001',
  );
  await expect(page.getByText('Together there are too many cards.')).toBeVisible();
  await expect(page.getByText(/^Row /)).toHaveCount(0);
  // More bytes than the API takes, and more rows than it takes.
  for (const rows of [5_001, 100_000]) {
    // The page says the same about both, so only the answer tells that it is about this one.
    const answer = page.waitForResponse('**/v1/items/import?*');
    await chooseFile(page, `Player,Price\n${'Marcus Vale from Dallas,45\n'.repeat(rows)}`);
    await answer;
    await expect(page.getByText('We look through your list.')).toBeHidden();
    await expect(page.getByText('There are too many rows.')).toBeVisible();
  }
});

test('a list with 5,000 rows, and one with the letters of an old Excel', async ({ people }) => {
  test.setTimeout(120_000); // the API looks through all of them twice, and saves them
  const seller = await people.addSeller();
  const page = await seller.open('/sell/import');
  const set = `Chrome ${letters()}`;
  const rows = Array.from(
    { length: 5_000 },
    (_, index) => `Hockey,Topps,2024,${set},${index + 1},Player ${index},${index % 90}.50,no`,
  );
  // As long as nobody has read these words, the answer does not come.
  const { promise: isRead, resolve: goOn } = Promise.withResolvers<void>();
  await page.route(
    '**/v1/items/import?*',
    async (route) => {
      await isRead;
      await route.fallback();
    },
    { times: 1 },
  );
  await chooseFile(
    page,
    ['Sport,Brand,Year,Set,Card Number,Player,Price,Ships', ...rows].join('\n'),
  );
  await expect(
    page.getByText('We look through your list. A long one takes a while.'),
  ).toBeVisible();
  goOn();
  await page.getByRole('button', { name: 'Add 5,000 cards' }).click();
  await expect(page.getByText('5,000 cards added.')).toBeVisible({ timeout: 40_000 });

  await page.getByRole('button', { name: 'Add another list' }).click();
  const old = `Sport,Brand,Year,Set,Card Number,Player,Price\nHockey,Topps,2024,${set} B,1,José Ramírez,45`;
  await chooseFile(page, Buffer.from(old, 'latin1'));
  await expect(page.getByText('Are these names right? José Ramírez.')).toBeVisible();
  await page.getByRole('button', { name: 'Add 1 card' }).click();
  await expect(page.getByText('1 card added.')).toBeVisible();
  const { items } = await seller.ask('GET /v1/items', { query: { sellerId: seller.sellerId } });
  expect(items[0]?.card?.player).toBe('José Ramírez');
});

test('a lost answer adds a list once, and the same list again only after a question', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const page = await seller.open('/sell/import');
  const sent = importsOf(page);
  const list = oneCard();
  await chooseFile(page, list);
  const add = page.getByRole('button', { name: 'Add 1 card' });
  await expect(add).toBeVisible();
  const lost = await loseAnswer(page, IMPORT);
  await add.click();
  await lost.done;
  await expect(page.getByText('We do not know whether that arrived.')).toBeVisible();
  await check(page);
  expect(sent).toEqual(['look', 'add']); // it never goes out again by itself
  // It has arrived. As long as we cannot find that out, we must not say anything else.
  await page.route('**/v1/items/import?*', (route) => route.abort(), { times: 1 });
  await page.getByRole('button', { name: 'See whether it arrived' }).click();
  await expect(page.getByText('We could not find out. Try again.')).toBeVisible();
  await expect(page.getByText(/Nothing (?:was|is) added/)).toHaveCount(0);
  await check(page);
  await page.getByRole('button', { name: 'See whether it arrived' }).click();
  await expect(page.getByText('1 card added.')).toBeVisible();
  expect(sent).toEqual(['look', 'add', 'look', 'look']);
  expect(await itemsOf(seller)).toHaveLength(1);

  // The same file is a question, and "No" is the first button.
  await page.getByRole('button', { name: 'Add another list' }).click();
  await chooseFile(page, list);
  const question = page.getByRole('dialog', { name: 'You have added this list before.' });
  await expect(question).toBeVisible();
  await check(page);
  await question.getByRole('button', { name: 'No', exact: true }).click();
  await expect(add).toBeHidden();
  await chooseFile(page, list);
  await question.getByRole('button', { name: 'Add it a second time' }).click();
  await add.click();
  await expect(page.getByText('1 card added.')).toBeVisible();
  expect(await itemsOf(seller)).toHaveLength(2);

  // Somebody of the team adds it between the look and the tap.
  await page.getByRole('button', { name: 'Add another list' }).click();
  const next = oneCard();
  await chooseFile(page, next);
  await expect(add).toBeVisible();
  await seller.ask(IMPORT, { query: { sellerId: seller.sellerId }, body: next });
  await add.click();
  await question.getByRole('button', { name: 'No', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Choose a file' })).toBeVisible();
  await expect(page.getByRole('main').getByRole('alert')).toHaveCount(0);
  expect(await itemsOf(seller)).toHaveLength(3);
});

test('a list that never arrived can be added after a look', async ({ people }) => {
  const seller = await people.addSeller();
  const page = await seller.open('/sell/import');
  const list = oneCard();
  await chooseFile(page, list);
  const add = page.getByRole('button', { name: 'Add 1 card' });
  await expect(add).toBeVisible();
  await page.route('**/v1/items/import?*', (route) => route.abort(), { times: 1 });
  await add.click();
  await page.getByRole('button', { name: 'See whether it arrived' }).click();
  await expect(page.getByText('It did not arrive, so nothing is added yet.')).toBeVisible();
  const unsure = page.getByText('We do not know whether that arrived.');
  await expect(unsure).toHaveCount(0); // we know it now

  // What went wrong with one list says nothing about the next one.
  await refuse(page, IMPORT, { status: 500, code: 'internal_error' });
  await add.click();
  await expect(page.getByText('Something went wrong on our side.')).toBeVisible();
  await page.getByRole('button', { name: 'Choose another list' }).click();
  await chooseFile(page, list);
  await expect(add).toBeVisible();
  await expect(page.getByRole('main').getByRole('alert')).toHaveCount(0);
  await add.click();
  await expect(page.getByText('1 card added.')).toBeVisible();
  expect(await itemsOf(seller)).toHaveLength(1);
});

test('a long list has more time to arrive than everything else', async ({ people }) => {
  const seller = await people.addSeller();
  const page = await seller.open('/sell/import');
  await chooseFile(page, oneCard());
  const add = page.getByRole('button', { name: 'Add 1 card' });
  await expect(add).toBeVisible();
  const { promise: hasArrived, resolve: arrive } = Promise.withResolvers<void>();
  const isOut = Promise.withResolvers<void>();
  await page.route(
    '**/v1/items/import?*',
    async (route) => {
      isOut.resolve();
      await hasArrived;
      await route.fallback();
    },
    { times: 1 },
  );
  await page.clock.install();
  await add.click();
  await isOut.promise;
  await page.clock.fastForward(60_000);
  arrive();
  await expect(page.getByText('1 card added.')).toBeVisible();
});

test('a question about a list stays on its page', async ({ people }) => {
  const seller = await people.addSeller();
  const list = oneCard();
  const page = await seller.open('/sell/import');
  await chooseFile(page, list);
  await page.getByRole('button', { name: 'Add 1 card' }).click();
  await page.getByRole('button', { name: 'Add another list' }).click();
  // The same list again, on slow Wi-Fi. Somebody looks around meanwhile.
  const { promise: hasArrived, resolve: arrive } = Promise.withResolvers<void>();
  await page.route(
    '**/v1/items/import?*',
    async (route) => {
      await hasArrived;
      await route.fallback();
    },
    { times: 1 },
  );
  const answer = page.waitForResponse((response) => response.url().includes('/v1/items/import'));
  await chooseFile(page, list);
  const tabs = page.getByRole('navigation', { name: 'Main' });
  await tabs.getByRole('link', { name: 'Deals' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Deals');
  arrive();
  await (await answer).finished();
  // An open question lets nobody tap anything else.
  await tabs.getByRole('link', { name: 'Cards' }).click();
  await expect(page.getByRole('searchbox')).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

const tablesAt = async (person: Person, showId: string) =>
  (await person.ask('GET /v1/shows/{showId}/booths', { path: { showId } })).booths;
/** One show on the page of the own tables. */
const place = (page: Page, name: string) => page.getByRole('region', { name });

test('a seller adds a table, changes its number and leaves', async ({ people }) => {
  const seller = await people.addSeller({ table: null });
  const word = letters();
  const name = `Plano Card Show ${word}`;
  const showId = await people.addShow({ name, startsAt: at(48), endsAt: at(56) });
  await people.addItem(seller, { visibility: 'next_show' });
  const page = await seller.open('/seller/tables');
  await expect(page.getByText('You are at no show yet.')).toBeVisible();
  const news = page.getByRole('region', { name: 'News on this phone' });
  await page.evaluate(() => dispatchEvent(new Event('beforeinstallprompt')));
  await expect(news).toBeHidden();
  await expect(page.getByText('1 card waits for your next show. Add it.')).toBeVisible();
  await page.getByRole('button', { name: 'Add a show' }).click();
  const sheet = page.getByRole('dialog', { name: 'Add a show' });
  await sheet.getByLabel('Show', { exact: true }).selectOption({ value: showId });
  await expect(sheet.getByText('Convention Center, Dallas')).toBeVisible();
  const field = sheet.getByLabel('Table number');
  await field.fill('#');
  await check(page);
  await sheet.getByRole('button', { name: 'I will be there' }).click();
  await expect(field).toHaveAccessibleDescription(/Write the number on your table/);
  await expect(field).toBeFocused();
  await field.fill('table 214');
  // The answer gets lost. It is no second table, and nobody has to know.
  const lost = await loseAnswer(page, 'POST /v1/shows/{showId}/booths');
  await sheet.getByRole('button', { name: 'I will be there' }).click();
  await lost.done;
  await expect(sheet).toBeHidden();
  const mine = place(page, name);
  await expect(mine.getByText('Table 214')).toBeVisible();
  await expect(
    mine.getByText('Everyone sees it. The show has not confirmed it yet.'),
  ).toBeVisible();
  await expect(page.getByText('1 card waits')).toBeHidden();
  await expect(page.getByText(/^Your team has added/)).toHaveCount(0); // it was this phone
  // Only now there is a reason for it. This browser cannot have news, so it is asked whether it takes the app.
  await expect(news).toBeVisible();
  expect(await tablesAt(seller, showId)).toMatchObject([
    { tableNumber: '214', isConfirmed: false },
  ]);
  await check(page);

  await mine.getByRole('button', { name: 'Change table' }).click();
  await page.getByRole('dialog').getByLabel('Table number').fill('');
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  await expect(mine.getByText('Table not known yet')).toBeVisible();

  await mine.getByRole('button', { name: 'Leave' }).click();
  const question = page.getByRole('dialog', { name: `Leave ${name}?` });
  await expect(question.getByText('Your cards do not show there any more.')).toBeVisible();
  await question.getByRole('button', { name: 'Stay' }).click();
  expect(await tablesAt(seller, showId)).toHaveLength(1);
  await mine.getByRole('button', { name: 'Leave' }).click();
  await question.getByRole('button', { name: 'Leave the show' }).click();
  await expect(mine).toBeHidden();
  expect(await tablesAt(seller, showId)).toEqual([]);
});

test('a show behind a hundred others is there for a seller, and for an admin', async ({
  people,
}) => {
  // So far away that those of all other tests come before it too.
  const day = (index: number) => ({
    startsAt: new Date(Date.UTC(2032, 0, 1 + index, 15)),
    endsAt: new Date(Date.UTC(2032, 0, 1 + index, 23)),
  });
  await Promise.all(Array.from({ length: 100 }, (_, index) => people.addShow(day(index))));
  const name = `Plano Card Show ${letters()}`;
  const showId = await people.addShow({ name, ...day(100) });
  const seller = await people.addSeller({ table: null });
  const page = await seller.open('/seller/tables');
  await page.getByRole('button', { name: 'Add a show' }).click();
  await page.getByLabel('Show', { exact: true }).selectOption({ value: showId });
  await page.getByRole('button', { name: 'I will be there' }).click();
  await expect(place(page, name).getByText('Everyone sees it.')).toBeVisible();

  const admin = await people.addAdmin();
  const office = await admin.open('/admin');
  const link = office.getByRole('link', { name });
  await office.getByRole('button', { name: 'All shows' }).click();
  await expect(async () => {
    // The next ones come before somebody is at the end of the list.
    await office.getByRole('link', { name: 'Add a show' }).scrollIntoViewIfNeeded();
    await expect(link).toBeVisible({ timeout: 1_000 });
  }).toPass();
  await link.click();
  await expect(office.getByRole('heading', { level: 1 })).toHaveText(name);
});

test('a show that moved asks again, with its new days', async ({ people, world }) => {
  const organizer = await people.addPerson();
  const seller = await people.addSeller({ table: null });
  const name = `Plano Card Show ${letters()}`;
  const showId = await people.addShow({
    name,
    startsAt: at(48),
    endsAt: at(56),
    organizerUserId: organizer.id,
  });
  const path = { showId };
  await organizer.ask('POST /v1/shows/{showId}/invitations', {
    path,
    body: { sellerHandle: seller.handle, tableNumber: '214' },
  });
  const page = await seller.open('/seller/tables');
  const mine = place(page, name);
  await expect(
    mine.getByText('The show invites you. Everyone sees it once you say yes.'),
  ).toBeVisible();
  await check(page);
  expect(await tablesAt(seller, showId)).toEqual([]);

  // The show moves while the page is open.
  const move = async (date: string) => {
    const { show } = await organizer.ask('GET /v1/shows/{showId}/roster', { path });
    await organizer.ask('PATCH /v1/shows/{showId}', {
      path,
      body: { version: show.version, days: [{ date, opens: '09:00', closes: '17:00' }] },
    });
  };
  await move('2031-03-07');
  await mine.getByRole('button', { name: 'I will be there' }).click();
  await expect(
    mine.getByText('The show has new days: Fri, Mar 7. Will you be there?'),
  ).toBeVisible();
  await expect(mine.getByText('Fri, Mar 7, 9:00 AM to 5:00 PM')).toBeVisible();
  expect(await tablesAt(seller, showId)).toEqual([]); // nobody has said yes to these days
  const lost = await loseAnswer(page, 'POST /v1/booths/{boothId}/accept');
  await mine.getByRole('button', { name: 'I will be there' }).click();
  await lost.done;
  await expect(mine.getByText('Confirmed.')).toBeVisible();
  await expect(page.getByText('Everyone sees that you are there.')).toBeVisible();
  await expect(mine.getByRole('alert')).toHaveCount(0); // the second try is no mistake of theirs
  expect(await tablesAt(seller, showId)).toHaveLength(1);

  await move('2031-03-14');
  const later = await reopen(page);
  await expect(place(later, name).getByText('Then the days are new.')).toBeVisible();
  await expect(place(later, name).getByText('Fri, Mar 14, 9:00 AM')).toBeVisible();

  // What the show has decided against, and one that is cancelled, have nothing to tap.
  const { booths } = await organizer.ask('GET /v1/shows/{showId}/roster', { path });
  await organizer.ask('PATCH /v1/shows/{showId}/booths/{boothId}', {
    path: { showId, boothId: booths[0]?.id ?? '' },
    body: { decision: 'refuse' },
  });
  const refused = await reopen(later);
  await expect(
    place(refused, name).getByText('The show has not accepted you. Please ask the show.'),
  ).toBeVisible();
  await expect(place(refused, name).getByRole('button')).toHaveCount(0);
  await world.query('update app.shows set cancelled_at = now() where id = $1', [showId]);
  const cancelled = await reopen(refused);
  await expect(place(cancelled, name).getByText('This show is cancelled.')).toBeVisible();
});

test('a table that somebody of the team was faster to add is not passed over', async ({
  people,
}) => {
  const seller = await people.addSeller({ table: null });
  const staff = await people.addStaff(seller);
  const name = `Plano Card Show ${letters()}`;
  const showId = await people.addShow({ name, startsAt: at(48), endsAt: at(56) });
  const page = await seller.open('/seller/tables');
  await page.getByRole('button', { name: 'Add a show' }).click();
  const sheet = page.getByRole('dialog', { name: 'Add a show' });
  await sheet.getByLabel('Show', { exact: true }).selectOption({ value: showId });
  await sheet.getByLabel('Table number').fill('214');
  const { days } = await staff.ask('GET /v1/shows/{showId}', { path: { showId } });
  await staff.ask('POST /v1/shows/{showId}/booths', {
    path: { showId },
    body: { sellerId: seller.sellerId, dates: days.map(({ date }) => date), tableNumber: '9' },
  });
  await sheet.getByRole('button', { name: 'I will be there' }).click();
  await expect(sheet).toBeHidden();
  const note = page.getByText(`Your team has added ${name} already. It says: Table 9.`);
  await expect(note).toBeVisible();
  await check(page);
  // They have seen it, and say themselves which one it is.
  await place(page, name).getByRole('button', { name: 'Change table' }).click();
  await page.getByRole('dialog').getByLabel('Table number').fill('215');
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  await expect(place(page, name).getByText('Table 215')).toBeVisible();
  await expect(page.getByText(/^Your team has added/)).toHaveCount(0);
});

test('a table that the show gave to somebody else says so under its number', async ({ people }) => {
  const name = `Plano Card Show ${letters()}`;
  const showId = await people.addShow({ name, startsAt: at(48), endsAt: at(56) });
  await people.addSeller({ table: '214', showId });
  const seller = await people.addSeller({ table: null });
  const page = await seller.open('/seller/tables');
  await page.getByRole('button', { name: 'Add a show' }).click();
  const sheet = page.getByRole('dialog', { name: 'Add a show' });
  await sheet.getByLabel('Show', { exact: true }).selectOption({ value: showId });
  await sheet.getByLabel('Table number').fill('214');
  await sheet.getByRole('button', { name: 'I will be there' }).click();
  await expect(sheet.getByLabel('Table number')).toHaveAccessibleDescription(
    /The show gave this table to another seller. Look at your number again./,
  );
  await sheet.getByLabel('Table number').fill('215');
  await sheet.getByRole('button', { name: 'I will be there' }).click();
  await expect(place(page, name).getByText('Table 215')).toBeVisible();
});

/** What a phone reads in a picture. */
async function scan(picture: Buffer): Promise<string | undefined> {
  const file = createRequire(import.meta.url).resolve('zxing-wasm/reader/zxing_reader.wasm');
  await prepareZXingModule({
    overrides: { wasmBinary: new Uint8Array(await readFile(file)).buffer },
    fireImmediately: true,
  });
  const [found] = await readBarcodes(new Uint8Array(picture), { formats: ['QRCode'] });
  return found?.text;
}

/** The one file of the built app that has these words, such as those of a library. */
async function fileWith(words: string): Promise<string> {
  const folder = join(BUILT_APP, '.next/static/chunks');
  const names = (await readdir(folder)).filter((name) => name.endsWith('.js'));
  const texts = await Promise.all(names.map((name) => readFile(join(folder, name), 'utf8')));
  const found = names.filter((_, index) => texts[index]?.includes(words));
  expect(found).toHaveLength(1);
  return found[0] ?? '';
}

test('the QR code for the table opens the shop, also from paper', async ({
  people,
  world,
  context,
}) => {
  const seller = await people.addSeller({ displayName: 'Northside Cards' });
  const { player } = await people.addItem(seller);
  const staff = await people.addStaff(seller);
  const page = await staff.open('/seller/tables');
  // Only whoever wants a sign loads what draws it. The app also loads its other screens meanwhile, so look for that file.
  const loaded = () =>
    page.evaluate(() => performance.getEntriesByType('resource').map(({ name }) => name));
  const file = expect.stringContaining(await fileWith('Data too long'));
  await page.getByRole('button', { name: 'QR code for my table' }).waitFor();
  expect(await loaded()).not.toContainEqual(file);
  await page.getByRole('button', { name: 'QR code for my table' }).click();
  const code = page.getByRole('img', { name: 'QR code with the address below' });
  await expect(code.locator('path')).toHaveAttribute('d', /^M/);
  expect(await loaded()).toContainEqual(file);

  const address = `${world.appUrl}/sellers/${seller.handle}`;
  await expect(page.getByText(address.replace('http://', ''), { exact: true })).toBeVisible();
  await expect(page.getByText('Do not print this yet.')).toBeVisible(); // this is not the real address
  await check(page);
  await takePicture(page, 'sign');
  expect(await scan(await page.screenshot())).toBe(address); // from phone to phone

  // A sheet of paper, 8.5 inches wide.
  await page.setViewportSize({ width: 816, height: 1_056 });
  await page.emulateMedia({ media: 'print' });
  await expect(page.getByRole('navigation')).toBeHidden();
  await expect(page.getByText('Do not print this yet.')).toBeHidden();
  await expect(page.getByRole('button', { name: 'Print it' })).toBeHidden();
  await expect(page.getByRole('heading', { name: 'Northside Cards' })).toBeVisible();
  const paper = await page.screenshot({ fullPage: true });
  expect(await scan(paper)).toBe(address);
  const box = await code.boundingBox();
  expect(box?.width).toBeGreaterThan(480); // 13 cm, for a phone that is two steps away
  expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThan(1_056);

  // Whoever scans it has no account.
  const visitor = await context.newPage();
  await visitor.goto((await scan(paper)) ?? '');
  await expect(visitor.getByRole('heading', { name: 'Northside Cards' })).toBeVisible();
  await expect(visitor.getByRole('heading', { name: player })).toBeVisible();
});

test('the owner invites somebody, who joins, and takes them out again', async ({
  people,
  world,
}) => {
  const seller = await people.addSeller();
  const sam = await people.addPerson({ displayName: 'Sam Field' });
  const page = await seller.open('/seller/team');
  await expect(
    page.getByText('Adding people to your team is part of a larger plan.'),
  ).toBeVisible();
  await expect(page.getByLabel('Their email address')).toHaveCount(0);
  await givePlan(world, seller, 'team');
  await page.reload();
  const email = page.getByLabel('Their email address');
  await email.fill('sam');
  await email.press('Enter');
  expect(await email.evaluate((field: HTMLInputElement) => field.validity.valid)).toBe(false);
  await email.fill(sam.email);
  await page.getByRole('button', { name: 'Invite' }).click();
  await expect(
    page.getByText(`Tell them to sign up with ${sam.email}. The invite shows under Sell.`),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: /^Take it back \(the invite for / })).toBeVisible();
  await check(page);

  const { invites } = await sam.ask('GET /v1/invites');
  await sam.ask('POST /v1/invites/{inviteId}/accept', { path: { inviteId: invites[0]?.id ?? '' } });
  await page.reload();
  const row = page.getByRole('listitem').filter({ hasText: `@${sam.handle}` });
  await expect(row.getByText('On your team since')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Invited' })).toBeHidden();
  const shop = { query: { sellerId: seller.sellerId } };
  expect((await sam.ask('GET /v1/items', shop)).items).toEqual([]);

  await row.getByRole('button', { name: 'Remove Sam Field' }).click();
  const question = page.getByRole('dialog', { name: 'Remove Sam Field?' });
  await expect(question.getByText('Sam Field cannot open your shop any more.')).toBeVisible();
  await check(page);
  await question.getByRole('button', { name: 'Cancel' }).click();
  await expect(question).toBeHidden();
  expect((await sam.ask('GET /v1/items', shop)).items).toEqual([]); // they still work there
  await row.getByRole('button', { name: 'Remove Sam Field' }).click();
  await question.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(row).toBeHidden();
  await expect(sam.ask('GET /v1/items', shop)).rejects.toThrow('403');
});

test('somebody on the team finds no page of the owner, and their phone asks for none of it', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const staff = await people.addStaff(seller);
  const page = await staff.open('/account');
  const asked: string[] = [];
  page.on('request', (request) => asked.push(new URL(request.url()).pathname));
  await expect(page.getByRole('main').getByRole('link', { name: 'Tables' })).toBeVisible();
  for (const name of ['Team', 'Money', 'Plan', 'Payouts']) {
    await expect(page.getByRole('link', { name })).toHaveCount(0);
  }
  for (const path of ['team', 'money', 'plan', 'payouts']) {
    await page.goto(`/seller/${path}`);
    await expect(page.getByRole('heading', { name: 'This is not here.' })).toBeVisible();
  }
  expect(
    asked.filter((path) => /pnl|members|invites|expenses|subscriptions|onboarding/.test(path)),
  ).toEqual([]);
});

/** A sale at the table. `at`: when it happened, by the clock of the database. */
async function sell(
  world: World,
  seller: Person,
  itemId: string,
  sale: { priceCents: number; showId?: string; soldAt?: Date },
) {
  const { priceCents, showId = null, soldAt } = sale;
  const { id } = await seller.ask('POST /v1/items/{itemId}/mark-sold', {
    path: { itemId },
    body: { clientId: crypto.randomUUID(), priceCents, showId },
  });
  if (soldAt) await world.query('update app.sales set sold_at = $2 where id = $1', [id, soldAt]);
}

test('profit and loss to the cent, for the days of this phone', async ({ people, world }) => {
  const seller = await people.addSeller({ displayName: 'Northside Cards' });
  await givePlan(world, seller, 'team');
  const cards = [];
  for (const costCents of [30_000, 9_999, null, 5_000]) {
    cards.push(await people.addItem(seller, { costCents }));
  }
  const [first, second, third] = cards;
  if (!first || !second || !third) throw new Error('No cards');
  const { showId } = seller;
  await sell(world, seller, first.id, { priceCents: 38_050, showId });
  await sell(world, seller, third.id, { priceCents: 41_000, showId });
  // The last evening of the month before in Dallas. In London it is this month already.
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Chicago' }).format();
  const monthStart = new Date(`${today.slice(0, 7)}-01T04:30Z`);
  await sell(world, seller, second.id, { priceCents: 10_001, soldAt: monthStart });
  await seller.ask('POST /v1/seller/expenses', {
    body: { note: 'Table at the show', amountCents: 1_501, showId, spentOn: today },
  });

  const page = await seller.open('/seller/money');
  const numbers = () => page.getByRole('main').locator('.panel').first().locator('dl').innerText();
  const lines = async () => (await numbers()).split('\n').filter(Boolean);
  await expect(page.getByText('1 sale for $410 has no cost, so it is not counted.')).toBeVisible();
  expect(await lines()).toEqual([
    '1 sale',
    '$380.50',
    'What the cards cost',
    '-$300',
    'Expenses',
    '-$15.01',
    'Profit',
    '$65.49',
  ]);
  await expect(page.getByText('Not sold yet')).toBeVisible();
  await check(page);
  await takePicture(page, 'money');

  await page.getByLabel('When').selectOption('Last month');
  await expect(page.getByText('$100.01')).toBeVisible();
  expect(await lines()).toEqual([
    '1 sale',
    '$100.01',
    'What the cards cost',
    '-$99.99',
    'Expenses',
    '$0',
    'Profit',
    '$0.02',
  ]);
  await page.getByLabel('When').selectOption('All time');
  await expect(page.getByText('2 sales')).toBeVisible();
  expect((await lines()).at(-1)).toBe('$65.51');

  // The numbers of the page are those of the API.
  const report = await seller.ask('GET /v1/seller/pnl');
  expect(report.profitCents).toBe(6_551);

  await page.getByLabel('When').selectOption('Choose days');
  await page.getByLabel('Last day').fill('2020-01-01');
  await page.getByLabel('First day').fill('2020-01-02');
  await expect(page.getByLabel('Last day')).toHaveAccessibleDescription(
    'The last day is before the first one.',
  );
  await page.getByLabel('Last day').fill('2020-01-31');
  await expect(page.getByText('0 sales')).toBeVisible();

  // Each sale, and the way to the card whose cost is missing.
  await page.goto('/seller/money?tab=sales&days=all');
  const row = page.getByRole('listitem').filter({ hasText: third.player });
  await expect(row.getByText('Add what it cost')).toBeVisible();
  await expect(row.getByRole('link')).toHaveAttribute('href', `/inventory/${third.id}`);
  await expect(
    page.getByRole('listitem').filter({ hasText: second.player }).getByText('Profit $0.02'),
  ).toBeVisible();
  await check(page);
  await page.getByRole('link', { name: 'Shows' }).click();
  await expect(page.getByRole('heading', { name: 'Without a show' })).toBeVisible();
  await expect(page.getByText('$65.49')).toBeVisible();
  await check(page);
  // Nothing of it is in the address, the title or on the disk of the phone.
  const kept = await page.evaluate(() =>
    JSON.stringify([localStorage, sessionStorage, document.title, location.href]),
  );
  // Any four digits can stand in an id, or in a longer number such as a time.
  const words = kept.replaceAll(/[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}/g, 'id');
  expect(words).not.toMatch(/\b(?:38050|6549)\b|380\.50|65\.49/);
  for (const { player } of cards) expect(words).not.toContain(player);
});

test('an expense is saved once and deleted after a question, also without a plan', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const page = await seller.open('/seller/money');
  await expect(
    page.getByText('This report is part of a larger plan. Nothing is lost: your sales and costs'),
  ).toBeVisible();
  await check(page);
  await page.getByRole('link', { name: 'Expenses' }).click();
  await expect(page.getByText('No expenses yet.')).toBeVisible();
  await page.getByRole('button', { name: 'Add an expense' }).click();
  const sheet = page.getByRole('dialog', { name: 'Add an expense' });
  await sheet.getByLabel('What for?').fill('Gas to Dallas');
  const amount = sheet.getByLabel('How much?');
  await amount.fill('1,25');
  await sheet.getByRole('button', { name: 'Save' }).click();
  await expect(amount).toHaveAccessibleDescription('Write it as 40 or 40.50.');
  await expect(amount).toBeFocused();
  await amount.fill('41.25');
  await expect(sheet.getByLabel('For which show?')).toBeVisible();
  await check(page);
  const lost = await loseAnswer(page, 'POST /v1/seller/expenses');
  await sheet.getByRole('button', { name: 'Save' }).click();
  await lost.done;
  await expect(sheet).toBeHidden();
  await expect(page.getByText('$41.25')).toBeVisible();
  const { expenses } = await seller.ask('GET /v1/seller/expenses');
  expect(expenses).toMatchObject([{ note: 'Gas to Dallas', amountCents: 4_125, show: null }]);

  await page.getByRole('button', { name: 'Delete Gas to Dallas' }).click();
  const question = page.getByRole('dialog', { name: 'Delete $41.25 for Gas to Dallas?' });
  await question.getByRole('button', { name: 'Keep it' }).click();
  await expect(page.getByText('$41.25')).toBeVisible();
  const { promise: mayArrive, resolve: arrive } = Promise.withResolvers<void>();
  await page.route('**/v1/seller/expenses/*', async (route) => {
    await mayArrive;
    await route.fallback();
  });
  const remove = page.getByRole('button', { name: 'Delete Gas to Dallas' });
  await remove.click();
  await question.getByRole('button', { name: 'Delete it' }).click();
  await expect(remove).toHaveAttribute('aria-busy', 'true');
  await check(page);
  arrive();
  await expect(page.getByText('No expenses yet.')).toBeVisible();
});

test('a page about payouts that does not load says so, and names nothing while nobody can pay online', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const page = await seller.open('/account');
  // So long that the app does not wait for it.
  const busy = { status: 503, retryAfter: 30 };
  await refuse(page, 'GET /v1/seller/onboarding', busy);
  await page.goto('/seller/payouts');
  const again = page.getByRole('main').getByRole('button', { name: 'Try again' });
  await expect(again).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Your shop');
  expect(await page.getByRole('main').innerText()).not.toMatch(/payout|stripe|paid/i);
  await check(page);
  await again.click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Not at the moment');
  await expect(page.getByText('Nobody can pay online at the moment.')).toBeVisible();
});

/** The amounts on the page whose digits do not stand in one line. */
const brokenAmounts = (page: Page) =>
  page.evaluate(() => {
    const broken: string[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      for (const { 0: amount, index } of (node.textContent ?? '').matchAll(/-?\$[\d,.]*\d/g)) {
        const range = document.createRange();
        range.setStart(node, index);
        range.setEnd(node, index + amount.length);
        const lines = new Set(Array.from(range.getClientRects(), ({ top }) => Math.round(top)));
        if (lines.size > 1) broken.push(amount);
      }
    }
    return broken;
  });

test('half of an amount never stands alone, also with large letters', async ({ people, world }) => {
  const seller = await people.addSeller();
  await givePlan(world, seller, 'team');
  const cards = [
    await people.addItem(seller, { costCents: 125_050 }),
    await people.addItem(seller, { costCents: 80_000 }),
  ];
  for (const { id } of cards) {
    await sell(world, seller, id, { priceCents: 84_950, showId: seller.showId });
  }
  const page = await seller.open('/seller/money?days=all');
  await expect(page.getByText('-$2,050.50')).toBeVisible();
  for (const path of ['?days=all', '?tab=sales&days=all', '?tab=shows']) {
    await page.goto(`/seller/money${path}`);
    await expect(page.getByText(/\$849.50|\$1,699/).first()).toBeVisible();
    for (const [width, text] of [
      [390, 100],
      [390, 150],
      [390, 200],
      [320, 130],
      [320, 200],
    ] as const) {
      await page.setViewportSize({ width, height: 844 });
      await setText(page, text);
      expect(await brokenAmounts(page), `${path} at ${width} and ${text}%`).toEqual([]);
    }
  }
});

test('every page of the shop fits a small phone, a computer and large letters', async ({
  people,
  world,
}) => {
  test.setTimeout(240_000); // it looks 27 times for what breaks a rule, and a slow machine needs some seconds for each
  const seller = await people.addSeller({
    displayName: 'Bartholomew Featherstonehaugh Collectibles',
    table: 'Lobby North Entrance 214-216',
  });
  await givePlan(world, seller, 'team');
  await people.addStaff(seller);
  await seller.ask('POST /v1/seller/invites', {
    body: { email: 'a.very.long.name.of.somebody.who.helps@collectibles.example.com' },
  });
  const item = await people.addItem(seller, { costCents: 128_999_950 });
  await sell(world, seller, item.id, { priceCents: 999_999_999, showId: seller.showId });
  await seller.ask('POST /v1/seller/expenses', {
    body: { note: 'N'.repeat(120), amountCents: 123_456_789, spentOn: '2026-01-01', showId: null },
  });
  const page = await seller.open('/sell/import');
  for (const [path, words] of [
    ['/sell/import', 'Choose a file'],
    ['/seller/tables', 'Confirmed.'],
    ['/seller/team', 'On your team since'],
    ['/seller/money?days=all', 'Not sold yet'],
    ['/seller/money?tab=sales&days=all', '$9,999,999.99'],
    ['/seller/money?tab=shows', 'Without a show'],
    ['/seller/money?tab=expenses', '$1,234,567.89'],
    ['/seller/plan', 'Need more?'],
    ['/seller/payouts', 'Nobody can pay online'],
  ] as const) {
    await page.goto(path);
    await expect(page.getByText(words).first()).toBeVisible();
    for (const [width, text] of [
      [320, 100],
      [1200, 100],
      [390, 200],
    ] as const) {
      await page.setViewportSize({ width, height: 844 });
      await setText(page, text);
      await check(page);
    }
  }
});
