import type { Locator, Page } from '@playwright/test';
import sharp from 'sharp';

import {
  check,
  cutConnection,
  expect,
  type People,
  type Person,
  restoreConnection,
  test,
} from './person.ts';
import { EDGE, studioPicture, type TestPicture, wholePhoto } from './pictures.ts';

// Cards without the grey ground of their pictures (D82): nothing of a card is lost, nothing of the ground is left, all cards
// of a row stand on one line, and nothing moves while a picture loads.

const main = (page: Page) => page.getByRole('main');
const tiles = (page: Page) => main(page).locator('.tile');
/** What one sees of a photo: the card alone, or all of a whole photo. */
const FORMS = '.cut, .whole img';

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}
const boxOf = async (one: Locator): Promise<Box> => {
  const box = await one.boundingBox();
  if (box === null) throw new Error('It is not on the page');
  return box;
};

const KINDS = ['slab', 'card', 'wide', 'narrow', 'whole', 'none'] as const;
type Kind = (typeof KINDS)[number];
/** A shop with one card of each kind. They stand in the order in which they are here. */
async function openShop(people: People): Promise<{ seller: Person; ids: Record<Kind, string> }> {
  const seller = await people.addSeller();
  const ids: Partial<Record<Kind, string>> = {};
  for (const [index, kind] of KINDS.entries()) {
    const picture: TestPicture | undefined =
      kind === 'none'
        ? undefined
        : kind === 'whole'
          ? await wholePhoto()
          : await studioPicture(kind);
    const { id } = await people.addItem(seller, {
      priceCents: 1_000 * (index + 1),
      ...(kind !== 'slab' && { slab: null }),
      ...(picture && { picture }),
    });
    ids[kind] = id;
  }
  return { seller, ids: ids as Record<Kind, string> };
}
const listOf = ({ handle }: Person) => `/cards?seller=${handle}&sort=price_low`;
const tileOf = (page: Page, id: string) =>
  tiles(page).filter({ has: page.locator(`a[href="/items/${id}"]`) });

/** All pictures of this part have come, and are drawn. */
const isLoaded = (part: Locator) =>
  expect
    .poll(() =>
      part.locator('img').evaluateAll(async (all: HTMLImageElement[]) => {
        if (!all.every(({ complete, naturalWidth }) => complete && naturalWidth > 0)) return false;
        await Promise.all(all.map((one) => one.decode()));
        return true;
      }),
    )
    .toBe(true);

/** The pixels of the screen around something, and where it begins and ends in them. */
async function photograph(page: Page, form: Locator) {
  const box = await boxOf(form);
  const around = 12;
  const clip = {
    x: Math.floor(box.x) - around,
    y: Math.floor(box.y) - around,
    width: Math.ceil(box.width) + 2 * around + 1,
    height: Math.ceil(box.height) + 2 * around + 1,
  };
  const file = await page.screenshot({ clip, animations: 'disabled' });
  const { data, info } = await sharp(file)
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const scale = info.width / clip.width;
  const at = (x: number, y: number) => {
    const start = (Math.floor(y) * info.width + Math.floor(x)) * 3;
    return [...data.subarray(start, start + 3)] as [number, number, number];
  };
  return {
    at,
    left: (box.x - clip.x) * scale,
    top: (box.y - clip.y) * scale,
    right: (box.x - clip.x + box.width) * scale,
    bottom: (box.y - clip.y + box.height) * scale,
  };
}
const isEdge = ([r, g, b]: [number, number, number]) =>
  Math.max(Math.abs(r - EDGE[0]), Math.abs(g - EDGE[1]), Math.abs(b - EDGE[2])) < 60;
/** The page, or the narrow shadow on it: never darker than that of the look, and grey. */
const isPage = (colour: [number, number, number]) =>
  Math.max(...colour) - Math.min(...colour) < 12 && Math.min(...colour) > 120;

/**
 * At each side the card begins with the first pixel, and in the corners there is no grey of the stage. The browser draws a
 * picture a moment after it has come, so it can look more than once.
 */
const hasOnlyTheCard = (page: Page, form: Locator, isSlab: boolean): Promise<void> =>
  expect(() => lookAtEdges(page, form, isSlab)).toPass({ timeout: 10_000 });

