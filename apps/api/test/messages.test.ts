import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';

import { businessConfig } from '@app/config';
import { createJobSender, createPool, items, messages, threads, users } from '@app/db';
import { createLogger } from '@app/observability';
import { createSupabaseAuth } from '@app/providers';
import { createFakePayments } from '@app/providers/testing';
import { asc, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { buildApp } from '../src/app.ts';
import { openThread } from '../src/contacts.ts';
import { LOCAL, type Person, startTestApi, type TestApi } from './test-api.ts';

let api: TestApi;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
});
afterAll(() => api.close());

interface Message {
  id: string;
  number: number;
  from: 'buyer' | 'seller';
  writtenBy: { handle: string; displayName: string } | null;
  body: string;
  sentAt: string;
}
interface Thread {
  id: string;
  itemId: string | null;
  about: string;
  you: 'buyer' | 'seller';
  other: { handle: string; displayName: string };
  canWrite: boolean;
  isBlockedByYou: boolean;
  lastMessage: Message | null;
}
interface Page {
  thread: Thread;
  messages: Message[];
  isMore: boolean;
}

async function createShop() {
  const owner = await api.addPerson({}, { displayName: 'The Shop' });
  const staff = await api.addPerson({}, { displayName: 'Secret Staff' });
  const sellerId = await api.addSeller(owner);
  await api.addStaff(sellerId, staff);
  return { owner, staff, sellerId };
}
async function createScene() {
  const shop = await createShop();
  const buyer = await api.addPerson({}, { displayName: 'The Buyer' });
  const itemId = await api.addItem(shop.sellerId, { visibility: 'live' });
  return { ...shop, buyer, itemId };
}

type Draft = { body?: string; clientId?: string };
const begin = (who: Person, itemId: string, draft: Draft = {}) =>
  api.call(who, 'POST', '/v1/threads', { itemId, body: 'Is it still there?', ...draft });
const answer = (who: Person, threadId: string, draft: Draft = {}) =>
  api.call(who, 'POST', `/v1/threads/${threadId}/messages`, { body: 'Yes', ...draft });
const read = (who: Person, threadId: string, query = '') =>
  api.call(who, 'GET', `/v1/threads/${threadId}/messages${query}`);
const list = (who: Person, query: string) => api.call(who, 'GET', `/v1/threads?${query}`);

/** A conversation with one message. */
async function talk(buyer: Person, itemId: string): Promise<string> {
  const response = await begin(buyer, itemId);
  expect(response.statusCode).toBe(201);
  return response.json<{ thread: Thread }>().thread.id;
}
async function page(who: Person, threadId: string, query = ''): Promise<Page> {
  const response = await read(who, threadId, query);
  expect([response.statusCode, response.headers['cache-control']]).toEqual([200, 'no-store']);
  return response.json<Page>();
}
async function threadsOf(who: Person, query: string): Promise<Thread[]> {
  const response = await list(who, query);
  expect([response.statusCode, response.headers['cache-control']]).toEqual([200, 'no-store']);
  return response.json<{ threads: Thread[] }>().threads;
}

type Response = Awaited<ReturnType<TestApi['call']>>;
/** A refusal without the id of its request. */
function refusal(response: Response) {
  const { error } = response.json<{
    error: { code: string; message: string; requestId: string; details?: unknown };
  }>();
  const { requestId: _requestId, ...rest } = error;
  return { status: response.statusCode, ...rest };
}
const outcome = (response: Response) =>
  response.statusCode < 400 ? response.statusCode : refusal(response).code;

const change = (itemId: string, values: Partial<typeof items.$inferInsert>) =>
  api.db.update(items).set(values).where(eq(items.id, itemId));
const suspend = (person: Person) =>
  api.db.update(users).set({ status: 'suspended' }).where(eq(users.id, person.id));

