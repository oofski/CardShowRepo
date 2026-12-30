import type { Page } from '@playwright/test';

import {
  check,
  expect as quickExpect,
  loseAnswer,
  type People,
  type Person,
  readCode,
  refuse,
  reopen,
  takePicture,
  test,
  type World,
} from './person.ts';

// The pages for admins, and the one for whoever runs a show.

// Nothing on these pages loads again by itself. So a longer wait hides nothing, and a slow machine can need one to open a
// page: the app starts, and then asks who somebody is, and then for the page.
const expect = quickExpect.configure({ timeout: 20_000 });
// Several people open pages here one after the other, which takes as many times as long there.
test.describe.configure({ timeout: 120_000 });

const HOUR = 60 * 60_000;
const letters = () => crypto.randomUUID().replaceAll(/[\d-]/g, '');
const at = (hours: number) => new Date(Date.now() + hours * HOUR);

const heading = (page: Page) => page.getByRole('heading', { level: 1 });
const dialog = (page: Page, name: string | RegExp) => page.getByRole('dialog', { name });
/** What the person reads, before it is sent. */
const preview = (page: Page) => page.getByRole('dialog').locator('.admin-preview');
const YOURS = 'You are part of this case. Another admin has to look at it.';

/** How often somebody did this, by the list that nobody can change. */
async function countDone(world: World, actor: Person, action: string): Promise<number> {
  const rows = await world.query(
    'select 1 from app.audit_log where actor_id = $1 and action = $2',
    [actor.id, action],
  );
  return rows.length;
}

/** Fills in why, and what the person reads about it. */
async function tell(page: Page, reason: string, note: string): Promise<void> {
  await page.getByLabel('Why?').selectOption(reason);
  await page.getByLabel(/^What do you tell @/).fill(note);
}

test('an admin is asked for the code, takes a card down, the seller reads the reason and answers', async ({
  people,
  page,
}) => {
  const admin = await people.addAdmin();
  const seller = await people.addSeller({ displayName: 'Northside Cards' });
  const { id, player } = await people.addItem(seller, { hasPhoto: true });
  const buyer = await people.addPerson();

  // Somebody reports the card from its page.
  const reporter = await buyer.open(`/items/${id}`);
  await reporter.getByRole('button', { name: 'More' }).click();
  await reporter.getByRole('button', { name: 'Report' }).click();
  await reporter.getByLabel('The card is fake').check();
  await reporter.getByLabel('What should we know?').fill('The font on the label is wrong.');
  await reporter.getByRole('button', { name: 'Send the report' }).click();
  await expect(reporter.getByText('Thank you. We look at it.')).toBeVisible();

  // The admin signs in like everybody else, and the first page for admins asks for the second step.
  await page.goto('/sign-in?next=/admin');
  await page.getByLabel('Email').fill(admin.email);
  await page.getByRole('button', { name: 'Send the code' }).click();
  await page.getByLabel('Code', { exact: true }).fill(await readCode(admin.email));
  await page.getByRole('button', { name: 'Go on' }).click();
  const code = dialog(page, 'Type the code from your authenticator app');
  await expect(code).toBeVisible();
  await expect(page.getByText('Your network')).toHaveCount(0);
  await code.getByLabel('Code', { exact: true }).fill(admin.secondCode());
  await code.getByRole('button', { name: 'Go on' }).click();
  await expect(code).toBeHidden();
  await expect(page.getByText('Your network')).toBeVisible();
  await check(page);

  await page.getByRole('link', { name: /^Reports/ }).click();
  await page.getByRole('link', { name: new RegExp(player) }).click();
  await expect(page.getByText('The font on the label is wrong.')).toBeVisible();
  await expect(page.getByText(`They saw: ${player}`)).toBeVisible();
  await check(page);
  await takePicture(page, 'report');
  await page.getByRole('button', { name: 'Take it down' }).click();
  // Nothing has happened after one tap, and the button waits for a reason and a sentence.
  const sheet = dialog(page, 'Take it down');
  const act = sheet.getByRole('button', { name: 'Take it down' });
  await expect(act).toBeDisabled();
  await expect(sheet.getByText('Nobody finds the card any more')).toBeVisible();
  await expect(sheet.getByText('Never write that somebody has reported them')).toBeVisible();
  await tell(page, 'Fake card', 'The label is not one of PSA.');
  await expect(preview(page)).toContainText(`@${seller.handle} reads`);
  await expect(preview(page)).toContainText('We have taken this card down.');
  await expect(preview(page)).toContainText('The card is not real.');
  await expect(preview(page)).toContainText('The label is not one of PSA.');
  await check(page);
  expect((await buyer.ask('GET /v1/listings/{itemId}', { path: { itemId: id } })).id).toBe(id);
  await act.click();
  await expect(page.getByText('Done. The report is closed.')).toBeVisible();
  await expect(page.getByText(/^Taken down on /)).toBeVisible();
  await expect(buyer.ask('GET /v1/listings/{itemId}', { path: { itemId: id } })).rejects.toThrow(
    '404',
  );

  // The seller reads exactly that, and nothing about a report. They can answer once.
  const phone = await seller.open('/account/notices');
  const notice = phone.getByRole('article');
  for (const text of ['We have taken this card down.', 'The card is not real.', player]) {
    await expect(notice).toContainText(text);
  }
  await expect(notice).toContainText('The label is not one of PSA.');
  expect(await phone.getByRole('main').innerText()).not.toMatch(
    new RegExp(`\\breport|${buyer.handle}|\\bfont\\b`, 'i'), // whole words, because names here are random letters
  );
  await notice.getByRole('button', { name: 'Answer' }).click();
  await phone.getByLabel('What do you want to tell us?').fill('Here is the mail from PSA.');
  await phone.getByRole('button', { name: 'Send', exact: true }).click();
  await phone.getByRole('button', { name: 'Send it' }).click();
  await expect(notice).toContainText('Here is the mail from PSA.');
  await expect(notice.getByRole('button', { name: 'Answer' })).toHaveCount(0);

  // The admin takes it back, and says why.
  await page.goto('/admin/answers');
  const answer = page.getByRole('article').filter({ hasText: player });
  await expect(answer).toContainText('Here is the mail from PSA.');
  await expect(answer.getByRole('link', { name: 'Open the card' })).toHaveAttribute(
    'href',
    `/admin/items/${id}`,
  );
  await check(page);
  await answer.getByRole('button', { name: 'Take it back' }).click();
  await page.getByLabel(/^What do you tell @/).fill('You were right. We are sorry.');
  await expect(preview(page)).toContainText(
    'We have taken this back. The card is for sale again only when you say so.',
  );
  await check(page);
  await dialog(page, 'Take it back').getByRole('button', { name: 'Take it back' }).click();
  await expect(answer).toBeHidden();

  const later = await reopen(phone);
  await expect(later.getByText('You were right. We are sorry.')).toBeVisible();
  await seller.ask('POST /v1/items/bulk', {
    body: { sellerId: seller.sellerId, itemIds: [id], visibility: 'live' },
  });
  expect((await buyer.ask('GET /v1/listings/{itemId}', { path: { itemId: id } })).id).toBe(id);
});