async function lookAtEdges(page: Page, form: Locator, isSlab: boolean): Promise<void> {
  const { at, left, top, right, bottom } = await photograph(page, form);
  const [x, y] = [(left + right) / 2, (top + bottom) / 2];
  // Half a pixel can be a mix of both, so the one after it.
  const sides = {
    left: [at(left - 2, y), at(left + 2, y)],
    right: [at(right + 2, y), at(right - 2, y)],
    top: [at(x, top - 2), at(x, top + 2)],
    bottom: [at(x, bottom + 2), at(x, bottom - 2)],
  } as const;
  for (const [side, [out, inside]] of Object.entries(sides)) {
    expect({ side, out: isPage(out), inside: isSlab || isEdge(inside) }).toEqual({
      side,
      out: true,
      inside: true,
    });
  }
  // From each corner along the diagonal: the page, and then the card. The ground of the stage is light and grey too, but it is
  // never next to the card any more, or there would be more than two mixed pixels between the two.
  for (const [cx, cy, dx, dy] of [
    [left, top, 1, 1],
    [right, top, -1, 1],
    [left, bottom, 1, -1],
    [right, bottom, -1, -1],
  ] as const) {
    const way = Array.from({ length: 24 }, (_, k) => at(cx + dx * (k + 0.5), cy + dy * (k + 0.5)));
    const first = way.findIndex((colour) => Math.min(...colour) < 120);
    expect(first).toBeGreaterThanOrEqual(0);
    // A raw card has a sharp corner, and a slab one of a few pixels.
    expect(first).toBeLessThanOrEqual(isSlab ? 7 : 3);
    // Below the card the shadow of the look comes first. Above it there is only a trace of that.
    const greys = way.slice(0, first).filter((colour) => Math.min(...colour) < 243);
    if (dy > 0) expect(greys.length).toBeLessThanOrEqual(3);
  }
}