describe('a conversation', () => {
  it('begins with a message of the buyer, and has both sides', async () => {
    const { owner, staff, buyer, itemId } = await createScene();
    const first = await begin(buyer, itemId, { body: 'Hello\n\nIs it still there?  ' });
    expect(first.statusCode).toBe(201);
    const { thread, message } = first.json<{ thread: Thread; message: Message }>();
    expect(message).toEqual({
      id: message.id,
      number: 1,
      from: 'buyer',
      writtenBy: null,
      body: 'Hello\n\nIs it still there?',
      sentAt: message.sentAt,
    });
    expect(thread).toEqual({
      id: thread.id,
      itemId,
      about: '2024 Topps Chrome #1 Shohei Ohtani (base)',
      you: 'buyer',
      other: { handle: owner.handle, displayName: 'The Shop' },
      canWrite: true,
      isBlockedByYou: false,
      lastMessage: message,
    });

    const reply = await answer(staff, thread.id, { body: 'Yes, at table 214' });
    expect([reply.statusCode, reply.json<Message>()]).toMatchObject([
      201,
      {
        number: 2,
        from: 'seller',
        writtenBy: { handle: staff.handle, displayName: 'Secret Staff' },
      },
    ]);
    expect((await page(owner, thread.id)).thread).toMatchObject({
      itemId,
      you: 'seller',
      other: { handle: buyer.handle, displayName: 'The Buyer' },
      lastMessage: reply.json<Message>(),
    });
    expect((await page(buyer, thread.id)).messages.map(({ body }) => body)).toEqual([
      message.body,
      'Yes, at table 214',
    ]);
  });

  it('is the same one when the buyer writes about the item again', async () => {
    const { buyer, itemId } = await createScene();
    const threadId = await talk(buyer, itemId);
    expect((await begin(buyer, itemId)).json()).toMatchObject({
      thread: { id: threadId },
      message: { number: 2 },
    });
    const other = await api.addPerson();
    expect(await talk(other, itemId)).not.toBe(threadId);
  });

  it('can begin about everything that is public, also when someone else holds it', async () => {
    const { buyer, sellerId } = await createScene();
    const held = await api.addItem(sellerId, { visibility: 'live' });
    await api.holdItem(held);
    const itemIds = [
      held,
      await api.addItem(sellerId, { visibility: 'teaser' }),
      await api.addItem(sellerId, { visibility: 'next_show' }),
    ];
    for (const itemId of itemIds) expect(outcome(await begin(buyer, itemId))).toBe(201);
  });

  it('cannot begin about anything else, with the answer of the page of a listing', async () => {
    const { buyer, sellerId } = await createScene();
    const suspended = await createShop();
    const itemIds = [
      await api.addItem(sellerId),
      await api.addItem(sellerId, { visibility: 'live', saleState: 'completed' }),
      await api.addItem(suspended.sellerId, { visibility: 'live' }),
      randomUUID(),
    ];
    await suspend(suspended.owner);
    for (const itemId of itemIds) {
      const listing = await api.call(undefined, 'GET', `/v1/listings/${itemId}`);
      expect(refusal(await begin(buyer, itemId))).toEqual(refusal(listing));
    }
  });

  it('cannot be about an own item', async () => {
    const { owner, staff, itemId } = await createScene();
    expect(outcome(await begin(owner, itemId))).toBe('own_item');
    expect(outcome(await begin(staff, itemId))).toBe('own_item');
  });

  it('goes on after the item was taken down, sold or deleted', async () => {
    const { owner, buyer, itemId, sellerId } = await createScene();
    const gone = await api.addItem(sellerId, { visibility: 'live' });
    const [threadId, goneThreadId] = [await talk(buyer, itemId), await talk(buyer, gone)];
    await change(itemId, { visibility: 'private' });
    expect((await api.call(owner, 'DELETE', `/v1/items/${gone}`)).statusCode).toBe(204);
    expect(outcome(await begin(buyer, itemId))).toBe('not_found');
    for (const id of [threadId, goneThreadId]) {
      expect(outcome(await answer(buyer, id))).toBe(201);
      expect(outcome(await answer(owner, id))).toBe(201);
      expect((await page(buyer, id)).messages).toHaveLength(3);
    }
    expect((await page(owner, goneThreadId)).thread.itemId).toBeNull();
  });

  it('that an offer opened shows in the lists once someone writes', async () => {
    const { owner, buyer, sellerId, itemId } = await createScene();
    const thread = { itemId, sellerId, buyerId: buyer.id, about: 'A card' };
    const threadId = await api.db.transaction((tx) => openThread(tx, thread));
    expect(await threadsOf(owner, 'side=selling')).toEqual([]);
    expect(await threadsOf(buyer, 'side=buying')).toEqual([]);
    expect(await page(buyer, threadId)).toMatchObject({
      thread: { lastMessage: null, canWrite: true },
      messages: [],
      isMore: false,
    });
    expect(outcome(await answer(owner, threadId))).toBe(201);
    for (const threadsSeen of [
      await threadsOf(owner, 'side=selling'),
      await threadsOf(buyer, 'side=buying'),
    ]) {
      expect(threadsSeen).toMatchObject([{ id: threadId, lastMessage: { from: 'seller' } }]);
    }
  });

  it('keeps what the item was called', async () => {
    const { buyer, itemId } = await createScene();
    const threadId = await talk(buyer, itemId);
    const { about } = (await page(buyer, threadId)).thread;
    await change(itemId, { cardId: await api.addCard({ player: 'Someone Else' }) });
    await answer(buyer, threadId);
    expect((await page(buyer, threadId)).thread.about).toBe(about);
  });
});

