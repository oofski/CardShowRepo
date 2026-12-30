import { randomUUID } from 'node:crypto';

import type { Locator, Page, Route } from '@playwright/test';

import type { Offer } from '../../apps/web/src/api/schema.ts';
import { addHall, busyDay, createScene, goToShow, type Hall, openAt } from './home-scene.ts';
import {
  check,
  cutConnection,
  expect as hasty,
  type People,
  type Person,
  restoreConnection,
  takePicture,
  test,
  type World,
} from './person.ts';

// What Home says when something ends or changes while somebody looks at it, and at which show they are (D77).
test.describe.configure({ timeout: 150_000 });

const expect = hasty.configure({ timeout: 15_000 });
/** The page looks every ten seconds while something runs at a booth. */
const SOON = { timeout: 25_000 };

const heading = (page: Page) => page.getByRole('heading', { level: 1 });
const sheet = (page: Page) => page.getByRole('dialog');
const button = (page: Page | Locator, name: RegExp) => page.getByRole('button', { name });
const waits = (page: Page) => page.locator('.home-waits li');
const favorites = (page: Page) => page.locator('.home-favorite');
const favorite = (page: Page, name: string) => favorites(page).filter({ hasText: name });
const solid = (page: Page) => page.locator('main .button.main');
const wide = (page: Page) => page.setViewportSize({ width: 1_440, height: 900 });

/** The first day of a new buyer: they watch one card, have offered for it, and the seller has said yes. */
async function firstDeal(people: People, world: World) {
  const scene = createScene(world);
  const hall = await addHall(people);
  const seller = hall.seventh;
  const buyer = await people.addPerson({ displayName: 'Riley Chen' });
  const itemId = await scene.sell(seller, 'hachimura', 2_400, '8');
  await scene.watch(buyer, itemId);
  const { id } = await scene.offer(buyer, itemId, 22);
  const offer = await scene.accept(seller, id);
  return { hall, seller, buyer, itemId, offer };
}
const release = (seller: Person, { hold }: Offer) =>
  seller.ask('POST /v1/reservations/{reservationId}/cancel', {
    path: { reservationId: hold?.id ?? '' },
  });
const markSold = ({ showId }: Hall, seller: Person, itemId: string, offerId: string) =>
  seller.ask('POST /v1/items/{itemId}/mark-sold', {
    path: { itemId },
    body: { clientId: randomUUID(), priceCents: 2_200, showId, offerId },
  });

// ---- A hold that ends ----

const ENDS = [
  ['the seller lets it go', 'released', 'The seller ended the hold.'],
  ['the time runs out', 'late', /The time ran out\.|The hold is over\./],
  ['the seller marks it as sold', 'sold', /You bought it/],
] as const;
for (const [name, how, says] of ENDS) {
  test(`${name}: nobody holds up a proof of a hold that is over`, async ({ people, world }) => {
    const { hall, seller, buyer, itemId, offer } = await firstDeal(people, world);
    const page = await openAt(buyer, hall.showId, '/health');
    if (how === 'late') {
      await world.query(
        `update app.reservations set expires_at = now() + interval '25 seconds' where offer_id = $1`,
        [offer.id],
      );
    }
    await page.goto('/home');
    await button(page, /^Show the seller/).click();
    await expect(sheet(page)).toHaveAccessibleName('On hold for Riley Chen');
    await expect(sheet(page)).toContainText('$22');
    if (how === 'released') await release(seller, offer);
    if (how === 'sold') await markSold(hall, seller, itemId, offer.id);
    await expect(sheet(page)).toHaveAccessibleName('The hold is over', { timeout: 45_000 });
    await expect(sheet(page)).toContainText(says);
    // Not a word any more that a seller could take for true.
    await expect(sheet(page)).not.toContainText(/On hold for|\$22|\bleft\b|Booth/);
    await expect(sheet(page).getByRole('link', { name: 'See the offer' })).toHaveAttribute(
      'href',
      `/deals/offers/${offer.id}`,
    );
    await check(page);
    await takePicture(page, `home-hold-${how}`);
    await page.keyboard.press('Escape');
    await expect(heading(page)).toHaveText('Your favorites');
  });
}