for (const [name, viewport] of Object.entries({
  phone: { width: 390, height: 844 },
  computer: { width: 1_440, height: 900 },
})) {
  test.describe(`on a ${name}`, () => {
    test.use({ viewport, deviceScaleFactor: 2, isMobile: name === 'phone' });

    test('a list shows the cards alone, all on one line, and a card without a case a little smaller', async ({
      page,
      people,
    }) => {
      const { seller, ids } = await openShop(people);
      await page.goto(listOf(seller));
      await expect(tiles(page)).toHaveCount(KINDS.length);
      await isLoaded(main(page));

      const forms = {} as Record<Kind, Box>;
      for (const kind of KINDS) {
        const tile = tileOf(page, ids[kind]);
        forms[kind] = await boxOf(tile.locator(kind === 'none' ? '.none' : FORMS));
        const { x, width } = await boxOf(tile);
        // The words begin below its left edge.
        expect(Math.abs(forms[kind].x - x)).toBeLessThan(0.6);
        const part = { slab: 1, card: 0.8, wide: 1, narrow: 0.8, whole: 0.84, none: 1 }[kind];
        expect({ kind, part: forms[kind].width / width }).toEqual({
          kind,
          part: expect.closeTo(part, 1) as unknown,
        });
      }
      const { slab, card, wide, narrow, whole } = forms;
      expect(card.width / slab.width).toBeCloseTo(0.8, 2);
      expect(slab.height / slab.width).toBeCloseTo(1 / 0.605, 2);
      expect(card.height / card.width).toBeCloseTo(1.4, 1);
      expect(wide.width / wide.height).toBeCloseTo(1.4, 1);
      expect(narrow.height).toBeLessThanOrEqual(slab.height);
      expect(whole.height).toBeLessThanOrEqual(card.height + 1);

      // Whatever is in one row stands on one line, also the number of a card without a photo, and so do the prices below.
      const foots = KINDS.map((kind) => ({
        row: 0,
        x: forms[kind].x,
        foot: forms[kind].y + forms[kind].height,
      }));
      const rows = Map.groupBy(foots, ({ foot }) => Math.round(foot));
      const across = new Set(foots.map(({ x }) => Math.round(x))).size;
      expect(across).toBe(name === 'phone' ? 2 : 4);
      expect(rows.size).toBe(Math.ceil(KINDS.length / across));

      for (const kind of ['slab', 'card', 'wide', 'narrow'] as const) {
        const form = tileOf(page, ids[kind]).locator('.cut');
        await form.scrollIntoViewIfNeeded();
        await hasOnlyTheCard(page, form, kind === 'slab');
      }
      // A whole photo has no shadow, and shows to its edge.
      await expect(tileOf(page, ids.whole).locator('.whole')).toHaveCSS('box-shadow', 'none');
      await expect(tileOf(page, ids.none)).toContainText('No photo yet');
      await check(page);

      // Sharp on a good screen, and never the large file: there are two pixels of the card for each point.
      for (const kind of ['slab', 'card', 'wide', 'narrow'] as const) {
        const form = tileOf(page, ids[kind]).locator('.cut');
        const { src, has } = await form.locator('img').evaluate((one: HTMLImageElement) => ({
          src: one.currentSrc,
          has: (one.naturalWidth * (one.parentElement?.clientWidth ?? 0)) / one.clientWidth,
        }));
        expect(src).toContain('-thumbnail.webp');
        expect({ kind, isSharp: has >= 2 * forms[kind].width }).toEqual({ kind, isSharp: true });
      }
    });

    test('nothing moves while the pictures load', async ({ page, people }) => {
      const { seller, ids } = await openShop(people);
      const { promise, resolve } = Promise.withResolvers<void>();
      await page.route(/-(?:thumbnail|large)\.webp/, async (route) => {
        await promise;
        await route.continue().catch(() => {});
      });
      await page.goto(listOf(seller));
      await expect(tiles(page)).toHaveCount(KINDS.length);
      const places = () =>
        tiles(page).evaluateAll((all) =>
          all.map((tile) => {
            const at = [tile, ...tile.querySelectorAll('.stand, .cut, .body, .name')];
            return at.map((one) => {
              const { x, y, width, height } = one.getBoundingClientRect();
              return [x, y, width, height].map((value) => Math.round(value * 10) / 10).join(' ');
            });
          }),
        );
      const before = await places();
      expect(before.flat().length).toBeGreaterThan(KINDS.length * 4);
      resolve();
      for (const kind of KINDS) await tileOf(page, ids[kind]).scrollIntoViewIfNeeded();
      await isLoaded(main(page));
      await page.evaluate(() => scrollTo(0, 0));
      expect(await places()).toEqual(before);

      // The page of one card too.
      await page.goto(`/items/${ids.card}`);
      await expect(main(page).locator('.sides .cut')).toBeVisible();
      const card = await boxOf(main(page).locator('.sides .cut'));
      await isLoaded(main(page).locator('.sides'));
      expect(await boxOf(main(page).locator('.sides .cut'))).toEqual(card);
    });

    test('whoever judges a card sees all of it, with the ground around its edges', async ({
      page,
      people,
    }) => {
      const { ids } = await openShop(people);
      await people.addPhoto(ids.card, 'back', await studioPicture('card'));
      await people.addPhoto(ids.card, 'other', await wholePhoto());
      await page.goto(`/items/${ids.card}`);
      const front = page.getByRole('button', { name: 'Front, show it large' });
      await isLoaded(front);
      await hasOnlyTheCard(page, front.locator('.cut'), false);
      await expect(front.locator('img')).toHaveAttribute('src', /-large\.webp/);
      await check(page);

      await front.click();
      const large = page.getByRole('dialog', { name: /^Front of/ });
      const all = await boxOf(large.locator('img'));
      expect(all.width / all.height).toBeCloseTo(1_440 / 2_200, 2); // the file, and not a part of it
      // Nobody sees where the file ends: the page has the ground of the stage.
      const file = await page.screenshot();
      const { data, info } = await sharp(file)
        .removeAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      const scale = info.width / viewport.width;
      const at = (x: number, y: number) => {
        const start = (Math.floor(y * scale) * info.width + Math.floor(x * scale)) * 3;
        return [...data.subarray(start, start + 3)];
      };
      for (const y of [all.y + 6, all.y + all.height - 6]) {
        const [out, inside] = [at(all.x - 4, y), at(all.x + 4, y)];
        out.forEach((value, c) =>
          expect(Math.abs(value - (inside[c] ?? 0))).toBeLessThanOrEqual(3),
        );
      }
      await page.keyboard.press('Escape');

      // One more photo is as somebody took it.
      const more = page.getByRole('button', { name: 'Photo 3, show it large' });
      await expect(more.locator('.whole')).toHaveCount(1);
      await expect(more.locator('.cut')).toHaveCount(0);
    });
  });
}

test('an answer from before has no word about it, and the whole picture shows', async ({
  page,
  people,
}) => {
  const { seller, ids } = await openShop(people);
  await page.route(/\/v1\/(?:listings|items)/, async (route) => {
    const answer = await route.fetch();
    const text = (await answer.text()).replaceAll(/,"cut":(?:null|\{[^}]*\})/g, '');
    expect(text).not.toContain('"cut"');
    await route.fulfill({ response: answer, body: text });
  });
  await page.goto(listOf(seller));
  await expect(tiles(page)).toHaveCount(KINDS.length);
  await expect(main(page).locator('.cut')).toHaveCount(0);
  await expect(main(page).locator('.whole')).toHaveCount(5);
  await isLoaded(main(page));
  await check(page);
  await page.goto(`/items/${ids.slab}`);
  await expect(main(page).locator('.sides .whole')).toHaveCount(1);
});