describe('who sees a conversation', () => {
  it('is nobody else, and the answer is that for an unknown one', async () => {
    const { owner, staff, sellerId, buyer, itemId } = await createScene();
    const threadId = await talk(buyer, itemId);
    const unknown = refusal(await read(buyer, randomUUID()));
    expect(unknown.status).toBe(404);
    const { owner: rival } = await createShop();
    const others = [await api.addPerson(), await api.addPerson({}, { isAdmin: true }), rival];
    for (const other of others) {
      expect(refusal(await read(other, threadId))).toEqual(unknown);
      expect(refusal(await answer(other, threadId))).toEqual(unknown);
      expect(refusal(await api.call(other, 'POST', '/v1/blocks', { threadId }))).toEqual(unknown);
    }
    // Someone who starts there reads the old messages, and someone who left is out at once.
    const added = await api.addPerson();
    await api.addStaff(sellerId, added);
    expect((await page(added, threadId)).messages).toHaveLength(1);
    const left = await api.call(owner, 'DELETE', `/v1/seller/members/${staff.id}`);
    expect(left.statusCode).toBe(204);
    expect(refusal(await read(staff, threadId))).toEqual(unknown);
    expect(outcome(await list(staff, 'side=selling'))).toBe('not_found');
  });

  it('is not the staff of someone who is suspended', async () => {
    const { owner, staff, buyer, itemId } = await createScene();
    const threadId = await talk(buyer, itemId);
    await suspend(owner);
    expect(outcome(await read(staff, threadId))).toBe('not_found');
  });

  it('leaves a buyer who joined the staff on the side of the buyer', async () => {
    const { owner, buyer, sellerId, itemId } = await createScene();
    const threadId = await talk(buyer, itemId);
    await answer(owner, threadId);
    await api.addStaff(sellerId, buyer);
    expect(outcome(await answer(buyer, threadId))).toBe(201);
    const { thread, messages: seen } = await page(buyer, threadId);
    expect(thread.you).toBe('buyer');
    expect(seen.map(({ from, writtenBy }) => [from, writtenBy])).toEqual([
      ['buyer', null],
      ['seller', null],
      ['buyer', null],
    ]);
    expect(await threadsOf(buyer, 'side=selling')).toEqual([]);
    expect(await threadsOf(buyer, 'side=buying')).toHaveLength(1);
    expect(await threadsOf(owner, 'side=selling')).toHaveLength(1);
  });

  it('needs a confirmed phone number only to write', async () => {
    const { buyer, itemId } = await createScene();
    const threadId = await talk(buyer, itemId);
    await api.db.update(users).set({ verificationLevel: 0 }).where(eq(users.id, buyer.id));
    expect(outcome(await answer(buyer, threadId))).toBe('verification_required');
    expect(outcome(await begin(buyer, itemId))).toBe('verification_required');
    expect(outcome(await read(buyer, threadId))).toBe(200);
  });
});