test('without a connection a hold is over too when its time is', async ({ people, world }) => {
  const { hall, buyer, offer } = await firstDeal(people, world);
  const page = await openAt(buyer, hall.showId, '/health');
  await world.query(
    `update app.reservations set expires_at = now() + interval '20 seconds' where offer_id = $1`,
    [offer.id],
  );
  await page.goto('/home');
  await button(page, /^Show the seller/).click();
  await expect(sheet(page)).toHaveAccessibleName('On hold for Riley Chen');
  await cutConnection(page);
  // The clocks of a phone and of the API can be half a minute apart, and nobody is told too early.
  await expect(sheet(page)).toContainText('0:00 left', { timeout: 30_000 });
  await expect(sheet(page)).toHaveAccessibleName('The hold is over', { timeout: 45_000 });
  await expect(sheet(page)).not.toContainText(/On hold for|\$22/);
});

test('a favorite says at once that a hold is over, and not that somebody else has it', async ({
  people,
  world,
}) => {
  const { hall, seller, buyer, offer } = await firstDeal(people, world);
  const page = await openAt(buyer, hall.showId, '/home');
  await expect(favorites(page)).toContainText('$22On hold for you');
  const asked = page.waitForRequest(/\/v1\/follows\?/, { timeout: 40_000 });
  await release(seller, offer);
  await expect(heading(page)).toHaveText('Your favorites', SOON);
  await asked;
  await expect(favorites(page)).toContainText('$24Same price', { timeout: 3_000 });
  await expect(page.locator('main')).not.toContainText('On hold');
});

// ---- One card ----

test('whoever watches the one card that is on hold for them sees the price that they agreed on', async ({
  people,
  world,
}) => {
  const { hall, buyer } = await firstDeal(people, world);
  const page = await openAt(buyer, hall.showId, '/home');
  await expect(heading(page)).toHaveText('1 waiting for you');
  await expect(waits(page)).toHaveText(
    /^Rui Hachimura\s*30 min left\s*Rui HachimuraOn hold at Booth 7Show the seller/,
  );
  // What runs out is large, and what is only watched is a line.
  await expect(favorites(page)).toHaveText(/^Rui HachimuraPSA 8, Booth 7\$22On hold for you/);
  // Not in all of the page: the same card of another seller can be new, for its own $24.
  await expect(favorites(page)).not.toContainText(/watching|\$24/);
  await expect(waits(page)).not.toContainText(/watching|\$24/);
  await expect(solid(page)).toHaveCount(1);
  for (const width of [320, 768, 1_440]) {
    await page.setViewportSize({ width, height: width < 900 ? 844 : 900 });
    await check(page);
    await takePicture(page, 'home-first-deal');
    await expect(solid(page)).toHaveCount(1);
    await expect(favorites(page)).toContainText('$22');
  }
});

// ---- Two shows at once ----

test('at the other of two shows no booth of the first one is taken for one of this', async ({
  people,
  world,
}) => {
  const { buyer, hall, open } = await busyDay(people, world);
  const elm = await people.addShow({ name: 'Elm Street Card Show' });
  const page = await open('/health');
  await goToShow(page, elm);
  await page.goto('/home');
  await expect(favorites(page)).toHaveCount(4);
  await expect(page.locator('.show-line')).toContainText('Elm Street Card Show');
  await expect(page.locator('.home-favorites')).not.toContainText('Booth');
  // A deal says where it is all the same, with the name of its show.
  await expect(waits(page).nth(1)).toContainText('Booth 7, Lakeport Card Show, 18 min left');
  await check(page);
  await takePicture(page, 'home-other-show');
  await button(page, /^Accept \$80/).click();
  await expect(sheet(page)).toContainText('You pay at Booth 22, Lakeport Card Show.');
  await page.keyboard.press('Escape');
  await button(page, /^Show the seller/).click();
  await expect(sheet(page)).toContainText(/18 min left at Seventh Inning, Lakeport Card Show/);
  await check(page);
  await page.keyboard.press('Escape');
  await wide(page);
  await expect(page.locator('.home-favorites')).not.toContainText('Booth');
  await expect(waits(page).nth(1)).toContainText('On hold at Booth 7, Lakeport Card Show');

  // Somebody else has not said yet at which one they are. Then each booth has the name of its show.
  const other = await buyer.open('/home');
  await expect(favorites(other).first()).toContainText('PSA 9, Booth 14, Lakeport Card Show');
  await wide(other);
  await expect(favorites(other).first().locator('dl')).toContainText(
    'Booth 14, Lakeport Card Show',
  );
  await check(other);
  await takePicture(other, 'home-which-show');
  // And at the right one the number is enough.
  await goToShow(other, hall.showId);
  await other.goto('/home');
  await expect(favorites(other)).toHaveCount(4);
  await expect(favorites(other).first().locator('dl')).toContainText('Booth 14');
  // Not in all of the page: its last line says which show is on.
  await expect(other.locator('.home-favorites')).not.toContainText('Lakeport Card Show');
  await expect(waits(other).nth(1)).toContainText('On hold at Booth 7');
  await expect(waits(other).nth(1)).not.toContainText('Lakeport Card Show');
});

