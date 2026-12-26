import { randomUUID } from 'node:crypto';

import { businessConfig } from '@app/config';
import { auditLog, items, reports, users } from '@app/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { type Person, startTestApi, type TestApi } from './test-api.ts';

let api: TestApi;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
});
afterAll(() => api.close());

async function createShop() {
  const [owner, staff] = [await api.addPerson(), await api.addPerson()];
  const sellerId = await api.addSeller(owner);
  await api.addStaff(sellerId, staff);
  return { owner, staff, sellerId };
}
/** A conversation with a message of each side. */
async function createScene() {
  const { owner, staff, sellerId } = await createShop();
  const buyer = await api.addPerson();
  const itemId = await api.addItem(sellerId, { visibility: 'live', priceCents: 5_000 });
  const started = await api.call(buyer, 'POST', '/v1/threads', { itemId, body: 'Hello' });
  const { thread, message } = started.json<{ thread: { id: string }; message: { id: string } }>();
  const url = `/v1/threads/${thread.id}/messages`;
  const reply = await api.call(staff, 'POST', url, { body: 'Go away' });
  const messageIds = { ofBuyer: message.id, ofSeller: reply.json<{ id: string }>().id };
  return { owner, staff, buyer, sellerId, itemId, messageIds };
}

const report = (who: Person, body: Record<string, unknown>) =>
  api.call(who, 'POST', '/v1/reports', { reason: 'scam', ...body });

type Response = Awaited<ReturnType<TestApi['call']>>;
const outcome = (response: Response) =>
  response.statusCode < 400
    ? response.statusCode
    : response.json<{ error: { code: string } }>().error.code;
async function savedBy(response: Response) {
  expect([response.statusCode, response.headers['cache-control']]).toEqual([201, 'no-store']);
  const { id, ...rest } = response.json<{ id: string }>();
  expect(Object.keys(rest)).toEqual(['createdAt']);
  const [saved] = await api.db.select().from(reports).where(eq(reports.id, id));
  return saved;
}