describe('what each side learns', () => {
  it('has no contact details or ids, and the buyer never learns who of the staff wrote', async () => {
    const { owner, staff, sellerId, buyer } = await createScene();
    const slab = { grader: 'PSA', certNumber: '84512277', grade: '9' } as const;
    const itemId = await api.addItem(sellerId, {
      visibility: 'live',
      costCents: 7_654_321,
      ...slab,
    });
    const clientId = randomUUID();
    const started = await begin(buyer, itemId, { clientId });
    const { thread } = started.json<{ thread: Thread }>();
    const [byStaff, byOwner] = [await answer(staff, thread.id), await answer(owner, thread.id)];
    const forBuyer = [
      started,
      await begin(buyer, itemId, { clientId }),
      await answer(buyer, thread.id),
      await read(buyer, thread.id),
      await list(buyer, 'side=buying'),
    ];
    const forSeller = [
      byStaff,
      byOwner,
      await read(staff, thread.id),
      await read(owner, thread.id),
      await list(staff, 'side=selling'),
      await list(owner, 'side=selling'),
    ];
    const contact = ({ id, email, phone }: Person) => [id, email, phone ?? 'no phone'];
    const nobody = [...contact(buyer), ...contact(owner), ...contact(staff), sellerId];
    const secrets = [...nobody, slab.certNumber, '7654321', clientId];
    for (const { body, statusCode } of [...forBuyer, ...forSeller]) {
      expect(statusCode).toBeLessThan(300);
      for (const secret of secrets) expect(body).not.toContain(secret);
    }
    for (const { body } of forBuyer) {
      for (const secret of [staff.handle, 'Secret Staff']) expect(body).not.toContain(secret);
      expect(body).not.toMatch(/"writtenBy":[^n]/);
    }
    expect(byStaff.body).toContain(staff.handle);
    expect(byOwner.body).toContain(owner.handle);
  });

  it('is the same for the buyer when an item is private, sold or deleted', async () => {
    const { owner, sellerId, buyer } = await createScene();
    const ends: Record<string, (itemId: string) => Promise<unknown>> = {
      private: (itemId) => change(itemId, { visibility: 'private' }),
      sold: (itemId) => change(itemId, { saleState: 'completed' }),
      deleted: (itemId) => api.call(owner, 'DELETE', `/v1/items/${itemId}`),
    };
    const seen = new Set<string>();
    for (const [end, make] of Object.entries(ends)) {
      const itemId = await api.addItem(sellerId, { visibility: 'live' });
      const clientId = randomUUID();
      const started = await begin(buyer, itemId, { clientId });
      const { thread } = started.json<{ thread: Thread }>();
      expect(await threadsOf(buyer, `side=buying&itemId=${itemId}`)).toHaveLength(1);
      await make(itemId);

      const now = (await page(buyer, thread.id)).thread;
      const {
        id: _id,
        lastMessage: _lastMessage,
        ...rest
      } = (await threadsOf(buyer, 'side=buying')).find((one) => one.id === thread.id) ?? now;
      const same = {
        rest,
        // With the id that they still have, nothing tells them apart either.
        search: await threadsOf(buyer, `side=buying&itemId=${itemId}`),
        again: refusal(await begin(buyer, itemId, { clientId })),
        report: refusal(await api.call(buyer, 'POST', '/v1/reports', { itemId, reason: 'scam' })),
      };
      expect(now.itemId).toBeNull();
      expect(same).toMatchObject({ rest: { itemId: null, canWrite: true }, search: [] });
      seen.add(JSON.stringify(same));
      // The seller sees it for as long as it exists.
      expect(await threadsOf(owner, `side=selling&itemId=${itemId}`)).toHaveLength(
        end === 'deleted' ? 0 : 1,
      );
    }
    expect(seen.size).toBe(1);
  });
});

describe('the text of a message', () => {
  const { maxLength } = businessConfig.messages;
  it.each([
    ['several lines', 'One\n\n\tTwo'],
    ['emoji', '👍 ❤️ 👨‍👩‍👧 🇺🇸'],
    ['Arabic and Hebrew', 'مرحبا שלום'],
    ['HTML, as it is', '<img src=x onerror=alert(1)> &amp; <b>'],
    ['SQL and templates', `'; drop table app.messages; -- $1 \${x} {{x}} %s \\`],
    ['a link and a phone number', 'https://example.com/?a=1&b=2 or 312-555-0142'],
    ['the longest', 'x'.repeat(maxLength)],
    ['only one mark', '?'],
  ])('can be %s', async (_name, body) => {
    const { buyer, owner, itemId } = await createScene();
    const response = await begin(buyer, itemId, { body });
    expect(response.json()).toMatchObject({ message: { body } });
    const { thread } = response.json<{ thread: Thread }>();
    expect((await page(owner, thread.id)).messages[0]?.body).toBe(body);
  });

  it('loses only the space around it, and gets one kind of line break', async () => {
    const { buyer, itemId } = await createScene();
    const response = await begin(buyer, itemId, { body: ' \r\n One\r\n  Two \n' });
    expect(response.json()).toMatchObject({ message: { body: 'One\n  Two' } });
  });

  it.each([
    ['nothing', ''],
    ['only space', ' \n\t\u00a0\u3000'],
    ['only what nobody sees', '\u200b\u200d\u2060\ufeff'],
    ['only letters without a shape', '\u3164\u115f\uffa0'],
    ['a blank of Braille', '\u2800'],
    ['too long', 'x'.repeat(maxLength + 1)],
    ['a NUL', 'a\u0000b'],
    ['an escape sequence', '\u001b[31mred'],
    ['a carriage return alone', 'Pay 10\rPay 99'],
    ['text that is turned around', 'a\u202eb'],
    ['text in an isolate', 'a\u2066b'],
    ['half an emoji', 'a\ud83d'],
    ['a line separator', 'a\u2028b'],
  ])('cannot be %s', async (_name, body) => {
    const { buyer, itemId } = await createScene();
    const response = await begin(buyer, itemId, { body });
    expect(refusal(response)).toMatchObject({ status: 400, code: 'invalid_request' });
    expect(refusal(response).details).toMatchObject([{ path: '/body' }]);
    expect(await api.db.$count(threads, eq(threads.itemId, itemId))).toBe(0);
  });

  it('is refused when it is no text, and so are unknown fields', async () => {
    const { buyer, itemId } = await createScene();
    const bodies = [{}, { body: null }, { body: ['x'] }, { body: 'x', number: 1 }];
    const threadId = await talk(buyer, itemId);
    for (const body of bodies) {
      const path = `/v1/threads/${threadId}/messages`;
      expect((await api.call(buyer, 'POST', path, body)).statusCode).toBe(400);
    }
  });
});