// ---- An answer in a full hall ----

/** From now on this answer needs so long. */
async function slow(page: Page, path: string, ms: number): Promise<void> {
  await page.context().route(path, async (route: Route) => {
    await new Promise((resolve) => setTimeout(resolve, ms));
    await route.fallback();
  });
}

test('after a yes, a counter and a no the page says so at once, also when the list is slow', async ({
  people,
  world,
}) => {
  const { open } = await busyDay(people, world);
  const page = await open('/home');
  await expect(favorites(page)).toHaveCount(4);
  await slow(page, '**/v1/me/waiting', 12_000);
  await button(page, /^Accept \$80/).click();
  await button(sheet(page), /^Accept/).click();
  await expect(sheet(page)).toBeHidden();
  const quick = { timeout: 1_500 };
  await expect(button(page, /^Accept \$80/)).toHaveCount(0, quick);
  await expect(waits(page).nth(1)).toHaveText(
    /^Bryce YoungBooth 22, 30 min left\s*Show the seller/,
    quick,
  );
  await expect(favorite(page, 'Bryce Young')).toContainText('$80On hold for you', quick);
  await expect(heading(page)).toHaveText('5 waiting for you', quick);

  await button(page, /^Accept \$180/).click();
  await button(sheet(page), /^Counter$/).click();
  await sheet(page).getByLabel('You ask for').fill('200');
  await button(sheet(page), /^Send/).click();
  await expect(sheet(page)).toBeHidden();
  await expect(heading(page)).toHaveText('4 waiting for you', quick);
  await expect(button(page, /^Accept \$180/)).toHaveCount(0, quick);
  await expect(page.getByRole('link', { name: '1 more, and your 3 offers' })).toBeVisible(quick);
});

test('a no takes the offer away at once', async ({ people, world }) => {
  const { open } = await busyDay(people, world);
  const page = await open('/home');
  await expect(favorites(page)).toHaveCount(4);
  await slow(page, '**/v1/me/waiting', 12_000);
  await button(page, /^Accept \$80/).click();
  await button(sheet(page), /^Decline$/).click();
  await expect(sheet(page)).toBeHidden();
  await expect(heading(page)).toHaveText('4 waiting for you', { timeout: 1_500 });
  await expect(button(page, /^Accept \$80/)).toHaveCount(0, { timeout: 1_500 });
});

test('when somebody else was faster, one line says so, and leads to how it ended', async ({
  people,
  world,
}) => {
  const { open, hall, items, offers, scene } = await busyDay(people, world);
  const page = await open('/home');
  await button(page, /^Accept \$80/).click();
  // The page has not heard of it yet when somebody taps.
  await slow(page, '**/v1/me/waiting', 4_000);
  const other = await people.addPerson({ displayName: 'Maya Patel' });
  const { id } = await scene.offer(other, items.young, 85);
  await scene.accept(hall.northside, id);
  await button(sheet(page), /^Accept/).click();
  const lines = sheet(page).locator('.note');
  await expect(lines).toHaveText(/^This offer has changed\.\s*See what happened$/);
  await expect(button(sheet(page), /^Accept/)).toBeDisabled();
  await expect(sheet(page)).not.toContainText('Here is what happened');
  // Also when the list has come.
  await expect(page.locator('h1')).toHaveText('4 waiting for you', SOON);
  await expect(lines).toHaveText(/^This offer has changed\.\s*See what happened$/);
  await check(page);
  await takePicture(page, 'home-taken');
  await lines.getByRole('link').click();
  await expect(page).toHaveURL(`/deals/offers/${offers.counter}`);
  await expect(
    page.getByText('The seller has agreed on something else for this card.'),
  ).toBeVisible();
});

