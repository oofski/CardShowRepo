import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { FakePhone } from '@app/providers/testing';
import type { Page, Request } from '@playwright/test';
import { build, type InlineConfig, preview } from 'vite';

import {
  check,
  expect,
  type Person,
  push,
  refuse,
  takePicture,
  test,
  type World,
} from './person.ts';

// News, in the app and on a phone where the app is closed, and how the app gets on the home screen.

const heading = (page: Page) => page.getByRole('heading', { level: 1 });
const bell = (page: Page) => page.getByRole('link', { name: /^News/ });
const newsSwitch = (page: Page) => page.getByRole('switch', { name: /News on this phone/ });
const unreadOf = async (person: Person) =>
  (await person.ask('GET /v1/notifications', { query: { unread: 'true' } })).notifications;
const offer = (buyer: Person, itemId: string) =>
  buyer.ask('POST /v1/items/{itemId}/offers', {
    path: { itemId },
    body: { channel: 'booth', amountCents: 38_000 },
  });
const write = (buyer: Person, itemId: string) =>
  buyer.ask('POST /v1/threads', { body: { itemId, body: 'Is it still there? I pay $380.' } });

/**
 * What Google would do, which nobody can reach from here: it gives this browser the address of a phone of the stand-in
 * in host.ts, and takes it back. The address outlives the page.
 */
interface Browser {
  address: Pick<FakePhone, 'endpoint' | 'p256dh' | 'auth'>;
  /** What the person says when the browser asks them. undefined: as it is. */
  answer?: NotificationPermission;
}
function pretendPush({ address, answer }: Browser): void {
  const KEY = 'phone:address';
  const subscription = {
    endpoint: address.endpoint,
    toJSON: () => ({
      endpoint: address.endpoint,
      keys: { p256dh: address.p256dh, auth: address.auth },
    }),
    unsubscribe: async () => {
      localStorage.removeItem(KEY);
      return true;
    },
  };
  Object.assign(PushManager.prototype, {
    getSubscription: async () => (localStorage.getItem(KEY) === null ? null : subscription),
    subscribe: async ({ applicationServerKey, userVisibleOnly }: PushSubscriptionOptionsInit) => {
      const isKey = typeof applicationServerKey === 'string' && applicationServerKey.length === 87;
      if (!userVisibleOnly || !isKey) throw new Error('No browser takes that');
      localStorage.setItem(KEY, 'yes');
      return subscription;
    },
  });
  if (answer === undefined) return;
  const ANSWER = 'phone:permission'; // a browser remembers it too
  Object.defineProperty(Notification, 'permission', {
    get: () => localStorage.getItem(ANSWER) ?? 'default',
  });
  Notification.requestPermission = async () => {
    localStorage.setItem(ANSWER, answer);
    return answer;
  };
}
/** What Chrome says once when a page can become an app. */
const offerInstall = (page: Page) =>
  page.evaluate(() => {
    const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
      prompt: async () => Object.assign(globalThis, { hasAsked: true }),
      userChoice: Promise.resolve({ outcome: 'accepted' }),
    });
    dispatchEvent(event);
    if (!event.defaultPrevented) throw new Error('The browser would ask by itself');
  });
const hasAddress = (page: Page) =>
  page.evaluate(() => localStorage.getItem('phone:address') !== null);

async function askStandIn<T>(world: World, name: string): Promise<T> {
  const answer = await fetch(world.controlUrl, {
    method: 'POST',
    body: JSON.stringify({ name, args: [] }),
  });
  return ((await answer.json()) as { result: T }).result;
}
const messagesTo = async (world: World, { endpoint }: Pick<FakePhone, 'endpoint'>) =>
  (await askStandIn<FakePhone[]>(world, 'phones')).find((phone) => phone.endpoint === endpoint)
    ?.messages as { notification: { title: string; navigate: string } }[];
/** The API takes only addresses of the real services, so the phone gets on its list here. */
async function takeDevices(page: Page, world: World, person: Person): Promise<unknown[]> {
  const sent: unknown[] = [];
  await page.context().route('**/v1/me/devices', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    const body = route.request().postDataJSON() as Browser['address'];
    sent.push(body);
    const { endpoint, p256dh, auth } = body;
    const [row] = await world.query(
      `insert into app.push_devices (user_id, endpoint, p256dh, auth) values ($1, $2, $3, $4)
         returning id`,
      [person.id, endpoint, p256dh, auth],
    );
    return route.fulfill({
      status: 201,
      headers: { 'access-control-allow-origin': world.appUrl },
      json: { id: row?.['id'] },
    });
  });
  return sent;
}
const devicesOf = async (world: World, { id }: Person) =>
  (await world.query('select id from app.push_devices where user_id = $1', [id])).length;

