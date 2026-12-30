import type { Page } from '@playwright/test';

import { check, cutConnection, expect, takePicture, test } from './person.ts';

// Somebody opens the app for the first time in a hall with bad reception: nothing is on their phone yet.

const FILES = '**/_next/static/**/*.js';
const TOO_LONG = 'This takes long. The Wi-Fi may be full.';
const heading = (page: Page) => page.getByRole('heading', { level: 1 });

/** The clock stands still, so the app does not load its other screens by itself. */
async function openCards(page: Page): Promise<void> {
  await page.clock.install();
  await page.clock.pauseAt(Date.now() + 60_000);
  await page.goto('/cards');
  await expect(heading(page)).toHaveText('All cards');
}

/** All files of the app that are asked for from now on hang, until the test lets them through. */
async function holdFiles(page: Page): Promise<{ isAsked: () => boolean; free: () => void }> {
  const { promise, resolve } = Promise.withResolvers<void>();
  let isAsked = false;
  await page.route(FILES, async (route) => {
    isAsked = true;
    await promise;
    await route.continue().catch(() => {}); // whoever has asked is gone
  });
  return { isAsked: () => isAsked, free: resolve };
}

for (const reducedMotion of ['no-preference', 'reduce'] as const) {
  test(`when scripts get lost the page says so and has a way on (${reducedMotion})`, async ({
    page,
    errors,
  }) => {
    await page.emulateMedia({ reducedMotion });
    const asked = new Set<string>();
    await page.route(FILES, (route) => {
      const url = route.request().url();
      if (asked.has(url)) return route.continue();
      asked.add(url);
      return route.abort('connectionreset');
    });
    await page.goto('/cards');
    await expect(page.getByText('Dealt Cards', { exact: true })).toBeVisible();
    await expect(page.getByText(TOO_LONG)).toBeVisible();
    await check(page);
    await takePicture(page, 'first-visit-lost');
    await page.getByRole('link', { name: 'Load again' }).click();
    await expect(heading(page)).toHaveText('All cards');
    await expect(page).toHaveURL(/\/cards$/);
    errors.splice(0); // the browser says that the scripts got lost
  });
}

for (const reducedMotion of ['no-preference', 'reduce'] as const) {
  test(`on a normal start nobody sees that sentence, and nothing jumps (${reducedMotion})`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion });
    const files = await holdFiles(page);
    await page.goto('/cards', { waitUntil: 'commit' });
    const name = page.getByText('Dealt Cards', { exact: true });
    await expect(name).toBeVisible();
    const help = page.getByText(TOO_LONG);
    /** How the page is so long after its start. */
    const lookAt = async (ms: number) => {
      await help.evaluate((text, time) => {
        const [animation] = text.parentElement?.getAnimations() ?? [];
        if (animation === undefined) throw new Error('It is there at once');
        animation.pause();
        animation.currentTime = time;
      }, ms);
      return { isVisible: await help.isVisible(), place: await name.boundingBox() };
    };
    const { isVisible, place } = await lookAt(7_900);
    expect(isVisible).toBe(false);
    expect(await lookAt(8_000)).toEqual({ isVisible: true, place });
    files.free();
    await expect(heading(page)).toHaveText('All cards'); // a slow start goes on by itself
    await expect(help).toHaveCount(0);
  });
}

/** The page of the show itself. Its title is the name of one that is on, or a question when another test has one too. */
const hasOpened = (page: Page) =>
  expect(page.locator('main').locator('.show, .empty').first()).toBeVisible();

test('a tap on a tab shows something while its page hangs, and after a while a word', async ({
  page,
}) => {
  await openCards(page);
  const files = await holdFiles(page);
  await page.getByRole('link', { name: 'Show' }).click();
  await expect.poll(files.isAsked).toBe(true);
  await page.clock.runFor(2_000);
  await expect(heading(page)).toHaveText('Show');
  await expect(page.getByRole('link', { name: 'Show' })).toHaveAttribute('aria-current', 'page');
  await page.clock.runFor(8_000);
  await expect(page.getByText(TOO_LONG)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
  await page.clock.resume();
  await check(page);

  files.free();
  await expect(page.getByText(TOO_LONG)).toHaveCount(0);
  await hasOpened(page);
  await expect(page.getByRole('button', { name: 'Back' })).toHaveCount(0);
});

test('and a tap on "Try again" there asks once more', async ({ page }) => {
  await openCards(page);
  const asked = new Set<string>();
  await page.route(FILES, async (route) => {
    const url = route.request().url();
    if (asked.has(url)) await route.continue();
    else asked.add(url); // no answer
  });
  await page.getByRole('link', { name: 'Show' }).click();
  await page.clock.runFor(2_000);
  await expect(heading(page)).toHaveText('Show');
  await page.clock.runFor(8_000);
  await page.clock.resume();
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText(TOO_LONG)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Back' })).toHaveCount(0);
  await hasOpened(page);
});

test('without a connection it says at once that the page did not load, and that stays', async ({
  page,
}) => {
  await openCards(page);
  await cutConnection(page);
  await page.getByRole('link', { name: 'Show' }).click();
  // The browser asks for a file more than once, with a short time in between.
  const title = async () => {
    await page.clock.runFor(50);
    return heading(page).innerText();
  };
  await expect.poll(title).toBe('This page did not load.');
  await page.clock.runFor(10_000);
  await expect(page.getByRole('button', { name: 'Load again' })).toBeVisible();
  await expect(heading(page)).toHaveText('This page did not load.');
});

test('the filters open while their part of the app is on its way', async ({ page }) => {
  await openCards(page);
  const files = await holdFiles(page);
  await page.getByRole('button', { name: 'Filters' }).click();
  const sheet = page.getByRole('dialog', { name: 'Filters' });
  await expect(sheet).toBeVisible();
  await page.clock.runFor(8_000);
  await expect(sheet.getByText(TOO_LONG)).toBeVisible();
  files.free();
  await expect(sheet.getByLabel('Sport')).toBeVisible();
});

test('a file that got lost while the app was put on the phone comes with the next start', async ({
  page,
  errors,
}) => {
  const context = page.context();
  let lost: string | undefined;
  await context.route(FILES, (route) => {
    const request = route.request();
    const isOurs = request.serviceWorker() !== null && lost === undefined;
    if (!isOurs) return route.continue();
    lost = request.url();
    return route.abort('connectionreset');
  });
  await page.goto('/cards');
  await expect.poll(() => lost).toBeDefined();
  const workers = () =>
    page.evaluate(async () => {
      const found = await navigator.serviceWorker.getRegistration();
      return [found?.installing, found?.waiting, found?.active].map((one) => one?.state);
    });
  await expect.poll(workers).toEqual([undefined, undefined, undefined]); // all or nothing
  await page.reload();
  await expect.poll(workers).toEqual([undefined, undefined, 'activated']);
  await cutConnection(page);
  await page.goto('/shows');
  await expect(heading(page)).toHaveText('Show'); // nobody has asked for the shows before
  errors.splice(0);
});