const CHANGED = 'This offer has changed. Close this and look at it again.';

test('another price for an offer that has just ended: one line says so, and not two', async ({
  people,
  world,
}) => {
  const { open, hall, items, scene } = await busyDay(people, world);
  const page = await open('/home');
  await button(page, /^Accept \$80/).click();
  await button(sheet(page), /^Counter$/).click();
  await sheet(page).getByLabel('Your offer').fill('78');
  await slow(page, '**/v1/me/waiting', 4_000);
  const { id } = await scene.offer(await people.addPerson(), items.young, 85);
  await scene.accept(hall.northside, id);
  await button(sheet(page), /^Send/).click();
  await expect(sheet(page).locator('.note')).toHaveText(CHANGED);
  await expect(page.locator('h1')).toHaveText('4 waiting for you', SOON);
  await expect(sheet(page).locator('.note')).toHaveText(CHANGED);
  await expect(sheet(page).getByLabel('Your offer')).toHaveValue('78');
});

test.describe('while people can pay online', () => {
  test.use({ payments: 'on' });

  test('an offer online that has just ended says so once, and buys nothing', async ({
    people,
    world,
  }) => {
    const scene = createScene(world);
    const { ramsey, showId } = await addHall(people);
    await people.allowPayouts(ramsey);
    const buyer = await people.addBuyer();
    const { paymentMethods } = await buyer.ask('GET /v1/me/payment-methods');
    const itemId = await scene.sell(ramsey, 'harden', 5_000, '10', { ships: true });
    const offer = await buyer.ask('POST /v1/items/{itemId}/offers', {
      path: { itemId },
      body: {
        channel: 'online',
        amountCents: 4_000,
        shippingPaidBy: 'seller',
        paymentMethodId: paymentMethods[0]?.id ?? '',
      },
    });
    const { id } = await ramsey.ask('POST /v1/offers/{offerId}/counter', {
      path: { offerId: offer.id },
      body: { amountCents: 4_500, shippingPaidBy: 'seller' },
    });
    const page = await openAt(buyer, showId, '/home');
    await button(page, /^Buy it for \$45/).click();
    const buy = button(sheet(page), /^Buy it for \$45/);
    await expect(buy).toBeEnabled();
    await slow(page, '**/v1/me/waiting', 4_000);
    await ramsey.ask('POST /v1/offers/{offerId}/withdraw', { path: { offerId: id } });
    await buy.click();
    await expect(sheet(page).locator('.note')).toHaveText(CHANGED);
    await expect(buy).toBeDisabled();
    const { status, sale } = await buyer.ask('GET /v1/offers/{offerId}', { path: { offerId: id } });
    expect([status, sale]).toEqual(['withdrawn', null]);
  });
});

// ---- The connection ----

test('when the Wi-Fi of a hall answers again, all parts come back and not only the first', async ({
  people,
  world,
}) => {
  const { open } = await busyDay(people, world);
  const page = await open('/home');
  await expect(favorites(page)).toHaveCount(4);
  // The phone still thinks that it has a connection, and nothing gets through.
  await page.context().route('**/v1/**', (route) => route.abort('timedout'));
  await page.reload();
  await expect(page.locator('main .note')).toHaveCount(1, { timeout: 40_000 });
  await expect(favorites(page)).toHaveCount(0);
  await page.context().unrouteAll({ behavior: 'ignoreErrors' });
  await expect(heading(page)).toHaveText('5 waiting for you', { timeout: 40_000 });
  await expect(favorites(page)).toHaveCount(4);
  await expect(page.getByRole('heading', { name: 'New cards' })).toBeVisible();
  await expect(page.locator('main .note')).toHaveCount(0);
});