test('news leads to what it is about, and stays new when there is more than somebody has seen', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const [card, other] = [await people.addItem(seller), await people.addItem(seller)];
  const buyers = [await people.addPerson(), await people.addPerson(), await people.addPerson()];
  await offer(buyers[0] ?? seller, card.id);
  await offer(buyers[1] ?? seller, card.id);
  await write(buyers[2] ?? seller, other.id);

  const page = await seller.open('/cards');
  await expect(bell(page)).toHaveAccessibleName('News, 2 new');
  await bell(page).click();
  const offers = page.getByRole('link', { name: '2 new offers' });
  await expect(offers).toContainText(card.player);
  await expect(page.getByText('New', { exact: true })).toHaveCount(2);
  await check(page);
  await takePicture(page, 'news');

  // What they have seen on this page. The page of an offer or a conversation also says that its own news is read.
  const isSeen = (request: Request) =>
    request.url().endsWith('/v1/notifications/read') && !!request.postData()?.includes('seen');
  const heard = () => page.waitForResponse((answer) => isSeen(answer.request()));

  // A third one comes, and this page does not know it yet.
  await offer(buyers[2] ?? seller, card.id);
  let isHeard = heard();
  await offers.click();
  await isHeard;
  await expect(page).toHaveURL(/\/deals\/offers\/[\w-]{36}$/);
  await expect(heading(page)).toHaveText('Offer');
  await expect.poll(async () => (await unreadOf(seller)).map(({ text }) => text)).toHaveLength(2);
  expect((await unreadOf(seller)).map(({ text }) => text)).toContain('3 new offers');

  await page.goBack();
  isHeard = heard();
  await page.getByRole('link', { name: 'You have a new message' }).click();
  await isHeard;
  await expect(page).toHaveURL(/\/deals\/messages\/[\w-]{36}$/);
  await expect
    .poll(async () => (await unreadOf(seller)).map(({ text }) => text))
    .toEqual(['3 new offers']);

  await page.goBack();
  await expect(page.getByRole('link', { name: '3 new offers' })).toBeVisible();
  const markAll = page.getByRole('button', { name: 'Mark all as read' });
  // One more comes after they have looked at the list and before the API hears of it.
  await page.route('**/v1/notifications/read', async (route) => {
    if (isSeen(route.request())) await write(buyers[0] ?? seller, other.id);
    await route.continue();
  });
  isHeard = heard();
  await markAll.click();
  await isHeard;
  await page.unrouteAll();
  expect((await unreadOf(seller)).map(({ text }) => text)).toEqual(['You have a new message']);
  // Until the list comes again, it shows the offers as new and not the message.
  const isNew = page.getByRole('listitem').filter({ has: page.getByText('New', { exact: true }) });
  await expect(isNew).toHaveText([/^You have a new message/]);
  await markAll.click();
  await expect(markAll).toBeHidden();
  expect(await unreadOf(seller)).toEqual([]);
  await page.getByRole('button', { name: 'Back' }).click();
  await expect(bell(page)).toHaveAccessibleName('News');
});

test('news about something that has gone is only a text, and nobody has news at first', async ({
  people,
  world,
}) => {
  const person = await people.addPerson();
  const page = await person.open('/news');
  await expect(page.getByText('No news.')).toBeVisible();
  await world.query(
    `insert into app.notifications (user_id, kind, group_id, ref_id) values
       ($1, 'item_cheaper', $2, $2), ($1, 'want_offered', $2, $2)`,
    [person.id, randomUUID()],
  );
  await world.query(`update app.notifications set count = 2 where user_id = $1`, [person.id]);
  await page.reload();
  await expect(page.getByText('A card that you follow has a new price')).toBeVisible();
  // A whole list has no id, and is still there.
  const links = page.locator('main a');
  await expect(links).toHaveCount(1);
  await expect(links).toHaveAttribute('href', '/watching?tab=wants');
});