test('a card is taken down and put back from its own page, also when an answer gets lost', async ({
  people,
}) => {
  const admin = await people.addAdmin();
  const seller = await people.addSeller();
  const { id } = await people.addItem(seller);
  const page = await admin.open(`/items/${id}`);
  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('link', { name: 'Look at it as an admin' }).click();
  await page.getByRole('button', { name: 'Take it down' }).click();
  await tell(page, 'Stolen', 'The owner of this slab has written to us.');
  const removed = await loseAnswer(page, 'POST /v1/admin/items/{itemId}/removal');
  await dialog(page, 'Take it down').getByRole('button', { name: 'Take it down' }).click();
  await removed.done;
  await expect(page.getByText('It is down.')).toBeVisible();
  await expect(page.getByText('The owner of this slab has written to us.')).toBeVisible();
  await check(page);
  const { notices } = await seller.ask('GET /v1/me/notices');
  expect(notices).toHaveLength(1);

  await page.getByRole('button', { name: 'Put it back' }).click();
  await page.getByLabel(/^What do you tell @/).fill('It was another slab.');
  const back = await loseAnswer(page, 'DELETE /v1/admin/items/{itemId}/removal');
  await dialog(page, 'Put it back').getByRole('button', { name: 'Put it back' }).click();
  await back.done;
  await expect(page.getByText('It is back. Nobody can buy it')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Take it down' })).toBeVisible();
});

/** A buyer reports what the seller has written to them. Gives the case. */
async function reportMessage(people: People, seller: Person, buyer: Person, admin: Person) {
  const { id: itemId } = await people.addItem(seller);
  const { thread } = await buyer.ask('POST /v1/threads', {
    body: { itemId, body: 'Is it <b>real</b>?', clientId: crypto.randomUUID() },
  });
  const message = await seller.ask('POST /v1/threads/{threadId}/messages', {
    path: { threadId: thread.id },
    body: { body: 'Go away,\nyou fool', clientId: crypto.randomUUID() },
  });
  await buyer.ask('POST /v1/reports', { body: { messageId: message.id, reason: 'abuse' } });
  const { cases } = await admin.ask('GET /v1/admin/reports', { query: { limit: 100 } });
  const found = cases.find(
    ({ about, subject }) => about.handle === seller.handle && subject === 'message',
  );
  if (found === undefined) throw new Error('The report is not in the list');
  return found.reportId;
}

test('a private conversation takes a second tap, and that is written down', async ({
  people,
  world,
}) => {
  const [admin, seller, buyer] = [
    await people.addAdmin(),
    await people.addSeller(),
    await people.addPerson(),
  ];
  const reportId = await reportMessage(people, seller, buyer, admin);
  const page = await admin.open(`/admin/reports/${reportId}`);
  const asked: string[] = [];
  page.on('request', (request) => asked.push(new URL(request.url()).pathname));
  const looks = () => asked.filter((path) => path.endsWith('/conversation')).length;
  await expect(page.getByText('Go away,')).toBeVisible();
  await expect(page.getByText('Is it <b>real</b>?')).toHaveCount(0);
  await page.getByRole('button', { name: 'Read the conversation' }).click();
  const question = dialog(page, 'Read the conversation?');
  await expect(
    question.getByText('It is private. We write down that you have read it.'),
  ).toBeVisible();
  await question.getByRole('button', { name: 'Go back' }).click();
  await expect(question).toBeHidden();
  expect(looks()).toBe(0);
  expect(await countDone(world, admin, 'thread.read')).toBe(0);

  await page.getByRole('button', { name: 'Read the conversation' }).click();
  await question.getByRole('button', { name: 'Read it' }).click();
  await expect(page.getByText('Is it <b>real</b>?')).toBeVisible(); // as text and nothing else
  await expect(page.getByRole('heading', { name: 'The conversation' })).toBeFocused();
  await check(page);
  // Coming back to the page a while later loads the report again, and is no new look at what they wrote.
  const again = page.waitForResponse(`**/v1/admin/reports/${reportId}`);
  await page.clock.setSystemTime(Date.now() + 60_000);
  await page.evaluate(() => dispatchEvent(new Event('visibilitychange')));
  await again;
  expect(looks()).toBe(1);
  expect(await countDone(world, admin, 'thread.read')).toBe(1);

  // Nothing can be taken down here. A warning reaches the seller, and names no conversation.
  await expect(page.getByRole('button', { name: 'Take it down' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Warn them' }).click();
  await expect(page.getByText('Do not say which conversation it is about.')).toBeVisible();
  await tell(page, 'Insult or threat', 'Please stay friendly.');
  await dialog(page, 'Warn them').getByRole('button', { name: 'Warn them' }).click();
  await expect(page.getByText('Done. The report is closed.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'What do we do?' })).toHaveCount(0);
  const { notices } = await seller.ask('GET /v1/me/notices');
  expect(notices).toMatchObject([{ kind: 'warning', note: 'Please stay friendly.' }]);
});

test('a report without a reason is closed after a question, and somebody else was not faster', async ({
  people,
}) => {
  const [admin, second] = [await people.addAdmin(), await people.addAdmin()];
  const seller = await people.addSeller();
  const buyer = await people.addPerson();
  const reportId = await reportMessage(people, seller, buyer, admin);
  const page = await admin.open(`/admin/reports/${reportId}`);
  const other = await second.open(`/admin/reports/${reportId}`);
  for (const one of [page, other]) {
    await one.getByRole('button', { name: 'Nothing to do' }).click();
    await expect(one.getByText('Nobody hears of it.')).toBeVisible();
  }
  await page.getByRole('button', { name: 'Close it' }).click();
  await expect(page.getByText('The report is closed.')).toBeVisible();
  await other.getByRole('button', { name: 'Close it' }).click();
  await expect(other.getByText('Nothing was done')).toBeVisible(); // the case as it is by now
  expect((await seller.ask('GET /v1/me/notices')).notices).toEqual([]);
});

test('nobody decides about their own case, and the page says why', async ({ people, world }) => {
  const admin = await people.addAdmin();
  const other = await people.addAdmin();
  const seller = await people.addSeller();
  const { id, player } = await people.addItem(seller);
  // The admin has reported it, and works for the seller.
  await admin.ask('POST /v1/reports', { body: { itemId: id, reason: 'fake', note: 'Mine' } });
  await world.query(
    `insert into app.seller_members (id, seller_id, user_id, role)
       values (gen_random_uuid(), $1, $2, 'staff')`,
    [seller.sellerId, admin.id],
  );
  const { cases } = await other.ask('GET /v1/admin/reports', { query: { limit: 100 } });
  const reportId = cases.find(({ title }) => title?.includes(player))?.reportId ?? '';

  const page = await admin.open('/admin/reports');
  const row = page.getByRole('listitem').filter({ hasText: player });
  await expect(row).toContainText(YOURS);
  await expect(row).not.toContainText('Fake card');
  await expect(row.getByRole('link')).toHaveCount(0);
  for (const path of [`/admin/reports/${reportId}`, `/admin/items/${id}`]) {
    await page.goto(path);
    await expect(page.getByText(YOURS)).toBeVisible();
    await expect(page.getByText(player)).toHaveCount(0);
    await expect(page.getByRole('main').getByRole('button')).toHaveCount(0);
  }
  for (const handle of [seller.handle, admin.handle]) {
    await page.goto(`/admin/people/${handle}`);
    await expect(page.getByText('This is you, somebody you work with, or somebody')).toBeVisible();
    await expect(page.getByRole('button', { name: /Lock|plan|Trust/ })).toHaveCount(0);
  }

  // What the other admin has told their boss: that there is something, and no more.
  await other.ask('POST /v1/admin/items/{itemId}/removal', {
    path: { itemId: id },
    body: { reason: 'fake', note: 'A secret between us' },
  });
  const { notices } = await seller.ask('GET /v1/me/notices');
  await seller.ask('POST /v1/me/notices/{noticeId}/answer', {
    path: { noticeId: notices[0]?.id ?? '' },
    body: { text: 'My colleague is one of you' },
  });
  await page.goto('/admin/answers');
  const answer = page.getByRole('article').filter({ hasText: `@${seller.handle}` });
  await expect(answer).toContainText(YOURS);
  await expect(answer).not.toContainText(/secret|colleague/);
  await expect(answer.getByRole('button')).toHaveCount(0);
});

test('an admin reads why they cannot decide about somebody whom they have reported', async ({
  people,
}) => {
  const [admin, seller] = [await people.addAdmin(), await people.addSeller()];
  await admin.ask('POST /v1/reports', { body: { handle: seller.handle, reason: 'spam' } });
  const page = await admin.open(`/admin/people/${seller.handle}`);
  await expect(
    page.getByText(
      'This is you, somebody you work with, or somebody whom you have reported. Another admin has to decide about them.',
    ),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: /Lock|plan|Trust/ })).toHaveCount(0);
});

test('a card that is down already has nobody who reads why, and a new form begins without the old refusal', async ({
  people,
}) => {
  const [admin, seller] = [await people.addAdmin(), await people.addSeller()];
  const { id, player } = await people.addItem(seller);
  const report = async () => {
    const buyer = await people.addPerson();
    await buyer.ask('POST /v1/reports', { body: { itemId: id, reason: 'fake' } });
  };
  await report();
  const { cases } = await admin.ask('GET /v1/admin/reports', { query: { limit: 100 } });
  const reportId = cases.find(({ title }) => title?.includes(player))?.reportId ?? '';
  const page = await admin.open(`/admin/reports/${reportId}`);
  await expect(page.getByRole('heading', { name: 'One report' })).toBeVisible();

  // What went wrong with one decision says nothing about another one.
  await refuse(page, 'POST /v1/admin/reports/{reportId}/decision', {
    status: 409,
    code: 'busy',
  });
  await page.getByRole('button', { name: 'Nothing to do' }).click();
  await page.getByRole('button', { name: 'Close it' }).click();
  await expect(page.getByRole('main').getByRole('alert')).toBeVisible();
  const sheet = dialog(page, 'Take it down');
  await page.getByRole('button', { name: 'Take it down' }).click();
  await expect(sheet.getByLabel('Why?')).toBeVisible();
  await expect(sheet.getByRole('alert')).toHaveCount(0);

  await report(); // meanwhile, so the admin has not read it
  await tell(page, 'Fake card', 'The label is not one of PSA.');
  await expect(preview(page)).toBeVisible();
  await sheet.getByRole('button', { name: 'Take it down' }).click();
  await expect(page.getByText('Done. The report is closed.')).toBeVisible();
  await expect(page.getByRole('heading', { name: '2 reports' })).toBeVisible();
  await page.getByRole('button', { name: 'Take it down' }).click();
  await tell(page, 'Fake card', 'Nobody reads this one.');
  await expect(sheet.getByText('It is done already, so nobody reads this.')).toBeVisible();
  await expect(preview(page)).toHaveCount(0);
  await sheet.getByRole('button', { name: 'Take it down' }).click();
  await expect(page.getByRole('heading', { name: 'What do we do?' })).toHaveCount(0);
  const { notices } = await seller.ask('GET /v1/me/notices');
  expect(notices.map(({ note }) => note)).toEqual(['The label is not one of PSA.']);
});

test('somebody is locked out with a reason, and let in again', async ({ people }) => {
  const admin = await people.addAdmin();
  const seller = await people.addSeller({ displayName: 'Sam Field' });
  const page = await admin.open('/admin');
  await page.getByRole('link', { name: 'See all with an account' }).click();
  await page.getByLabel('Search people').fill(`@${seller.handle.toUpperCase()}`);
  await page.getByLabel('Search people').press('Enter');
  await page.getByRole('link', { name: 'Sam Field' }).click();
  await expect(heading(page)).toHaveText('Person');
  await expect(page.getByText('Email and phone are confirmed')).toBeVisible();
  await check(page);
  await page.getByRole('button', { name: 'Lock the account' }).click();
  const sheet = dialog(page, 'Lock the account');
  await expect(sheet.getByText('They and their team are locked out at once')).toBeVisible();
  await tell(page, 'Scam', 'Three buyers never got their cards.');
  await expect(preview(page)).toContainText('We have locked your account.');
  await sheet.getByRole('button', { name: 'Lock the account' }).click();
  await expect(page.getByText('The account is locked.')).toBeVisible();
  await expect(page.getByText('Locked', { exact: true })).toBeVisible();

  const phone = await seller.open('/inventory');
  await expect(phone.getByText('Your account is locked. Here is why')).toBeVisible();
  await expect(phone.getByText('Three buyers never got their cards.')).toBeVisible();

  await page.getByRole('button', { name: 'Open the account again' }).click();
  await page.getByLabel(/^What do you tell @/).fill('They have written to us.');
  await dialog(page, 'Open the account again')
    .getByRole('button', { name: 'Open the account again' })
    .click();
  await expect(page.getByText('The account is open again.')).toBeVisible();
  await expect(page.getByText('We have taken it back.')).toBeVisible();
  const free = await reopen(phone);
  await expect(free.getByText('They have written to us.')).toBeVisible();

  // A plan, as long as nobody can buy one.
  await page.getByRole('button', { name: 'Give them a plan' }).click();
  await dialog(page, 'Which plan do we give Sam Field?')
    .getByRole('button', { name: 'Team plan' })
    .click();
  await expect(page.getByText('Team plan')).toBeVisible();
  expect((await seller.ask('GET /v1/subscriptions')).plan).toBe('team');
});

test('a new show says what is wrong with its days, and is not sent twice', async ({ people }) => {
  const admin = await people.addAdmin();
  const organizer = await people.addPerson();
  const page = await admin.open('/admin');
  await page.getByRole('link', { name: 'Add a show' }).click();
  const name = `Plano Card Show ${letters()}`;
  await page.getByLabel('Name of the show').fill(name);
  await page.getByLabel('Hall').fill('Plano Event Center');
  await page.getByLabel('City').fill('Plano');
  await page.getByLabel('State').fill('TX');
  await page.getByLabel('Time zone').selectOption('Central, such as Dallas');
  await page.getByLabel('Day 1', { exact: true }).fill('2031-03-07');
  await page.getByLabel('Opens').fill('17:00');
  await page.getByLabel('Closes').fill('09:00');
  await page.getByLabel('Who runs it?').fill('@nobody_has_this');
  const send = page.getByRole('button', { name: 'Add the show' });
  await send.click();
  await expect(page.getByLabel('Closes')).toHaveAccessibleDescription(
    'The show closes before it opens.',
  );
  await expect(page.getByLabel('Closes')).toBeFocused();
  await page.getByLabel('Opens').fill('09:00');
  await page.getByLabel('Closes').fill('17:00');
  await page.getByRole('button', { name: 'One more day' }).click();
  await page.getByLabel('Day 2', { exact: true }).fill('2031-03-07');
  await send.click();
  await expect(page.getByLabel('Opens').nth(1)).toHaveAccessibleDescription(
    'Two of these days overlap.',
  );
  await page.getByLabel('Day 2', { exact: true }).fill('2031-03-08');
  await send.click();
  await expect(page.getByLabel('Who runs it?')).toHaveAccessibleDescription(
    /We do not find anybody with this name./,
  );
  await check(page);
  await page.getByLabel('Who runs it?').fill('Jordan Lee');
  await send.click();
  await expect(page.getByLabel('Who runs it?')).toHaveAccessibleDescription(
    /Please check how this is written./,
  );
  await page.getByLabel('Who runs it?').fill(`@${organizer.handle}`);
  const lost = await loseAnswer(page, 'POST /v1/shows');
  await send.click();
  await lost.done;
  await expect(page.getByText('We do not know whether that arrived.')).toBeVisible();
  await page.getByRole('link', { name: 'Look at the shows' }).click();
  await expect(page.getByRole('link', { name })).toHaveCount(1);
  await page.getByRole('link', { name }).click();
  await expect(page.getByText(`Run by Jordan Lee @${organizer.handle}`)).toBeVisible();
});

test('whoever has gone to another page while a show is saved stays there', async ({ people }) => {
  const admin = await people.addAdmin();
  const page = await admin.open('/admin/shows/new');
  const name = `Plano Card Show ${letters()}`;
  for (const [label, text] of [
    ['Name of the show', name],
    ['Hall', 'Plano Event Center'],
    ['City', 'Plano'],
    ['State', 'TX'],
    ['Day 1', '2031-03-07'],
  ] as const) {
    await page.getByLabel(label, { exact: true }).fill(text);
  }
  const { promise: hasArrived, resolve: arrive } = Promise.withResolvers<void>();
  await page.route('**/v1/shows', async (route) => {
    if (route.request().method() === 'POST') await hasArrived;
    await route.fallback();
  });
  await page.getByRole('button', { name: 'Add the show' }).click();
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Cards' }).click();
  await expect(page.getByRole('searchbox')).toBeVisible();
  arrive();
  await expect(page.getByText('Everyone sees the show now.')).toBeVisible();
  await expect(page).toHaveURL('/cards');
});

test('an organizer runs one show, and sees nothing else that is for admins', async ({ people }) => {
  const organizer = await people.addPerson();
  const showId = await people.addShow({
    name: `Plano Card Show ${letters()}`,
    startsAt: at(48),
    endsAt: at(56),
    organizerUserId: organizer.id,
  });
  const otherShow = await people.addShow({ startsAt: at(48), endsAt: at(56) });
  const path = { showId };
  const join = async (seller: Person, tableNumber: string) => {
    const { days } = await seller.ask('GET /v1/shows/{showId}', { path });
    await seller.ask('POST /v1/shows/{showId}/booths', {
      path,
      body: { sellerId: seller.sellerId, dates: days.map(({ date }) => date), tableNumber },
    });
  };
  const [first, second, third] = [
    await people.addSeller({ table: null, displayName: 'Northside Cards' }),
    await people.addSeller({ table: null, displayName: 'Lone Star Slabs' }),
    await people.addSeller({ table: null, displayName: 'Plano Wax' }),
  ];
  await join(first, '214');
  await join(second, '214');

  const page = await organizer.open(`/shows/${showId}/manage`);
  const row = (seller: Person) =>
    page.getByRole('listitem').filter({ hasText: `@${seller.handle}` });
  await expect(row(first)).toContainText('Another seller has this booth too');
  await expect(row(first)).toContainText('You have not confirmed it.');
  await check(page);
  await takePicture(page, 'manage-show');

  // They confirm the table that they see. The seller has changed it meanwhile.
  const { booths } = await first.ask('GET /v1/seller/booths');
  await first.ask('PATCH /v1/booths/{boothId}', {
    path: { boothId: booths[0]?.id ?? '' },
    body: { tableNumber: '999' },
  });
  await row(first).getByRole('button', { name: 'Confirm' }).click();
  await expect(row(first)).toContainText('Confirmed.');
  await expect(row(first)).toContainText('Booth 214');

  await row(second).getByRole('button', { name: 'Do not accept' }).click();
  await expect(page.getByText('they cannot add themselves again')).toBeVisible();
  await page.getByRole('button', { name: 'Go back' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const { booths: still } = await second.ask('GET /v1/seller/booths');
  expect(still).toMatchObject([{ status: 'claimed' }]);
  await row(second).getByRole('button', { name: 'Do not accept' }).click();
  await page.getByRole('button', { name: 'Do not accept them' }).click();
  await expect(row(second)).toContainText('You have not accepted them.');
  await row(second).getByRole('button', { name: 'Invite them again' }).click();
  await expect(row(second)).toContainText('They have not said yes, so nobody else sees it.');

  await page.getByRole('button', { name: 'Invite a seller' }).click();
  const sheet = dialog(page, 'Invite a seller');
  await sheet.getByLabel('Which seller?').fill('@nobody_has_this');
  await sheet.getByRole('button', { name: 'Invite them' }).click();
  await expect(sheet.getByLabel('Which seller?')).toHaveAccessibleDescription(
    /We do not find a shop with this name./,
  );
  await sheet.getByLabel('Which seller?').fill(`@${third.handle}`);
  await sheet.getByLabel('Booth number').fill('A12');
  await sheet.getByRole('button', { name: 'Invite them' }).click();
  await expect(row(third)).toContainText('Booth A12');
  await row(third).getByRole('button', { name: 'Change booth' }).click();
  await dialog(page, 'Change booth').getByLabel('Booth number').fill('A13');
  await dialog(page, 'Change booth').getByRole('button', { name: 'Save' }).click();
  await expect(row(third)).toContainText('Booth A13');
  // Everyone sees only who has said yes and was not refused.
  const seen = await organizer.ask('GET /v1/shows/{showId}/booths', { path });
  expect(seen.booths.map(({ seller }) => seller.handle)).toEqual([first.handle]);

  // Only we say who runs a show, and only this one is theirs.
  await page.getByRole('button', { name: 'Change it' }).click();
  await expect(dialog(page, 'Change the show').getByLabel('Hall')).toBeVisible();
  await expect(page.getByLabel('Who runs it?')).toHaveCount(0);
  for (const elsewhere of [`/shows/${otherShow}/manage`, '/admin', '/admin/shows/new']) {
    await page.goto(elsewhere);
    await expect(heading(page)).toHaveText('This is not here.');
  }
  const stranger = await third.open(`/shows/${showId}/manage`);
  await expect(heading(stranger)).toHaveText('This is not here.');
  expect(await stranger.locator('body').innerText()).not.toContain('Northside');
});

test('an invitation whose answer gets lost was sent, and is no mistake', async ({ people }) => {
  const organizer = await people.addPerson();
  const seller = await people.addSeller({ table: null });
  const showId = await people.addShow({
    startsAt: at(48),
    endsAt: at(56),
    organizerUserId: organizer.id,
  });
  const page = await organizer.open(`/shows/${showId}/manage`);
  const row = page.getByRole('listitem').filter({ hasText: `@${seller.handle}` });
  const sheet = dialog(page, 'Invite a seller');
  const invite = async (table: string) => {
    await page.getByRole('button', { name: 'Invite a seller' }).click();
    await sheet.getByLabel('Which seller?').fill(seller.handle);
    await sheet.getByLabel('Booth number').fill(table);
    await sheet.getByRole('button', { name: 'Invite them' }).click();
  };
  const first = await loseAnswer(page, 'POST /v1/shows/{showId}/invitations');
  await invite('table a12');
  await first.done;
  await expect(sheet).toBeHidden();
  await expect(page.getByText('They see it in the app, under My booths.')).toBeVisible();
  await expect(row).toContainText('Booth A12');

  // With another table it is another invitation, and that one did not go out.
  await invite('99');
  await expect(sheet.getByText('This seller is invited already.')).toBeVisible();
  await sheet.getByRole('button', { name: 'Close' }).click();

  await row.getByRole('button', { name: 'Do not accept' }).click();
  await page.getByRole('button', { name: 'Do not accept them' }).click();
  await expect(row).toContainText('You have not accepted them.');
  const again = await loseAnswer(page, 'POST /v1/shows/{showId}/invitations');
  await row.getByRole('button', { name: 'Invite them again' }).click();
  await again.done;
  await expect(row).toContainText('Invited. They have not said yes');
  await expect(page.getByRole('main').getByRole('alert')).toHaveCount(0);
});

test('a show that a colleague has moved goes back to its old days only after the question', async ({
  people,
}) => {
  const admin = await people.addAdmin();
  const organizer = await people.addPerson();
  const seller = await people.addSeller({ table: null });
  const showId = await people.addShow({
    startsAt: at(48),
    endsAt: at(56),
    organizerUserId: organizer.id,
  });
  const path = { showId };
  const read = async () => (await organizer.ask('GET /v1/shows/{showId}/roster', { path })).show;
  const [day] = (await read()).days;
  if (day === undefined) throw new Error('The show has a day');
  const page = await admin.open(`/shows/${showId}/manage`);
  await page.getByRole('button', { name: 'Change it' }).click();
  const sheet = dialog(page, 'Change the show');
  const save = sheet.getByRole('button', { name: 'Save' });
  await sheet.getByLabel('Opens').fill('00:05'); // and nothing else
  await sheet.getByLabel('Closes').fill('23:55');

  await organizer.ask('PATCH /v1/shows/{showId}', {
    path,
    body: {
      version: (await read()).version,
      days: [{ date: '2031-03-07', opens: '09:00', closes: '17:00' }],
    },
  });
  await seller.ask('POST /v1/shows/{showId}/booths', {
    path,
    body: { sellerId: seller.sellerId, dates: ['2031-03-07'], tableNumber: '214' },
  });
  await save.click();
  await expect(sheet.getByText('Now: Fri, Mar 7, 9:00 AM to 5:00 PM')).toBeVisible();
  await save.click();
  const move = dialog(page, 'Move the show to other days?');
  await expect(move.getByText('All sellers are asked again')).toBeVisible();
  await move.getByRole('button', { name: 'Go back' }).click();
  await expect(move).toBeHidden();
  expect((await read()).days).toMatchObject([{ date: '2031-03-07' }]);
  const seen = await seller.ask('GET /v1/shows/{showId}/booths', { path });
  expect(seen.booths).toHaveLength(1);
  // The new day with the other hours is no move.
  await sheet.getByLabel('Day 1', { exact: true }).fill('2031-03-07');
  await save.click();
  await expect(sheet).toBeHidden();
  expect((await read()).days).toMatchObject([{ date: '2031-03-07', opens: '00:05' }]);
  expect(day.date).not.toBe('2031-03-07');
});

test('two people change one show, and neither writes over the other without seeing it', async ({
  people,
}) => {
  const admin = await people.addAdmin();
  const organizer = await people.addPerson();
  const showId = await people.addShow({
    name: `Plano Card Show ${letters()}`,
    startsAt: at(48),
    endsAt: at(56),
    organizerUserId: organizer.id,
  });
  const path = { showId };
  const read = async () => (await organizer.ask('GET /v1/shows/{showId}/roster', { path })).show;
  const page = await admin.open(`/shows/${showId}/manage`);
  await page.getByRole('button', { name: 'Change it' }).click();
  const sheet = dialog(page, 'Change the show');
  const save = sheet.getByRole('button', { name: 'Save' });
  await sheet.getByLabel('Hall').fill('Hall B');
  await organizer.ask('PATCH /v1/shows/{showId}', {
    path,
    body: { version: (await read()).version, venue: 'Hall A', city: 'Frisco' },
  });
  await save.click();
  await expect(
    sheet.getByText('Somebody changed this show at the same moment. Look at it and save again.'),
  ).toBeVisible();
  await expect(sheet.getByLabel('Hall')).toHaveValue('Hall B'); // what was typed stays
  await expect(sheet.getByLabel('Hall')).toHaveAccessibleDescription(/Now: Hall A/);
  await expect(sheet.getByLabel('City')).toHaveAccessibleDescription(/Now: Frisco/);
  await check(page);
  // The page also loads the show again, which can take a while. Whoever goes on meanwhile does not meet their own change.
  const { promise: hasArrived, resolve: arrive } = Promise.withResolvers<void>();
  await page.route(`**/v1/shows/${showId}/roster`, async (route) => {
    await hasArrived;
    await route.fallback();
  });
  await save.click();
  await expect(sheet).toBeHidden();
  expect(await read()).toMatchObject({ venue: 'Hall B', city: 'Frisco' });
  await page.getByRole('button', { name: 'Change it' }).click();
  await expect(sheet.getByLabel('Hall')).toHaveValue('Hall B');

  // An own answer that got lost is no conflict.
  await sheet.getByLabel('City').fill('Allen');
  const lost = await loseAnswer(page, 'PATCH /v1/shows/{showId}');
  await save.click();
  await lost.done;
  arrive();
  await expect(sheet).toBeHidden();
  expect(await read()).toMatchObject({ city: 'Allen' });

  // Other days ask every seller again, so there is a question first. Another hour does not.
  await page.getByRole('button', { name: 'Change it' }).click();
  await sheet.getByLabel('Day 1', { exact: true }).fill('2031-03-07');
  await sheet.getByLabel('Opens').fill('09:00');
  await sheet.getByLabel('Closes').fill('17:00');
  await save.click();
  const move = dialog(page, 'Move the show to other days?');
  await expect(move.getByText('All sellers are asked again')).toBeVisible();
  await move.getByRole('button', { name: 'Move it' }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByText('Fri, Mar 7, 9:00 AM to 5:00 PM')).toBeVisible();

  await page.getByRole('button', { name: 'Cancel it' }).click();
  await expect(page.getByText('It cannot be taken back.')).toBeVisible();
  await page.getByRole('button', { name: 'Keep it' }).click();
  expect((await read()).isCancelled).toBe(false);
  await page.getByRole('button', { name: 'Cancel it' }).click();
  await page.getByRole('button', { name: 'Cancel the show' }).click();
  await expect(page.getByText('This show is cancelled.')).toBeVisible();
  await expect(page.getByRole('button', { name: /Change|Cancel|Invite/ })).toHaveCount(0);
});

test('a show asks an admin for the second step too, and is not just missing', async ({
  people,
  page,
}) => {
  const admin = await people.addAdmin();
  const name = `Plano Card Show ${letters()}`;
  const showId = await people.addShow({ name, startsAt: at(48), endsAt: at(56) });
  await page.goto(`/sign-in?next=/shows/${showId}/manage`);
  await page.getByLabel('Email').fill(admin.email);
  await page.getByRole('button', { name: 'Send the code' }).click();
  await page.getByLabel('Code', { exact: true }).fill(await readCode(admin.email));
  await page.getByRole('button', { name: 'Go on' }).click();
  const code = dialog(page, 'Type the code from your authenticator app');
  // Closed, it says what is missing, and the way back to it is there.
  await code.getByRole('button', { name: 'Close' }).click();
  await expect(page.getByText('Type the code from your authenticator app.')).toBeVisible();
  await expect(page.getByText('This is not here.')).toHaveCount(0);
  await page.getByRole('main').getByRole('button', { name: 'Go on' }).click();
  await code.getByLabel('Code', { exact: true }).fill(admin.secondCode());
  await code.getByRole('button', { name: 'Go on' }).click();
  await expect(heading(page)).toHaveText(name);
});

/** The card of the catalog that an item has. */
const cardOf = async (person: Person, itemId: string) => {
  const { card } = await person.ask('GET /v1/items/{itemId}', { path: { itemId } });
  if (card === null) throw new Error('The item has no card');
  return card;
};

test('a card gets its right name, and we ask what the old one means', async ({ people }) => {
  const admin = await people.addAdmin();
  const seller = await people.addSeller();
  const { id, player } = await people.addItem(seller);
  const card = await cardOf(seller, id);
  // Somebody looks for the card under the name that it has now.
  const fan = await people.addPerson();
  await fan.ask('POST /v1/wants', { body: { cardId: card.id } });

  const page = await admin.open('/admin/cards');
  await page.getByRole('searchbox', { name: 'Search the catalog' }).fill(player);
  await page.keyboard.press('Enter');
  await expect(page.getByText(`1 copy · typed in by @${seller.handle}`)).toBeVisible();
  await check(page);
  await page.getByRole('link', { name: new RegExp(player) }).click();
  await expect(page.getByText('Nobody has checked it yet.')).toBeVisible();
  await check(page);
  await page.getByRole('button', { name: 'It is right as it is' }).click();
  await expect(page.getByText('It is checked.')).toBeVisible();

  await page.getByLabel('Parallel').fill('Gold');
  await page.getByLabel('Rookie card').check();
  await expect(page.getByText('Every seller who has this card gets the new name.')).toBeVisible();
  await page.getByRole('button', { name: 'Save' }).click();
  const question = dialog(page, 'Is there also a real card with the old name?');
  await expect(question).toContainText(`The old name is: ${player}`);
  await expect(question).toContainText('That cannot be taken back.');
  await check(page);
  // Whoever closes the question changes nothing.
  await question.getByRole('button', { name: 'Close' }).click();
  expect((await cardOf(seller, id)).parallel).toBe('Silver');
  await page.getByRole('button', { name: 'Save' }).click();
  await question.getByRole('button', { name: 'No, it was a mistake' }).click();
  await expect(page.getByText(/^2024-25 .* · Gold$/)).toBeVisible();
  expect(await cardOf(seller, id)).toMatchObject({
    parallel: 'Gold',
    isRookie: true,
    isAutograph: null, // nobody has said it, and a box without a tick does not say it either
  });
  const { wants } = await fan.ask('GET /v1/wants');
  expect(wants[0]?.card.parallel).toBe('Gold');
});

test('two admins correct one card, and neither writes over the other without seeing it', async ({
  people,
}) => {
  const [admin, colleague] = [await people.addAdmin(), await people.addAdmin()];
  const seller = await people.addSeller();
  const { id } = await people.addItem(seller);
  const before = await cardOf(seller, id);
  const path = { cardId: before.id };
  const rename = async (setName: string) => {
    const { card } = await colleague.ask('GET /v1/admin/cards/{cardId}', { path });
    const { sport, brand, year, player, cardNumber, parallel, variation } = card;
    const names = { sport, brand, year, player, cardNumber, parallel, variation, setName };
    await colleague.ask('PATCH /v1/admin/cards/{cardId}', {
      path,
      body: { ...names, oldNameExists: false },
    });
  };
  const page = await admin.open(`/admin/cards/${before.id}`);
  const set = page.getByLabel('Set', { exact: true });
  const variation = page.getByLabel('Variation');
  const save = page.getByRole('button', { name: 'Save' });
  const note = page.getByText('Somebody has changed this card at the same moment.');
  await variation.fill('Image Variation');
  await rename('Prizm Draft');
  await save.click();
  await expect(note).toBeVisible();
  await expect(set).toHaveValue('Prizm Draft'); // nobody here has typed anything else
  await expect(variation).toHaveValue('Image Variation');
  await check(page);
  expect(await cardOf(seller, id)).toMatchObject({ setName: 'Prizm Draft', variation: '' });

  // Both write into the same field.
  await set.fill('Prizm Deca ');
  await rename('Prizm Draft Picks');
  await save.click();
  await expect(set).toHaveAccessibleDescription(/Now: Prizm Draft Picks/);
  await expect(set).toHaveValue('Prizm Deca ');
  await save.click();
  await dialog(page, 'Is there also a real card with the old name?')
    .getByRole('button', { name: 'No, it was a mistake' })
    .click();
  await expect(page.getByText('Saved.')).toBeVisible();
  await expect(note).toBeHidden();
  expect(await cardOf(seller, id)).toMatchObject({
    setName: 'Prizm Deca',
    variation: 'Image Variation',
  });
  // What somebody saves themselves is no news for them.
  await expect(set).toHaveValue('Prizm Deca');
  await expect(page.getByRole('button', { name: 'It is right as it is' })).toBeDisabled();
  await set.fill('Prizm');
  await expect(page.getByText(/^Now:/)).toHaveCount(0);
});

test('two entries for one card are joined, after both names and the question', async ({
  people,
}) => {
  const admin = await people.addAdmin();
  const seller = await people.addSeller();
  const right = await people.addItem(seller);
  const wrong = await people.addItem(seller, { player: right.player, parallel: 'Slver' });
  const [into, from] = [await cardOf(seller, right.id), await cardOf(seller, wrong.id)];
  const page = await admin.open(`/admin/cards/${from.id}`);
  // The wrong one gets the name and the number of the other one. That is there already.
  await page.getByLabel('Parallel').fill('Silver');
  await page.getByLabel('Card number').fill(into.cardNumber);
  await page.getByRole('button', { name: 'Save' }).click();
  await dialog(page, 'Is there also a real card with the old name?')
    .getByRole('button', { name: 'I am not sure' })
    .click();
  await expect(page.getByText('There is a card with this name already.')).toBeVisible();
  await check(page);
  await page.getByRole('button', { name: 'Join the two' }).click();
  const sure = dialog(page, 'Are these two the same card?');
  await expect(sure).toContainText('Slver goes away');
  await expect(sure).toContainText('Only somebody who works on the database can undo that.');
  await sure.getByRole('button', { name: 'Go back' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect((await cardOf(seller, wrong.id)).id).toBe(from.id);
  await page.getByRole('button', { name: 'Join the two' }).click();
  await sure.getByRole('button', { name: 'Join them' }).click();
  await dialog(page, 'Is there also a real card with the old name?')
    .getByRole('button', { name: 'No, it was a mistake' })
    .click();
  await expect(page).toHaveURL(`/admin/cards/${into.id}`);
  await expect(page.getByText('Sellers have 2 copies')).toBeVisible();
  await expect(page.getByText('Another card was joined to it.')).toBeVisible();
  expect((await cardOf(seller, wrong.id)).id).toBe(into.id);
});

test('every page for admins fits a small phone, a computer and large letters', async ({
  people,
}) => {
  test.setTimeout(240_000); // it looks 33 times for what breaks a rule, and a slow machine needs some seconds for each
  const admin = await people.addAdmin();
  const seller = await people.addSeller({
    displayName: 'Bartholomew Featherstonehaugh Collectibles',
    table: 'Lobby North Entrance 214-216',
  });
  const buyer = await people.addPerson();
  const { id, player } = await people.addItem(seller, {
    player: `Bartholomew Featherstonehaugh ${letters()}`,
    hasPhoto: true,
    priceCents: 999_999_999,
  });
  const card = await cardOf(seller, id);
  await buyer.ask('POST /v1/reports', {
    body: { itemId: id, reason: 'fake', note: 'W'.repeat(200) },
  });
  // Another shop has a slab with the same number.
  const other = await people.addSeller({ displayName: 'Lone Star Slabs' });
  const { slab } = await seller.ask('GET /v1/items/{itemId}', { path: { itemId: id } });
  const twin = await people.addItem(other, {
    slab: { grader: 'PSA', certNumber: slab?.certNumber ?? '', grade: '10' },
  });
  const { cases } = await admin.ask('GET /v1/admin/reports', { query: { limit: 100 } });
  const reportId = cases.find(({ title }) => title?.includes(player))?.reportId ?? '';
  await admin.ask('POST /v1/admin/items/{itemId}/removal', {
    path: { itemId: id },
    body: { reason: 'fake', note: 'N'.repeat(200) },
  });
  const { notices } = await seller.ask('GET /v1/me/notices');
  await seller.ask('POST /v1/me/notices/{noticeId}/answer', {
    path: { noticeId: notices[0]?.id ?? '' },
    body: { text: 'A'.repeat(200) },
  });
  const page = await admin.open('/admin');
  for (const [path, words] of [
    ['/admin', 'Your network'],
    ['/admin/reports', seller.handle],
    [`/admin/reports/${reportId}`, 'What do we do?'],
    ['/admin/answers', 'They answered'],
    ['/admin/disputes', 'No problem waits.'],
    [`/admin/people/${seller.handle}`, 'What we have told them'],
    [`/admin/items/${id}`, 'Put it back'],
    ['/admin/cards', 'typed in by'],
    [`/admin/cards/${card.id}`, 'Is something wrong?'],
    ['/admin/shows/new', 'One more day'],
    [`/shows/${seller.showId}/manage`, 'Confirmed.'],
  ] as const) {
    await page.goto(path);
    await expect(page.getByText(words).first()).toBeVisible();
    for (const [width, text] of [
      [320, 100],
      [1200, 100],
      [390, 200],
    ] as const) {
      await page.setViewportSize({ width, height: 844 });
      await page.evaluate((percent) => {
        document.documentElement.style.fontSize = `${percent}%`;
      }, text);
      await check(page);
      // No list has a box: its text begins on the margin of the page, as its heading does, and not left of it.
      const edges = await page.evaluate(() =>
        Array.from(document.querySelectorAll('main .rows'), (list) => {
          const [text, title] = [
            list.querySelector('.row-text, .row-photo'),
            document.querySelector('main'),
          ];
          if (!text || !title) throw new Error('An empty list');
          const { left } = text.getBoundingClientRect();
          return (
            left -
            title.getBoundingClientRect().left -
            Number.parseFloat(getComputedStyle(title).paddingLeft)
          );
        }),
      );
      // On the dashboard some lists are the second of two.
      if (path === '/admin') expect(edges.filter((space) => space < -0.5)).toEqual([]);
      else expect(edges.filter((space) => Math.abs(space) > 0.5)).toEqual([]);
    }
  }
  await page.goto(`/admin/items/${id}`);
  await expect(page.getByRole('link', { name: new RegExp(twin.player) })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await takePicture(page, 'admin-item');
});