describe('a message that is sent twice', () => {
  it('is saved once, and the answer is the first one', async () => {
    const { buyer, owner, itemId } = await createScene();
    const clientId = randomUUID();
    const first = await begin(buyer, itemId, { clientId });
    const again = await begin(buyer, itemId, {
      clientId: clientId.toUpperCase(),
      body: 'Something else',
    });
    expect([first.statusCode, again.statusCode]).toEqual([201, 200]);
    expect(again.json()).toEqual(first.json());
    const { thread, message } = first.json<{ thread: Thread; message: Message }>();
    // The other route knows it too, also when the address is written in another way.
    const late = await answer(buyer, thread.id.toUpperCase(), { clientId });
    expect([late.statusCode, late.json()]).toEqual([200, message]);

    // The same id of someone else, or in another conversation, is another message.
    const theirs = await answer(owner, thread.id, { clientId });
    expect([theirs.statusCode, theirs.json<Message>().number]).toEqual([201, 2]);
    expect(theirs.json<Message>().id).not.toBe(message.id);
    const elsewhere = await begin(await api.addPerson(), itemId, { clientId });
    expect(elsewhere.statusCode).toBe(201);
  });

  it('is saved once when both arrive at the same moment', async () => {
    const { buyer, itemId } = await createScene();
    const threadId = await talk(buyer, itemId);
    const [clientId, firstId] = [randomUUID(), randomUUID()];
    const at = await Promise.all(
      Array.from({ length: 20 }, () => answer(buyer, threadId, { clientId })),
    );
    expect(at.filter((response) => response.statusCode === 201)).toHaveLength(1);
    expect(at.filter((response) => response.statusCode === 200)).toHaveLength(19);
    expect(new Set(at.map(({ body }) => body)).size).toBe(1);

    const other = await api.addPerson();
    const first = await Promise.all(
      Array.from({ length: 20 }, () => begin(other, itemId, { clientId: firstId })),
    );
    expect(first.filter((response) => response.statusCode === 201)).toHaveLength(1);
    expect(first.filter((response) => response.statusCode === 200)).toHaveLength(19);
    expect((await page(buyer, threadId)).messages).toHaveLength(2);
  });

  it('is not refused when the conversation was closed in between', async () => {
    const { owner, buyer, itemId } = await createScene();
    const clientId = randomUUID();
    const threadId = await talk(buyer, itemId);
    const first = await answer(buyer, threadId, { clientId });
    await api.call(owner, 'POST', '/v1/blocks', { threadId });
    const again = await answer(buyer, threadId, { clientId });
    expect([again.statusCode, again.json()]).toEqual([200, first.json()]);
    expect(outcome(await begin(buyer, itemId, { clientId }))).toBe(200);
    expect(outcome(await answer(buyer, threadId))).toBe('contact_closed');
  });
});