test('whoever follows a card that is coming soon hears that it is for sale, also when it has no price', async ({
  people,
}) => {
  const [seller, buyer] = [await people.addSeller(), await people.addPerson()];
  const card = await people.addItem(seller, { visibility: 'teaser', priceCents: null });
  const page = await buyer.open(`/items/${card.id}`);
  await expect(page.getByText('Not for sale yet. Follow it, and we tell you.')).toBeVisible();
  await page.getByRole('button', { name: `Follow ${card.player}` }).click();
  await expect
    .poll(async () => (await buyer.ask('GET /v1/follows/ids')).follows.map((one) => one.itemId))
    .toEqual([card.id]);
  // Somebody who has followed it since it was for sale reads the same, and would wait in vain.
  await expect(page.getByText('Not for sale yet.', { exact: true })).toBeVisible();
  await seller.ask('POST /v1/items/bulk', {
    body: { sellerId: seller.sellerId, itemIds: [card.id], visibility: 'live' },
  });
  await expect.poll(() => unreadOf(buyer)).toHaveLength(1);
  await page.goto('/news');
  await page.getByRole('link', { name: /^A card that you follow is for sale now/ }).click();
  await expect(page).toHaveURL(new RegExp(`/items/${card.id}$`));
  await expect(page.getByText('Ask me').first()).toBeVisible();
});