for (const [path, says] of [
  ['/watching', 'LeBron James'],
  ['/deals', 'Bryce Young'],
  ['/cards', 'LeBron James'],
] as const) {
  test(`${path} opened without a connection comes back by itself too`, async ({
    people,
    world,
  }) => {
    const { open } = await busyDay(people, world);
    const page = await open(path);
    await expect(page.locator('main').getByText(says).first()).toBeVisible();
    await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
    await cutConnection(page);
    await page.reload();
    await expect(page.locator('main .note').first()).toBeVisible();
    await restoreConnection(page);
    await expect(page.locator('main').getByText(says).first()).toBeVisible();
    await expect(page.locator('main .note.bad')).toHaveCount(0);
  });
}

// ---- The show ----

test('the show closes and opens while somebody looks at the page, although nothing else happens', async ({
  people,
}) => {
  const now = Date.now();
  const at = (seconds: number) => new Date(now + seconds * 1_000);
  const day = (from: number, to: number) => ({
    opensAt: at(from).toISOString(),
    closesAt: at(to).toISOString(),
  });
  const showId = await people.addShow({
    name: 'Short Card Show',
    startsAt: at(-3_600),
    endsAt: at(20 * 3_600),
    days: [day(-3_600, 40), day(75, 20 * 3_600)],
  });
  const page = await openAt(await people.addPerson(), showId, '/health');
  await wide(page);
  await page.goto('/home');
  const foot = page.locator('.show-foot');
  await expect(foot).toHaveText(/^Short Card ShowOpen until/);
  await expect(foot).toHaveText(/^Short Card ShowClosed, opens to(?:day|morrow) at/, {
    timeout: 45_000,
  });
  await expect(foot.locator('.ring')).toBeVisible();
  await expect(foot).toHaveText(/^Short Card ShowOpen until/, { timeout: 45_000 });
  await expect(foot.locator('.ring')).toHaveCount(0);
});

// ---- The numbers of two pages ----

test('the numbers of Deals add up to the one of Home', async ({ people, world }) => {
  const { open } = await busyDay(people, world);
  const page = await open('/home');
  await expect(heading(page)).toHaveText('5 waiting for you');
  await page.getByRole('link', { name: 'All deals' }).click();
  await expect(page.getByRole('heading', { name: 'Your turn' })).toBeVisible();
  const turns = page.locator('section').filter({ hasText: 'Your turn' }).locator('.rows > li');
  await expect(turns).toHaveCount(4);
  await expect(page.getByRole('link', { name: 'Pending (4)' })).toBeVisible();
  await page.getByRole('link', { name: 'Messages (1)' }).click();
  await expect(page.getByRole('link', { name: 'Pending (4)' })).toBeVisible();
});

// ---- Rows of cards ----

test('no name of a new card breaks in the middle of a word, and no card stands alone', async ({
  people,
  world,
}) => {
  const { open } = await busyDay(people, world);
  const page = await open('/home');
  const shelf = page.locator('.home-shelf');
  await expect(shelf.locator('li').first()).toBeVisible();
  for (const width of [320, 390, 640, 768, 900, 1_024, 1_279, 1_280, 1_440]) {
    await page.setViewportSize({ width, height: 900 });
    const found = await shelf.locator('li:visible').evaluateAll((all) =>
      all.map((one) => {
        const name = one.querySelector('.home-name');
        const text = name?.firstChild;
        const broken = [];
        if (name && text) {
          for (const { index, 0: word } of (text.textContent ?? '').matchAll(/\S+/g)) {
            const range = document.createRange();
            range.setStart(text, index);
            range.setEnd(text, index + word.length);
            if (range.getClientRects().length > 1) broken.push(word);
          }
        }
        return { top: Math.round(one.getBoundingClientRect().top), broken };
      }),
    );
    expect(
      found.flatMap(({ broken }) => broken),
      `${width}`,
    ).toEqual([]);
    const tops = found.map(({ top }) => top);
    const inRows = [...new Set(tops)].map((top) => tops.filter((one) => one === top).length);
    expect(Math.min(...inRows), `${width}: ${inRows.join()}`).toBeGreaterThan(1);
  }
  await page.setViewportSize({ width: 1_024, height: 900 });
  await takePicture(page, 'home-shelf');
});