describe('reading a conversation in pages', () => {
  const numbers = (one: Page) => one.messages.map(({ number }) => number);

  it('goes back and forth without a gap', async () => {
    const { buyer, itemId } = await createScene();
    const threadId = await talk(buyer, itemId);
    for (let count = 1; count < 7; count += 1) await answer(buyer, threadId);
    const see = async (query: string) => {
      const seen = await page(buyer, threadId, query);
      return [numbers(seen), seen.isMore];
    };
    expect(await see('')).toEqual([[1, 2, 3, 4, 5, 6, 7], false]);
    expect(await see('?limit=3')).toEqual([[5, 6, 7], true]);
    expect(await see('?limit=3&before=5')).toEqual([[2, 3, 4], true]);
    expect(await see('?limit=3&before=2')).toEqual([[1], false]);
    expect(await see('?limit=3&before=1')).toEqual([[], false]);
    expect(await see('?limit=3&after=0')).toEqual([[1, 2, 3], true]);
    expect(await see('?limit=3&after=4')).toEqual([[5, 6, 7], false]);
    expect(await see('?after=7')).toEqual([[], false]);
    expect(await see('?after=2147483647')).toEqual([[], false]);
    const refused = [
      'before=3&after=1',
      'after=-1',
      'after=2147483648',
      'before=x',
      'limit=0',
      'limit=101',
      'page=2',
    ];
    for (const query of refused) {
      expect([query, (await read(buyer, threadId, `?${query}`)).statusCode]).toEqual([query, 400]);
    }
  });

  it('misses nothing and shows nothing twice while people write', async () => {
    const { owner, staff, buyer, itemId } = await createScene();
    const threadId = await talk(buyer, itemId);
    for (let count = 1; count < 30; count += 1) await answer(buyer, threadId);
    let isWriting = true;
    const news: number[] = [];
    async function followNews() {
      while (true) {
        const isLast = !isWriting;
        const seen = await page(buyer, threadId, `?limit=4&after=${news.at(-1) ?? 30}`);
        news.push(...numbers(seen));
        if (isLast && !seen.isMore) return;
      }
    }
    async function goBack() {
      const last = await page(owner, threadId, '?limit=4');
      const seen = numbers(last);
      while (seen[0] !== 1) {
        seen.unshift(...numbers(await page(owner, threadId, `?limit=4&before=${seen[0]}`)));
      }
      return seen;
    }
    const write = async (who: Person) => {
      for (let count = 0; count < 25; count += 1) {
        expect((await answer(who, threadId)).statusCode).toBe(201);
      }
    };
    const writing = Promise.all([write(owner), write(staff), write(buyer), write(owner)]).then(
      () => {
        isWriting = false;
      },
    );
    const [, , ...histories] = await Promise.all([writing, followNews(), goBack(), goBack()]);
    const upTo = (from: number, to: number) =>
      Array.from({ length: to - from + 1 }, (_, index) => from + index);
    expect(news).toEqual(upTo(31, 130));
    for (const history of histories) expect(history).toEqual(upTo(1, history.length));
  });
});

describe('the list of conversations', () => {
  it('has the last message first, in pages', async () => {
    const { owner, buyer, sellerId } = await createScene();
    const threadIds: string[] = [];
    for (let count = 0; count < 5; count += 1) {
      const itemId = await api.addItem(sellerId, { visibility: 'live' });
      threadIds.unshift(await talk(buyer, itemId));
    }
    const [newest, , , , oldest] = threadIds;
    if (newest === undefined || oldest === undefined) throw new Error('No conversations');
    await answer(owner, oldest);
    const order = [oldest, ...threadIds.slice(0, 4)];
    async function walk(who: Person, side: string): Promise<string[]> {
      const seen: string[] = [];
      let after = '';
      do {
        const response = await list(who, `side=${side}&limit=2${after && `&after=${after}`}`);
        const found = response.json<{ threads: Thread[]; next: string | null }>();
        seen.push(...found.threads.map(({ id }) => id));
        after = found.next ?? '';
      } while (after !== '');
      return seen;
    }
    expect(await walk(buyer, 'buying')).toEqual(order);
    expect(await walk(owner, 'selling')).toEqual(order);
    // "next" has no more than milliseconds, so a time with more would hide conversations at a page's end.
    const isFiner = sql`date_trunc('milliseconds', ${threads.lastMessageAt}) <> ${threads.lastMessageAt}`;
    expect(await api.db.$count(threads, isFiner)).toBe(0);
    // All in the same millisecond: then the id decides, and still none is missing or there twice.
    const at = new Date('2026-01-02T03:04:05.678Z');
    await api.db.update(threads).set({ lastMessageAt: at }).where(eq(threads.sellerId, sellerId));
    expect(await walk(owner, 'selling')).toEqual([...order].sort().toReversed());

    for (const after of ['x', '', `1766707200000_${newest}x`, `99999999999999_${newest}`]) {
      expect((await list(buyer, `side=buying&after=${after}`)).statusCode).toBe(400);
    }
    for (const time of ['0000000000000', '9999999999999']) {
      const response = await list(buyer, `side=buying&after=${time}_${newest}`);
      expect(response.statusCode).toBe(200);
    }
  });

  it('is that of one seller, or of the person as a buyer', async () => {
    const [mine, other] = [await createScene(), await createScene()];
    await api.addStaff(other.sellerId, mine.owner);
    await talk(mine.buyer, mine.itemId);
    const elsewhere = await talk(mine.buyer, other.itemId);
    const { owner } = mine;
    expect(outcome(await list(owner, 'side=selling'))).toBe('seller_required');
    const seen = await threadsOf(owner, `side=selling&sellerId=${other.sellerId}`);
    expect(seen).toMatchObject([{ id: elsewhere, you: 'seller' }]);
    expect(await threadsOf(owner, 'side=buying')).toEqual([]);
    expect(await threadsOf(mine.buyer, 'side=buying')).toHaveLength(2);
    // Nobody can look into another seller, or be told that it exists.
    const foreign = await list(mine.buyer, `side=selling&sellerId=${mine.sellerId}`);
    expect(refusal(foreign)).toEqual(
      refusal(await list(mine.buyer, `side=selling&sellerId=${randomUUID()}`)),
    );
    expect(outcome(foreign)).toBe('not_found');
    expect((await list(owner, '')).statusCode).toBe(400);
  });
});