test('somebody who works for two shops gets to the shop that the news is about', async ({
  people,
  world,
}) => {
  const [first, second] = [await people.addSeller(), await people.addSeller()];
  const staff = await people.addStaff(first);
  await world.query(
    `insert into app.seller_members (seller_id, user_id, role) values ($1, $2, 'staff')`,
    [second.sellerId, staff.id],
  );
  const card = await people.addItem(second);
  await write(await people.addPerson(), card.id);
  const page = await staff.open('/news');
  const row = page.getByRole('link', { name: 'You have a new message' });
  await expect(row).toContainText('For Dallas Cards');
  const chosen = () => page.evaluate((id) => localStorage.getItem(`u:${id}:shop`), staff.id);
  expect(await chosen()).toBeNull();
  await row.click();
  await expect(page).toHaveURL(/\/deals\/messages\//);
  expect(await chosen()).toBe(JSON.stringify(second.sellerId));
});

test('the browser offers to install the app at the start, and is asked much later', async ({
  people,
}) => {
  const page = await (await people.addPerson()).open('/cards');
  await expect(heading(page)).toBeVisible();
  // Before the other screens are loaded.
  await offerInstall(page);
  await page.getByRole('link', { name: 'Your account', exact: true }).click();
  await page.getByRole('button', { name: 'Put the app on your home screen' }).click();
  expect(await page.evaluate(() => 'hasAsked' in globalThis)).toBe(true);
  await expect(page.getByRole('dialog')).toBeHidden();
  await page.evaluate(() => dispatchEvent(new Event('appinstalled')));
  await expect(page.getByText('The app is on your home screen.')).toBeVisible();
});

test.describe('on the phone', () => {
  test.skip(({ browserName }) => browserName !== 'chromium', 'only Chromium lets a test send some');

  test('the phone shows one message and replaces it, a tap leads to the offer, and a sign-out ends it', async ({
    people,
    world,
    realPhone,
  }) => {
    const seller = await people.addSeller();
    const [card, buyer] = [await people.addItem(seller), await people.addPerson()];
    const address = await askStandIn<FakePhone>(world, 'addPhone');
    const phone = await realPhone(await seller.signIn());
    const page = await phone.switchOn('/cards');
    await page.context().grantPermissions(['notifications'], { origin: world.appUrl });
    await page.context().addInitScript(pretendPush, { address });
    const sent = await takeDevices(page, world, seller);
    await page.goto('/account');
    await expect(newsSwitch(page)).not.toBeChecked();
    await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
    await newsSwitch(page).click();
    await expect(newsSwitch(page)).toBeChecked();
    await check(page);
    await expect.poll(() => devicesOf(world, seller)).toBe(1);
    const { endpoint, p256dh, auth } = address;
    expect(sent).toEqual([{ endpoint, p256dh, auth }]);
    // The next start has nothing to tell, so it says nothing.
    await page.goto('/cards');
    await expect(bell(page)).toHaveAccessibleName('News');
    expect(sent).toHaveLength(1);

    const [worker] = page.context().serviceWorkers();
    const shown = () =>
      worker?.evaluate(async () => {
        const { registration } = globalThis as unknown as {
          registration: ServiceWorkerRegistration;
        };
        return (await registration.getNotifications()).map(({ title }) => title);
      });
    /** What our worker gave to the service of the browser reaches the phone. */
    const arrive = async (count: number, title: string) => {
      await expect(async () => {
        await world.runJob('news.send');
        expect(await messagesTo(world, address)).toHaveLength(count);
      }).toPass();
      const message = (await messagesTo(world, address)).at(-1);
      await expect(async () => {
        await push(page, JSON.stringify(message)); // right after its start the browser can lose one
        await expect.poll(shown, { timeout: 2_000 }).toEqual([title]);
      }).toPass();
      return message;
    };
    const { id: offerId } = await offer(buyer, card.id);
    const first = await arrive(1, 'You have a new offer');
    // Anybody can read it on a locked phone: no amount, no card and no name.
    expect(first).toEqual({
      web_push: 8030,
      notification: {
        title: 'You have a new offer',
        navigate: expect.stringMatching(/^http:\/\/[\w.:]+\/news\?id=[\w-]{36}$/),
        tag: 'news',
      },
    });
    // The open app looks at once, and not after half a minute.
    await expect(bell(page)).toHaveAccessibleName('News, 1 new', { timeout: 10_000 });
    await write(buyer, card.id);
    await arrive(2, 'You have a new message');

    // As the service worker does it after a tap (start.spec.ts).
    const tap = (path: string) =>
      page.evaluate((open) => {
        const event = new MessageEvent('message', { data: { open } });
        navigator.serviceWorker.dispatchEvent(event);
      }, path);
    await tap(first?.notification.navigate.replace(world.appUrl, '') ?? '');
    await expect(page).toHaveURL(`${world.appUrl}/deals/offers/${offerId}`);
    await expect.poll(async () => (await unreadOf(seller)).length).toBe(1);
    await tap(`/news?id=${randomUUID()}`);
    await expect(page).toHaveURL(`${world.appUrl}/news`); // it has gone, so the list is the answer
    await tap('https://thief.example.com/');
    await expect(page).toHaveURL(`${world.appUrl}/cards`);

    await page.goto('/account');
    await expect(newsSwitch(page)).toBeChecked();
    await page.getByRole('button', { name: 'Sign out', exact: true }).click();
    await expect(page.getByRole('link', { name: 'Sign in, or your account' })).toBeVisible();
    expect(await devicesOf(world, seller)).toBe(0);
    expect(await hasAddress(page)).toBe(false);
    expect(await shown()).toEqual([]);
  });

  test('two people on one phone: the second gets no news of the first, whose sign-in ended elsewhere', async ({
    people,
    world,
  }) => {
    const [first, second] = [
      await people.addPerson({ displayName: 'Kim First' }),
      await people.addPerson({ displayName: 'Sam Second' }),
    ];
    const address = await askStandIn<FakePhone>(world, 'addPhone');
    const page = await first.open('/health');
    await page.context().addInitScript(pretendPush, { address, answer: 'granted' as const });
    const sent = await takeDevices(page, world, first);
    await page.goto('/account');
    await newsSwitch(page).click();
    await expect(newsSwitch(page)).toBeChecked();
    expect(await devicesOf(world, first)).toBe(1);
    await expect(page.getByText('Kim First')).toBeVisible();

    // Another tab, or the sign-in server, has ended it, and somebody else signs in while this page is closed.
    await page.goto('/health');
    const session = JSON.stringify(await second.signIn());
    await page.evaluate((text) => localStorage.setItem('session', text), session);
    const seen: string[] = [];
    await page.exposeFunction('note', (text: string) => seen.push(text));
    await page.addInitScript(() => {
      const { note } = globalThis as unknown as { note: (text: string) => void };
      addEventListener('DOMContentLoaded', () => {
        new MutationObserver(() => {
          const isThere = localStorage.getItem('phone:address') !== null;
          if (document.body.innerText.includes('Sam Second')) note(isThere ? 'too early' : 'fine');
        }).observe(document.body, { childList: true, subtree: true });
      });
    });
    await page.goto('/account');
    await expect(page.getByText('Sam Second')).toBeVisible();
    await expect.poll(() => [...new Set(seen)]).toEqual(['fine']);
    await expect(page.locator('body')).not.toContainText('Kim First');
    await expect(newsSwitch(page)).not.toBeChecked();
    expect(sent).toHaveLength(1);
    const kept = await page.evaluate(() => JSON.stringify(localStorage));
    expect(kept).not.toContain(first.id);
    expect(kept).not.toContain(address.endpoint);
  });

  test('says why the phone stays silent, and what somebody can do', async ({ people, world }) => {
    const person = await people.addPerson();
    const page = await person.open('/news'); // this browser refuses all of them
    await expect(
      page.getByText(
        'This phone does not tell you about news while the app is closed. Allow notifications for this page in the settings of your browser.',
      ),
    ).toBeVisible();
    await check(page);
    // On the home screen the app has a place of its own there.
    await page.addInitScript(() => Object.assign(navigator, { standalone: true }));
    await page.reload();
    await expect(
      page.getByText(
        'This phone does not tell you about news while the app is closed. Switch it on in the settings of the phone: Notifications, Dealt Cards.',
      ),
    ).toBeVisible();

    const address = await askStandIn<FakePhone>(world, 'addPhone');
    await page.addInitScript(pretendPush, { address, answer: 'granted' as const });
    await page.reload();
    await refuse(page, 'POST /v1/me/devices', {
      status: 429,
      code: 'too_many_requests',
      retryAfter: 1_200,
    });
    await newsSwitch(page).click();
    await expect(page.locator('.note.bad')).toContainText('You can go on at');
    await expect(newsSwitch(page)).not.toBeChecked();
    await takeDevices(page, world, person);
    await newsSwitch(page).click();
    await expect(page.getByText('This phone tells you now.')).toBeVisible();
    // From now on the page is about the news. The switch stays on the page of the account.
    await expect(newsSwitch(page)).toBeHidden();
    await page.goto('/account');
    await newsSwitch(page).click();
    await expect(newsSwitch(page)).not.toBeChecked();
    await expect.poll(() => devicesOf(world, person)).toBe(0);
    expect(await hasAddress(page)).toBe(false);
  });

  test('the switch only says "on" when it is, and "off" as soon as nothing can arrive', async ({
    people,
    world,
  }) => {
    const person = await people.addPerson();
    const address = await askStandIn<FakePhone>(world, 'addPhone');
    const page = await person.open('/health');
    await page.addInitScript(pretendPush, { address, answer: 'granted' as const });
    await takeDevices(page, world, person);
    // A file of the app does not arrive in the hall, so there is no service worker yet.
    await page.context().route('**/shell', (route) => route.abort());
    await page.clock.install();
    await page.goto('/account');
    await newsSwitch(page).click();
    const moment = page.getByText('One moment, please.');
    await expect(moment).toBeVisible();
    await expect(newsSwitch(page)).not.toBeChecked();
    await page.clock.fastForward(15_000);
    await expect(page.locator('.note.bad')).toHaveText('That did not work. Try again.');
    await expect(newsSwitch(page)).not.toBeChecked();
    expect(await hasAddress(page)).toBe(false);

    // The Wi-Fi is better, and the API takes its time.
    await page.context().unroute('**/shell');
    let letGo = () => {};
    await page.route('**/v1/me/devices**', async (route) => {
      await new Promise<void>((resolve) => (letGo = resolve));
      await route.fallback().catch(() => {}); // the page can be gone by then
    });
    const asked = page.waitForRequest('**/v1/me/devices');
    await newsSwitch(page).click();
    await asked;
    await expect(moment).toBeVisible();
    await expect(newsSwitch(page)).not.toBeChecked();
    letGo();
    await expect(newsSwitch(page)).toBeChecked();
    expect(await devicesOf(world, person)).toBe(1);

    // The API does not hear that it is over, and the app is closed.
    const told = page.waitForRequest('**/v1/me/devices/*');
    await newsSwitch(page).click();
    await told;
    await expect(newsSwitch(page)).not.toBeChecked();
    expect(await hasAddress(page)).toBe(false);
    await page.goto('/account');
    await expect(newsSwitch(page)).not.toBeChecked();
    expect(await hasAddress(page)).toBe(false);
    letGo();
  });

  test('without a key on the server nobody is asked about news', async ({ people }) => {
    const page = await (await people.addPerson()).open('/health');
    await page.route('**/v1/settings', async (route) => {
      const response = await route.fetch();
      const settings = (await response.json()) as object;
      await route.fulfill({ response, json: { ...settings, pushKey: null } });
    });
    await page.goto('/account');
    await expect(page.getByText('Put the app on your home screen')).toBeVisible();
    // Before the answer is here the app says nothing about news either.
    await page.waitForFunction(() => localStorage.getItem('settings')?.includes('"pushKey":null'));
    await expect(page.locator('main')).not.toContainText(/News on this phone|app is closed/);
  });
});

// ---- The question on the pages of others, with the real API behind it ----

const withPage = test.extend<{ openQuestion: (page: Page, person: Person) => Promise<void> }>({
  openQuestion: async ({ world }, use) => {
    const folder = await mkdtemp(join(tmpdir(), 'question-'));
    const settings: InlineConfig = {
      configFile: `${import.meta.dirname}/../../apps/web/test/parts/vite.config.ts`,
      logLevel: 'error',
      build: { outDir: folder, emptyOutDir: true },
      preview: { port: 0, proxy: { '/v1': world.apiUrl } },
    };
    await build(settings);
    const server = await preview(settings);
    await use(async (page, person) => {
      const { accessToken } = await person.signIn();
      await page.goto(`${server.resolvedUrls?.local[0]}?page=ask&token=${accessToken}`);
      await expect(heading(page)).toHaveText('Offer sent');
    });
    await server.close();
    await rm(folder, { recursive: true });
  },
});

test('asks about news below an offer that waits for its answer, and below a wish', async ({
  people,
  world,
}) => {
  const card = await people.addItem(await people.addSeller());
  const buyer = await people.addPerson();
  const page = await buyer.open('/cards');
  const address = await askStandIn<FakePhone>(world, 'addPhone');
  await page.context().addInitScript(pretendPush, { address, answer: 'granted' as const });
  const question = page.getByRole('region', { name: 'News on this phone' });

  await page.goto(`/items/${card.id}`);
  await expect(page.getByRole('button', { name: 'Make offer' })).toBeVisible();
  await expect(question).toBeHidden(); // nothing has been done yet
  await page.getByRole('button', { name: 'Make offer' }).click();
  await page.getByLabel('Your offer').fill('380');
  await page.getByRole('button', { name: 'Send offer' }).click();
  await expect(page).toHaveURL(/\/deals\/offers\//);
  await expect(question).toContainText('tell you when they answer');
  await check(page);

  // A card that nobody has.
  const word = randomUUID();
  await page.goto(`/cards?q=${word}`);
  await page.getByRole('button', { name: 'Tell me when one is for sale' }).click();
  await page.getByRole('button', { name: 'It is not in the list' }).click();
  await page.getByLabel('Sport').selectOption('Basketball');
  await page.getByLabel('Player').fill('Marcus Vale');
  await page.getByLabel('Year').fill('2024-25');
  await page.getByLabel('Brand').fill('Panini');
  await page.getByLabel('Set', { exact: true }).fill(word);
  await expect(question).toBeHidden();
  await page.getByRole('button', { name: 'Tell me', exact: true }).click();
  await expect(question).toContainText('tell you when one is for sale');
  await page.goto('/watching?tab=wants');
  await expect(question).toContainText('tell you when one is for sale');
  await question.getByRole('button', { name: 'Not now' }).click();
  await expect(question).toBeHidden();
});

test('asks the owner of a collection that takes offers, who has only two days to answer', async ({
  people,
  world,
}) => {
  const casey = await people.addPerson({ displayName: 'Casey Fox' });
  await casey.ask('POST /v1/me/collection', {
    body: {
      card: { sport: 'golf', brand: 'Topps', year: '2020', setName: 'Golf', player: 'Theo Marsh' },
    },
  });
  const page = await casey.open('/cards');
  const address = await askStandIn<FakePhone>(world, 'addPhone');
  await page.context().addInitScript(pretendPush, { address, answer: 'granted' as const });
  const question = page.getByRole('region', { name: 'News on this phone' });
  await page.goto('/collection');
  const show = page.getByRole('button', { name: 'Show it to everyone' });
  await expect(show).toBeVisible();
  await expect(question).toBeHidden(); // nobody can make one yet
  await show.click();
  await page.getByRole('dialog').getByRole('button', { name: 'Show it to everyone' }).click();
  await expect(question).toContainText(
    'Shall this phone tell you when somebody makes you an offer, also while the app is closed?',
  );
  await check(page);
  await takePicture(page, 'ask-for-news-collection');
  const offers = page.getByRole('switch', { name: /^Take offers/ });
  await offers.uncheck();
  await expect(question).toBeHidden();
  await offers.check();
  await expect(question).toBeVisible();
});

withPage(
  'asks about news only where somebody has done something, and "Not now" is quiet for a month',
  async ({ openQuestion, people, page, errors, world }) => {
    const person = await people.addPerson();
    const address = await askStandIn<FakePhone>(world, 'addPhone');
    await page.addInitScript(pretendPush, { address, answer: 'granted' as const });
    await page.addInitScript(() => {
      // This page is without a service worker.
      const registration = { pushManager: PushManager.prototype, getNotifications: async () => [] };
      Object.defineProperties(navigator.serviceWorker, {
        register: { value: async () => registration },
        ready: { value: Promise.resolve(registration) },
        getRegistration: { value: async () => registration },
      });
    });
    await openQuestion(page, person);
    const question = page.getByText(
      'Shall this phone tell you when they answer, also while the app is closed?',
    );
    await expect(question).toBeVisible();
    await expect(
      page.getByText(
        'Shall this phone tell you when one is for sale, also while the app is closed?',
      ),
    ).toBeVisible();
    await check(page);
    await takePicture(page, 'ask-for-news');
    await page.getByRole('button', { name: 'Not now' }).first().click();
    await expect(page.locator('section')).toHaveCount(0);
    const month = 30 * 24 * 60 * 60_000;
    await page.clock.setSystemTime(Date.now() + month - 60_000);
    await openQuestion(page, person);
    await expect(page.locator('section')).toHaveCount(0);
    await page.clock.setSystemTime(Date.now() + month + 60_000);
    await openQuestion(page, person);
    await expect(question).toBeVisible();

    await page.route('**/v1/me/devices', (route) =>
      route.fulfill({ status: 201, json: { id: randomUUID() } }),
    );
    await page.getByRole('button', { name: 'Turn on' }).first().click();
    await expect(page.locator('section')).toHaveCount(0);
    expect(await hasAddress(page)).toBe(true);

    // The browser can install the app, and is asked by us and not by itself.
    await offerInstall(page);
    await page.getByRole('button', { name: 'Install' }).first().click();
    expect(await page.evaluate(() => 'hasAsked' in globalThis)).toBe(true);
    errors.length = 0; // the address of this page is none of the app
  },
);

withPage.describe('on an iPhone, in Safari', () => {
  withPage.use({
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1',
  });
  withPage(
    'reads how the app gets on the home screen, before the sign-in and in place of a question that cannot work',
    async ({ openQuestion, people, page, errors }) => {
      await page.addInitScript(() => {
        Reflect.deleteProperty(globalThis, 'PushManager');
        Reflect.deleteProperty(globalThis, 'Notification');
      });
      await page.goto('/sign-in');
      await expect(page.getByText('Put the app on your home screen first.')).toBeVisible();
      await page.getByRole('button', { name: 'Show me how' }).click();
      const sheet = page.getByRole('dialog', { name: 'Put the app on your home screen' });
      await expect(sheet.getByRole('listitem')).toHaveText([
        '1. Tap Share. In Safari it can be behind the three dots.',
        '2. Tap Add to Home Screen.',
        '3. Leave Open as Web App on, and tap Add.',
        '4. Open the app from there and sign in with a code.',
      ]);
      await check(page);
      await takePicture(page, 'install');
      await sheet.getByRole('button', { name: 'All right' }).click();
      await expect(sheet).toBeHidden();
      expect(errors).toEqual([]);

      await openQuestion(page, await people.addPerson());
      await expect(
        page
          .getByText(
            'To hear of offers with the phone in your pocket, put the app on your home screen.',
          )
          .first(),
      ).toBeVisible();
      await expect(page.getByRole('button', { name: 'Turn on' })).toHaveCount(0);
      errors.length = 0; // the address of this page is none of the app
    },
  );
});