describe('a report', () => {
  it('of an item is about its owner, and keeps what everyone saw', async () => {
    const { owner, sellerId } = await createShop();
    const buyer = await api.addPerson();
    const slab = { grader: 'PSA', certNumber: '84512277', grade: '9' } as const;
    const itemId = await api.addItem(sellerId, {
      visibility: 'live',
      priceCents: 5_000,
      costCents: 7_654_321,
      ...slab,
    });
    await api.addBooth(await api.addShow(), sellerId, { tableNumber: '214' });
    const page = await api.call(buyer, 'GET', `/v1/listings/${itemId}`);
    const saved = await savedBy(await report(buyer, { itemId, reason: 'fake' }));
    expect(saved).toMatchObject({
      reporterId: buyer.id,
      subject: 'item',
      subjectId: itemId,
      reportedUserId: owner.id,
      reason: 'fake',
      note: null,
      closedAt: null,
    });
    const { photo: _photo, photos: _photos, ...seen } = page.json<Record<string, unknown>>();
    expect(seen).toMatchObject({ slab, booths: [{ tableNumber: '214' }] });
    expect(saved?.listing).toEqual(seen);
    expect(JSON.stringify(saved?.listing)).not.toContain('7654321');

    await api.db.update(items).set({ priceCents: 1 }).where(eq(items.id, itemId));
    const removed = await api.call(owner, 'DELETE', `/v1/items/${itemId}`);
    expect(removed.statusCode).toBe(204);
    const [kept] = await api.db.select().from(reports).where(eq(reports.subjectId, itemId));
    expect(kept?.listing).toEqual(seen);
  });

  it('of a message is about whoever wrote it, also when that was staff', async () => {
    const { staff, owner, buyer, messageIds } = await createScene();
    expect(await savedBy(await report(buyer, { messageId: messageIds.ofSeller }))).toMatchObject({
      subject: 'message',
      subjectId: messageIds.ofSeller,
      reportedUserId: staff.id,
      listing: null,
    });
    expect(await savedBy(await report(owner, { messageId: messageIds.ofBuyer }))).toMatchObject({
      reporterId: owner.id,
      reportedUserId: buyer.id,
    });
  });

  it('of a person needs no conversation', async () => {
    const [reporter, person] = [await api.addPerson(), await api.addPerson()];
    const note = 'He sold me\n\na fake  <b>card</b>';
    const saved = await savedBy(
      await report(reporter, { handle: person.handle, reason: 'other', note: `  ${note}\r\n` }),
    );
    expect(saved).toMatchObject({
      subject: 'person',
      subjectId: person.id,
      reportedUserId: person.id,
      note,
    });
  });

  it('can be made without a confirmed phone number, and changes nothing else', async () => {
    const { owner, itemId } = await createScene();
    const reporter = await api.addPerson({ phone: null, phoneConfirmed: false });
    const entries = await api.db.$count(auditLog);
    await savedBy(await report(reporter, { itemId }));
    await savedBy(await report(reporter, { handle: owner.handle }));
    expect(await api.db.$count(auditLog)).toBe(entries);
    expect((await api.call(undefined, 'GET', `/v1/listings/${itemId}`)).statusCode).toBe(200);
    const [person] = await api.db.select().from(users).where(eq(users.id, owner.id));
    expect(person?.status).toBe('active');
  });

  it('is not possible about what the reporter cannot see', async () => {
    const { owner, buyer, sellerId, messageIds } = await createScene();
    const stranger = await api.addPerson({}, { isAdmin: true });
    const suspended = await createShop();
    const hidden = await api.addItem(suspended.sellerId, { visibility: 'live' });
    await api.db.update(users).set({ status: 'suspended' }).where(eq(users.id, suspended.owner.id));
    const refused: [Person, Record<string, unknown>][] = [
      [buyer, { itemId: await api.addItem(sellerId) }],
      [buyer, { itemId: await api.addItem(sellerId, { saleState: 'completed' }) }],
      [buyer, { itemId: hidden }],
      [buyer, { itemId: randomUUID() }],
      [buyer, { messageId: randomUUID() }],
      [buyer, { handle: 'nobody_here' }],
      // A message of their own side, and one in the conversation of someone else.
      [buyer, { messageId: messageIds.ofBuyer }],
      [owner, { messageId: messageIds.ofSeller }],
      [stranger, { messageId: messageIds.ofBuyer }],
      [stranger, { messageId: messageIds.ofSeller }],
    ];
    const before = await api.db.$count(reports);
    for (const [who, target] of refused) {
      expect(outcome(await report(who, target))).toBe('not_found');
    }
    expect(await api.db.$count(reports)).toBe(before);
    // But nobody learns here that a person is suspended.
    await savedBy(await report(buyer, { handle: suspended.owner.handle }));
  });

  it('is not possible about yourself or your own seller', async () => {
    const { owner, staff, itemId } = await createScene();
    for (const person of [owner, staff]) {
      expect(outcome(await report(person, { itemId }))).toBe('own_content');
      expect(outcome(await report(person, { handle: person.handle }))).toBe('own_content');
      expect(outcome(await report(person, { handle: owner.handle }))).toBe('own_content');
    }
    await savedBy(await report(owner, { handle: staff.handle }));
  });

  it('names one thing and a reason, and other needs a note', async () => {
    const [reporter, { handle }] = [await api.addPerson(), await api.addPerson()];
    const { itemId } = await createScene();
    const long = 'x'.repeat(businessConfig.messages.reportNoteLength);
    const refused: Record<string, unknown>[] = [
      {},
      { handle, itemId },
      { handle: 'Not A Handle' },
      { itemId: 'x' },
      { handle, reason: 'boring' },
      { handle, reason: undefined },
      { handle, reason: 'other' },
      { handle, reason: 'other', note: ' \n ' },
      { handle, note: '' },
      { handle, note: 'a\u0000b' },
      { handle, note: 'a\u202eb' },
      { handle, note: `${long}x` },
      { handle, reportedUserId: reporter.id },
    ];
    for (const body of refused) {
      expect([body, outcome(await report(reporter, body))]).toEqual([body, 'invalid_request']);
    }
    expect((await savedBy(await report(reporter, { handle, note: long })))?.note).toBe(long);
  });

  it('is there once while it is open', async () => {
    const { buyer, owner, itemId } = await createScene();
    const at = await Promise.all(Array.from({ length: 10 }, () => report(buyer, { itemId })));
    expect(at.filter((response) => response.statusCode === 201)).toHaveLength(1);
    expect(at.filter((response) => response.statusCode === 200)).toHaveLength(9);
    expect(new Set(at.map(({ body }) => body)).size).toBe(1);
    const { id } = at[0]?.json<{ id: string }>() ?? {};
    // The first reason stays. Another person, and another thing, are reports of their own.
    const again = await report(buyer, { itemId, reason: 'stolen', note: 'Mine' });
    expect([again.statusCode, again.json<{ id: string }>().id]).toEqual([200, id]);
    await savedBy(await report(await api.addPerson(), { itemId }));
    await savedBy(await report(buyer, { handle: owner.handle }));

    await api.db
      .update(reports)
      .set({ closedAt: new Date(), decision: 'none' })
      .where(eq(reports.subjectId, itemId));
    const next = await savedBy(await report(buyer, { itemId }));
    expect(next?.id).not.toBe(id);
    const repeat = await report(buyer, { itemId });
    expect([repeat.statusCode, repeat.json<{ id: string }>().id]).toEqual([200, next?.id]);
  });
});