describe('at the same moment', () => {
  it('fifty first messages make one conversation, with the numbers 1 to 50', async () => {
    for (let round = 0; round < 3; round += 1) {
      const { buyer, itemId } = await createScene();
      const at = await Promise.all(
        Array.from({ length: 50 }, (_, index) => begin(buyer, itemId, { body: `No. ${index}` })),
      );
      expect(at.map(outcome)).toEqual(Array<number>(50).fill(201));
      const threadIds = new Set(at.map((one) => one.json<{ thread: Thread }>().thread.id));
      expect(threadIds.size).toBe(1);
      const saved = await api.db
        .select()
        .from(messages)
        .innerJoin(threads, eq(threads.id, messages.threadId))
        .where(eq(threads.itemId, itemId))
        .orderBy(asc(messages.number));
      expect(saved.map((row) => row.messages.number)).toEqual(
        Array.from({ length: 50 }, (_, index) => index + 1),
      );
      const times = saved.map((row) => row.messages.createdAt.getTime());
      expect(times).toEqual(times.toSorted((a, b) => a - b));
      expect(saved[0]?.threads).toMatchObject({
        messageCount: 50,
        lastMessageAt: saved.at(-1)?.messages.createdAt,
      });
      expect(new Set(saved.map((row) => row.messages.body)).size).toBe(50);
    }
  });

  it('a first message and the end of its item never fail', async () => {
    const { owner, sellerId } = await createShop();
    const buyers = await Promise.all(Array.from({ length: 5 }, () => api.addPerson()));
    const seen = new Set<unknown>();
    for (let round = 0; round < 60; round += 1) {
      const itemId = await api.addItem(sellerId, { visibility: 'live' });
      const [removed, ...begun] = await Promise.all([
        api.call(owner, 'DELETE', `/v1/items/${itemId}`),
        ...buyers.map((buyer) => begin(buyer, itemId)),
      ]);
      expect(removed.statusCode).toBe(204);
      for (const response of begun) seen.add(outcome(response));
      const started = begun.filter((response) => response.statusCode === 201);
      for (const response of started) {
        const { thread } = response.json<{ thread: Thread }>();
        const [saved] = await api.db.select().from(threads).where(eq(threads.id, thread.id));
        expect(saved).toMatchObject({ itemId: null, messageCount: 1 });
      }
    }
    expect([...seen].filter((one) => one !== 201 && one !== 'not_found')).toEqual([]);
  });

  it('a first message waits for whoever holds the item, and is refused when it is gone', async () => {
    const { buyer, itemId } = await createScene();
    let begun: Promise<Response> | undefined;
    await api.db.transaction(async (tx) => {
      await tx.select().from(items).where(eq(items.id, itemId)).for('update');
      begun = begin(buyer, itemId);
      await new Promise((resolve) => {
        setTimeout(resolve, 200);
      });
      await tx.delete(items).where(eq(items.id, itemId));
    });
    expect(begun && outcome(await begun)).toBe('not_found');
  });
});