test('the inventory on a phone from before opens, and has the new form after the next look', async ({
  people,
}) => {
  const { seller } = await openShop(people);
  const page = await seller.open('/inventory');
  const rows = main(page).locator('.row-photo');
  await expect(rows).toHaveCount(KINDS.length);
  await expect(rows.locator('.cut')).toHaveCount(4);
  // What this phone has kept, as the version before has written it.
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const names = (await indexedDB.databases()).map(({ name }) => name ?? '');
        let changed = 0;
        for (const name of names) {
          const database = await new Promise<IDBDatabase>((resolve, reject) => {
            const asked = indexedDB.open(name);
            asked.addEventListener('success', () => resolve(asked.result));
            asked.addEventListener('error', () => reject(new Error('It does not open')));
          });
          for (const store of database.objectStoreNames) {
            await new Promise<void>((resolve) => {
              const work = database.transaction(store, 'readwrite');
              work.addEventListener('complete', () => resolve());
              const asked = work.objectStore(store).openCursor();
              asked.addEventListener('success', () => {
                const cursor = asked.result;
                if (cursor === null) return;
                const value = cursor.value as unknown;
                const text = JSON.stringify(value);
                if (text?.includes('"cut"') && !(value instanceof Blob)) {
                  changed += 1;
                  cursor.update(
                    JSON.parse(text, (key, one: unknown) => (key === 'cut' ? undefined : one)),
                  );
                }
                cursor.continue();
              });
            });
          }
          database.close();
        }
        return changed;
      }),
    )
    .toBeGreaterThanOrEqual(4);
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  await cutConnection(page);
  await page.reload();
  await expect(rows).toHaveCount(KINDS.length);
  await expect(rows.locator('.cut')).toHaveCount(0);
  await restoreConnection(page);
  await page.getByRole('button', { name: 'Load again' }).first().click();
  await expect(rows.locator('.cut')).toHaveCount(4);
});

test('the page of the web server has the same cards at the same places, without a style of its own in an element', async ({
  browser,
  page,
  people,
  world,
  errors,
}) => {
  const seller = await people.addSeller();
  const first = await people.addItem(seller, { picture: await studioPicture('slab') });
  const { card } = await seller.ask('GET /v1/items/{itemId}', { path: { itemId: first.id } });
  for (const picture of [await studioPicture('card'), await wholePhoto(), undefined]) {
    const { id } = await seller.ask('POST /v1/items', {
      body: { sellerId: seller.sellerId, cardId: card?.id ?? '', priceCents: 900 },
    });
    if (picture) await people.addPhoto(id, 'front', picture);
    await seller.ask('POST /v1/items/bulk', {
      body: { sellerId: seller.sellerId, itemIds: [id], visibility: 'live' },
    });
  }
  const path = `/cards/${card?.id}`;
  const look = async (one: Page) => {
    await expect(tiles(one)).toHaveCount(4);
    await isLoaded(main(one));
    return tiles(one)
      .locator('.cut, .whole, .none, .name')
      .evaluateAll((all) =>
        all.map((part) => {
          const { x, y, width, height } = part.getBoundingClientRect();
          const { borderRadius, boxShadow } = getComputedStyle(part);
          return [x, y, width, height].map(Math.round).join(' ') + borderRadius + boxShadow;
        }),
      );
  };
  // Without any script it stays as the web server has drawn it.
  const bare = await browser.newContext({
    javaScriptEnabled: false,
    viewport: { width: 390, height: 844 },
  });
  const problems: string[] = [];
  bare.on('console', (message) => message.type() === 'error' && problems.push(message.text()));
  const still = await bare.newPage();
  await expect(async () => {
    const answer = await still.goto(world.appUrl + path);
    const html = (await answer?.text()) ?? '';
    expect(html).toContain('class="cut');
    expect(html).not.toContain(' style=');
  }).toPass();
  const drawn = await look(still);
  expect(drawn.join()).toContain('%');
  await bare.close();
  expect(problems).toEqual([]);

  await page.goto(path);
  await expect(page.getByRole('button', { name: /^Follow|^Watch/ }).first()).toBeVisible();
  expect(await look(page)).toEqual(drawn);
  expect(errors).toEqual([]);
});

test('high contrast, large letters and no movement change nothing about what one sees', async ({
  page,
  people,
}) => {
  const { seller, ids } = await openShop(people);
  await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 1_440, height: 900 });
  await page.goto(listOf(seller));
  await expect(tiles(page)).toHaveCount(KINDS.length);
  await isLoaded(main(page));
  const slab = tileOf(page, ids.slab).locator('.cut');
  await slab.hover();
  await expect(slab).toHaveCSS('transform', 'none');
  await check(page);
  for (const width of [320, 390, 1_440]) {
    await page.setViewportSize({ width, height: 844 });
    await page.evaluate(() => (document.documentElement.style.fontSize = '32px'));
    await check(page);
    const [form, tile] = [await boxOf(slab), await boxOf(tileOf(page, ids.slab))];
    expect(form.width).toBeLessThanOrEqual(tile.width + 0.5);
  }
});