describe('a text and a note', () => {
  /** Every table of the database that has a word in any column. */
  async function tablesWith(word: string): Promise<string[]> {
    const { rows } = await api.db.execute<{ name: string }>(
      sql`select table_schema || '.' || table_name as name from information_schema.tables
        where table_type = 'BASE TABLE' and table_schema not in ('pg_catalog', 'information_schema')`,
    );
    const found: string[] = [];
    for (const { name } of rows) {
      const [schema = '', table = ''] = name.split('.');
      const hits = await api.db.execute(
        sql`select from ${sql.identifier(schema)}.${sql.identifier(table)} t where t::text like ${`%${word}%`} limit 1`,
      );
      if (hits.rows.length > 0) found.push(name);
    }
    return found.sort();
  }

  it('are in no log, error, job or audit entry', async () => {
    const word = 'xylophone';
    let logs = '';
    const destination = new Writable({
      write(chunk: Buffer, _encoding, done) {
        logs += chunk.toString();
        done();
      },
    });
    const { config } = api.database;
    const pool = createPool(config, { applicationName: 'test', onConnectionError: () => {} });
    const jobs = createJobSender(config, () => {});
    const app = await buildApp({
      ...LOCAL,
      logger: createLogger(
        { service: 'api', level: 'trace', rawErrorMessages: false },
        destination,
      ),
      reportError: () => {},
      isDatabaseReady: async () => true,
      serveDocs: false,
      adminsNeedSecondFactor: false,
      pool,
      auth: createSupabaseAuth({ url: api.auth.url, publishableKey: 'test' }),
      payments: createFakePayments().provider,
      storage: api.photoStorage,
      jobs,
    });
    const answers: string[] = [];
    async function send(who: Person, url: string, payload: Record<string, unknown>) {
      const authorization = `Bearer ${await api.auth.tokenFor(who)}`;
      const response = await app.inject({
        method: 'POST',
        url,
        headers: { authorization },
        payload,
      });
      if (response.statusCode >= 400) answers.push(response.body);
      return response;
    }

    const { owner, buyer, itemId } = await createScene();
    const body = `My ${word} is at ${word} street`;
    const started = await send(buyer, '/v1/threads', { itemId, body });
    const { thread, message } = started.json<{ thread: Thread; message: Message }>();
    const path = `/v1/threads/${thread.id}/messages`;
    const report = { messageId: message.id, reason: 'other', note: body };
    const statuses = [
      (await send(owner, path, { body })).statusCode,
      (await send(owner, '/v1/reports', report)).statusCode,
      // Refused: the text, the ids, the target, and someone else.
      (await send(owner, path, { body: `${body}\u0000` })).statusCode,
      (await send(owner, path, { body, [word]: 1 })).statusCode,
      (await send(owner, path, { body, clientId: word })).statusCode,
      (await send(buyer, '/v1/reports', { ...report, reason: word })).statusCode,
      (await send(buyer, '/v1/reports', report)).statusCode,
      (await send(owner, '/v1/threads', { itemId, body })).statusCode,
      (await send(await api.addPerson(), path, { body })).statusCode,
    ];
    expect(statuses).toEqual([201, 201, 400, 400, 400, 400, 404, 409, 404]);
    // Postgres repeats the whole row in the error when such a rule fails.
    for (const table of ['messages', 'reports']) {
      const rule = sql.identifier('never');
      const name = sql`app.${sql.identifier(table)}`;
      await api.asOwner.execute(
        sql`alter table ${name} add constraint ${rule} check (false) not valid`,
      );
      const failed =
        table === 'messages'
          ? await send(owner, path, { body })
          : await send(owner, '/v1/reports', { handle: buyer.handle, reason: 'spam', note: body });
      expect(failed.statusCode).toBe(500);
      await api.asOwner.execute(sql`alter table ${name} drop constraint ${rule}`);
    }
    expect((await send(buyer, '/v1/blocks', { threadId: thread.id })).statusCode).toBe(201);
    expect((await send(owner, path, { body })).statusCode).toBe(409);
    await app.close();
    await jobs.stop();
    await pool.end();

    expect(logs.match(/request completed/g)?.length).toBe(14);
    expect(logs).toContain('23514'); // the failed rule was logged, without the row
    expect(logs).not.toContain(word);
    expect(answers.join()).not.toContain(word);
    expect(await tablesWith(word)).toEqual(['app.messages', 'app.reports']);
  });
});
