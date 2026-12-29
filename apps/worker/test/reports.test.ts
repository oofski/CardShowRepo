import { randomUUID } from 'node:crypto';

import { businessConfig } from '@app/config';
import { auditLog, itemPhotos, type items, notices, reports, sellerAccounts, users } from '@app/db';
import { type FoundNumber, photoKeys } from '@app/domain';
import { createSupabaseStorage, type PhotoStorage } from '@app/providers';
import { type FakeStorage, startFakeStorage } from '@app/providers/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';

import { processPhoto } from '../src/photos/process.ts';
import { findReports } from '../src/reports.ts';
import { photograph, psaLabel, slab, toJpeg } from './slab/draw.ts';
import { startTestInventory, type TestInventory } from './test-worker.ts';

const NOON = new Date('2026-12-26T12:17:00Z');
/** The hour of the alarms. */
const MORNING = new Date('2026-12-26T14:17:00Z');

let inventory: TestInventory;
let server: FakeStorage;
let storage: PhotoStorage;
const reportError = vi.fn<(error: unknown) => void>();
beforeAll(async () => {
  inventory = await startTestInventory(inject('databaseServerUrl'));
  server = await startFakeStorage();
  storage = createSupabaseStorage({
    url: server.url,
    secretKey: 'sb_secret_test',
    maxBytes: 2_000_000,
  });
  await storage.prepare();
});
beforeEach(async () => {
  reportError.mockClear();
  await inventory.database.query(
    'truncate app.items, app.reports, app.notices, app.audit_log cascade',
  );
});
afterAll(async () => {
  await server.close();
  await inventory.close();
});

const find = (now = NOON) => findReports({ pool: inventory.pool, reportError }, now);
const found = async () =>
  (await inventory.db.select().from(reports).orderBy(reports.reason)).map((report) => ({
    itemId: report.subjectId,
    reason: report.reason,
    about: report.reportedUserId,
    other: report.listing?.['otherItemId'],
  }));

let day = 0;
const LIVE = { visibility: 'live', certNumber: '84512277' } as const;
async function addSeller(status: 'active' | 'suspended' = 'active') {
  const [id, sellerId] = [randomUUID(), randomUUID()];
  const handle = `s_${id.slice(0, 13).replace('-', '_')}`;
  const age = { ageConfirmed: 18, ageConfirmedAt: new Date() };
  await inventory.db.insert(users).values({ id, handle, displayName: 'Seller', status, ...age });
  await inventory.db.insert(sellerAccounts).values({ id: sellerId, ownerUserId: id });
  /** Each one is listed a day after the one before. */
  const list = (values: Partial<typeof items.$inferInsert> = {}) =>
    inventory.addItem({
      sellerId,
      ...LIVE,
      firstListedAt: new Date(Date.UTC(2026, 0, (day += 1))),
      ...values,
    });
  return { ownerId: id, sellerId, list };
}

describe('two sellers with the same certificate', () => {
  it('are one case about the one who came later, once', async () => {
    const [first, later] = [await addSeller(), await addSeller()];
    const itemId = await first.list();
    const copy = await later.list();
    await later.list({ certNumber: '11111111' });
    await later.list({ grader: 'CGC' }); // the same digits are another slab there
    const CASE = { itemId: copy, reason: 'same_cert', about: later.ownerId, other: itemId };
    await find();
    expect(await found()).toEqual([CASE]);
    const [report] = await inventory.db.select().from(reports);
    expect(report).toMatchObject({ reporterId: null, subject: 'item', note: null, closedAt: null });
    // Not again, also not after an admin has found it fine. Several at once make one too.
    await inventory.db.update(reports).set({ closedAt: new Date(), decision: 'none' });
    await Promise.all([find(), find(), find()]);
    expect(await found()).toEqual([CASE]);
    // A third one is a case of its own.
    const third = await (await addSeller()).list();
    await find();
    expect((await found()).map((one) => one.itemId).toSorted()).toEqual([copy, third].toSorted());
  });

  it('are none when one of them is private, sold or suspended, or both are one seller', async () => {
    const [one, two, locked] = [await addSeller(), await addSeller(), await addSeller('suspended')];
    await one.list({ certNumber: '10000001' });
    await one.list({ certNumber: '10000001' });
    for (const [index, values] of [
      { visibility: 'private' },
      { saleState: 'completed' },
      { visibility: 'private', removedAt: new Date() },
    ].entries()) {
      const certNumber = `1000001${index}`;
      await one.list({ certNumber, ...(values as object) });
      await two.list({ certNumber });
      await two.list({ certNumber: `1000002${index}` });
      await one.list({ certNumber: `1000002${index}`, ...(values as object) });
    }
    await one.list({ certNumber: '10000030' });
    await locked.list({ certNumber: '10000030' });
    await find();
    expect(await found()).toEqual([]);
  });
});

describe('a photo with the number of another slab', () => {
  const addPhoto = (itemId: string, numbers: Partial<FoundNumber>[], rendering = 1) =>
    inventory.db.insert(itemPhotos).values({
      itemId,
      kind: 'front',
      status: 'ready',
      rendering,
      checks: {
        cornerState: 'unsure',
        foundCorners: null,
        warnings: [],
        measured: null,
        numbers: numbers.map((one) => ({
          grader: 'PSA',
          number: '84512277',
          format: 'qr_code',
          place: 'photo',
          times: 1,
          ...one,
        })),
      },
    });

  it('is a studio picture of ours that someone sells under another number, found once', async () => {
    const [victim, thief] = [await addSeller(), await addSeller()];
    const itemId = await victim.list();
    const process = async (id: string, file: Uint8Array<ArrayBuffer>, type: string) => {
      await storage.upload(`incoming/${id}`, file, type);
      const jobs = { send: async () => {} };
      await processPhoto({ pool: inventory.pool, storage, jobs }, id, new AbortController().signal);
    };
    const upload = async (item: string, file: Uint8Array<ArrayBuffer>, type: string) => {
      const id = randomUUID();
      const photo = { id, itemId: item, kind: 'front', status: 'processing' } as const;
      await inventory.db.insert(itemPhotos).values(photo);
      await process(id, file, type);
      return id;
    };
    const shot = await toJpeg(await photograph(slab(345, 330, psaLabel('84512277'))));
    const photoId = await upload(itemId, new Uint8Array(shot), 'image/jpeg');
    const picture = server.files.get(photoKeys(photoId, 1).large)?.body;
    if (picture === undefined) throw new Error('No studio picture');

    const stolen = await thief.list({ certNumber: '11111111' });
    await upload(stolen, new Uint8Array(picture), 'image/webp');
    const CASE = { itemId: stolen, reason: 'photo_of_other', about: thief.ownerId, other: itemId };
    await find();
    expect(await found()).toEqual([CASE]);
    await find();
    expect(await found()).toEqual([CASE]);
  });

  it('is found too when the seller has left the number out', async () => {
    const [victim, thief, honest] = [await addSeller(), await addSeller(), await addSeller()];
    const other = await victim.list({ certNumber: '84512277' });
    const stolen = await thief.list({ certNumber: null });
    await addPhoto(stolen, [{}]);
    await addPhoto(await honest.list({ certNumber: null }), []);
    await find();
    expect(await found()).toEqual([
      { itemId: stolen, reason: 'photo_of_other', about: thief.ownerId, other },
    ]);
  });

  it('is found in a collection too, on both sides, and only while everybody sees it', async () => {
    const [collector, thief, hidden] = [await addSeller(), await addSeller(), await addSeller()];
    const isShown = { collectionShownAt: new Date() };
    for (const { ownerId } of [collector, thief]) {
      await inventory.db.update(users).set(isShown).where(eq(users.id, ownerId));
    }
    const kept = {
      visibility: 'private',
      firstListedAt: null,
      inCollectionSince: new Date(),
    } as const;
    // Somebody sells a card with the photo from a collection.
    const other = await collector.list(kept);
    const stolen = await thief.list({ certNumber: '11111111' });
    // Nobody can have copied the photo of this one, and an admin must not hear of it.
    await hidden.list({ ...kept, certNumber: '10000002' });
    await addPhoto(stolen, [{}, { number: '10000002' }]);
    // And somebody shows the photo of a card that is for sale as their own.
    const forSale = await hidden.list({ certNumber: '10000009' });
    const copied = await thief.list({ ...kept, certNumber: '22222222' });
    await addPhoto(copied, [{ number: '10000009' }]);
    // People forget to take out what they have sold.
    await collector.list({ ...kept, certNumber: '10000009' });
    await find();
    const CASE = { reason: 'photo_of_other', about: thief.ownerId };
    const all = await found();
    expect(all).toHaveLength(2);
    expect(all).toContainEqual({ ...CASE, itemId: stolen, other });
    // The one that is for sale comes first of the two with this number.
    expect(all).toContainEqual({ ...CASE, itemId: copied, other: forSale });
  });

  it('is found in every form in which a code can have it', async () => {
    const [victim, thief] = [await addSeller(), await addSeller()];
    const slabs = [
      { grader: 'PSA', certNumber: '84512277', read: { grader: 'PSA', number: '84512277' } },
      // A bar code has no name of a grader, and zeros in front.
      { grader: 'PSA', certNumber: '01234567', read: { grader: null, number: '0001234567' } },
      { grader: 'PSA', certNumber: '01234568', read: { grader: null, number: '1234568' } },
      { grader: 'PSA', certNumber: '123456789', read: { grader: null, number: '0123456789' } },
      { grader: 'BGS', certNumber: '0012345678', read: { grader: null, number: '12345678' } },
      { grader: 'CGC', certNumber: '4012345678', read: { grader: 'CGC', number: '4012345678' } },
      { grader: 'TAG', certNumber: 'Y1267951', read: { grader: null, number: 'Y1267951' } },
      { grader: 'SGC', certNumber: '1234567', read: { grader: null, number: '1234567' } },
      // We store the last three digits behind a hyphen, whether the code has one or not.
      { grader: 'SGC', certNumber: '1234567-890', read: { grader: null, number: '1234567-890' } },
      { grader: 'SGC', certNumber: '2234567-890', read: { grader: null, number: '2234567890' } },
    ] as const;
    const stolen = [];
    for (const [index, { grader, certNumber, read }] of slabs.entries()) {
      await victim.list({ grader, certNumber });
      // The name of the grader is only in a link. Without one it is that of the item.
      const itemId = await thief.list({
        grader: read.grader === 'CGC' ? 'PSA' : grader,
        certNumber: `9999999${index}`,
      });
      await addPhoto(itemId, [{ number: '55555555' }, read]);
      stolen.push(itemId);
    }
    await find();
    expect((await found()).map((one) => one.itemId).toSorted()).toEqual(stolen.toSorted());
  });

  it('is none when it is their own slab, a private one, or a photo that nobody sees', async () => {
    const [victim, other, locked] = [
      await addSeller(),
      await addSeller(),
      await addSeller('suspended'),
    ];
    await victim.list({ certNumber: '10000001' });
    await victim.list({ certNumber: '10000002', visibility: 'private' });
    await locked.list({ certNumber: '10000003' });
    // Their own number, also with zeros in front, and that of another slab of theirs.
    const own = await other.list({ certNumber: '20000001' });
    await other.list({ certNumber: '20000002' });
    await addPhoto(own, [
      { number: '20000001' },
      { number: '0020000001', grader: null },
      { number: '20000002' },
      { number: '10000002' },
      { number: '10000003' },
      { number: '10000001', grader: 'CGC' },
    ]);
    // Still being made, of a private item, and without any number.
    await addPhoto(await other.list({ certNumber: '20000003' }), [{ number: '10000001' }], 0);
    const hidden = await other.list({ certNumber: '20000004', visibility: 'private' });
    await addPhoto(hidden, [{ number: '10000001' }]);
    await addPhoto(await other.list({ certNumber: '20000005' }), []);
    await inventory.db
      .insert(itemPhotos)
      .values({ itemId: own, kind: 'other', status: 'ready', rendering: 1 });
    await find();
    expect(await found()).toEqual([]);
  });
});

describe('the alarm of the day', () => {
  const HOUR = 60 * 60_000;
  const ago = (hours: number) => new Date(Date.now() - hours * HOUR - 60_000);

  it('says how much waits for an admin, in numbers only, and nothing when nothing does', async () => {
    await find(MORNING);
    expect(reportError).not.toHaveBeenCalled();
    const [one, two] = [await addSeller(), await addSeller()];
    const about = {
      subject: 'person',
      subjectId: one.ownerId,
      reportedUserId: one.ownerId,
    } as const;
    const note = 'a private note';
    await inventory.db.insert(reports).values([
      { ...about, reporterId: two.ownerId, reason: 'scam', note, createdAt: ago(30) },
      { ...about, reporterId: one.ownerId, reason: 'scam', note, createdAt: ago(5) },
      {
        ...about,
        reporterId: two.ownerId,
        reason: 'scam',
        createdAt: ago(90),
        closedAt: new Date(),
        decision: 'none',
      },
    ]);
    const words = { kind: 'warning', reason: 'scam', note, madeBy: two.ownerId } as const;
    const answer = { status: 'answered', answer: note } as const;
    await inventory.db.insert(notices).values([
      { ...words, userId: one.ownerId, ...answer, answeredAt: ago(2) },
      { ...words, userId: one.ownerId },
    ]);
    await find(NOON);
    expect(reportError).not.toHaveBeenCalled();
    await find(MORNING);
    expect(reportError).toHaveBeenCalledOnce();
    const alarm = reportError.mock.calls[0]?.[0];
    expect(alarm).toMatchObject({ name: 'AdminAlarm', code: 'reports.1-answers.1-oldestHours.30' });
    expect(JSON.stringify(reportError.mock.calls) + String(alarm)).not.toContain(note);

    await inventory.db.update(reports).set({ closedAt: new Date(), decision: 'none' });
    await inventory.db.delete(notices).where(eq(notices.status, 'sent'));
    await find(MORNING);
    expect(reportError.mock.lastCall?.[0]).toMatchObject({ code: 'answers.1-oldestHours.2' });
  });
});

describe('an admin who does very much in an hour', () => {
  const { adminActionsPerHour: ACTIONS, suspensionsPerHour: SUSPENSIONS } =
    businessConfig.moderation;
  async function addAdmin(isAdmin = true) {
    const { ownerId } = await addSeller();
    // Only a person at the database makes an admin.
    await inventory.database.query('update app.users set is_admin = $1 where id = $2', [
      isAdmin,
      ownerId,
    ]);
    return ownerId;
  }
  type Row = Partial<typeof auditLog.$inferInsert>;
  const DECISION: Row = { action: 'report.decided', entity: 'report' };
  const SUSPENSION: Row = {
    action: 'user.status_changed',
    entity: 'user',
    after: { status: 'suspended' },
  };
  /** So many transactions with these rows, one after the other in the minutes from the first number to the second. */
  const act = async (
    actorId: string,
    count: number,
    rows: Row[] = [DECISION],
    [from, to] = [50, 1],
  ) => {
    const steps = Array.from({ length: count }, (_, index) => {
      const at = new Date(Date.now() - (from - ((from - to) * index) / count) * 60_000);
      return rows.map((row) => ({
        actorId,
        action: '',
        entity: '',
        entityId: randomUUID(),
        ...row,
        createdAt: at,
        updatedAt: at,
      }));
    });
    await inventory.db.insert(auditLog).values(steps.flat());
  };
  const codes = async () => {
    reportError.mockClear();
    await find();
    return reportError.mock.calls.map(([error]) => (error as { code: string }).code).toSorted();
  };

  it('is an alarm with a number and without a name', async () => {
    const admin = await addAdmin();
    await act(admin, ACTIONS);
    expect(await codes()).toEqual([]);
    await act(admin, 1);
    expect(await codes()).toEqual([`adminActions.${ACTIONS + 1}`]);
    const [[alarm, context] = []] = reportError.mock.calls as unknown[][];
    expect(alarm).toMatchObject({ name: 'AdminAlarm' });
    expect(context).toEqual({ queue: 'reports.find' });
    expect(JSON.stringify([alarm, context]) + String(alarm)).not.toContain(admin);
  });

  it('is one sooner when they suspend people', async () => {
    const admin = await addAdmin();
    await act(admin, SUSPENSIONS, [SUSPENSION]);
    await act(admin, 20, [{ ...SUSPENSION, after: { status: 'active' } }]);
    expect(await codes()).toEqual([]);
    await act(admin, 1, [SUSPENSION]);
    expect(await codes()).toEqual([`suspensions.${SUSPENSIONS + 1}`]);
    await act(admin, ACTIONS);
    expect(await codes()).toEqual([
      `adminActions.${ACTIONS + SUSPENSIONS + 21}`,
      `suspensions.${SUSPENSIONS + 1}`,
    ]);
  });

  it('counts for each admin, and one time for all that belongs to one action', async () => {
    const [one, two, person] = [await addAdmin(), await addAdmin(), await addAdmin(false)];
    await act(one, ACTIONS, [DECISION, DECISION, { action: 'notice.sent', entity: 'notice' }]);
    await act(two, ACTIONS);
    await act(person, ACTIONS * 2);
    expect(await codes()).toEqual([]);
  });

  it('counts two that begin in the same microsecond as two', async () => {
    const admin = await addAdmin();
    await act(admin, ACTIONS - 1);
    const at = { createdAt: new Date(), updatedAt: new Date() };
    const row = { actorId: admin, action: 'report.decided', entity: 'report', ...at } as const;
    for (const entityId of [randomUUID(), randomUUID()]) {
      const isOne = [row, { ...row, action: 'notice.sent', entity: 'notice' as const }];
      await inventory.db.insert(auditLog).values(isOne.map((one) => ({ ...one, entityId })));
    }
    expect(await codes()).toEqual([`adminActions.${ACTIONS + 1}`]);
  });

  it('does not count looking, and not what they buy and sell themselves', async () => {
    const admin = await addAdmin();
    await act(admin, ACTIONS);
    for (const row of [
      { action: 'report.read', entity: 'report' },
      { action: 'dispute.read', entity: 'dispute' },
      { action: 'thread.read', entity: 'thread' },
      { action: 'item.visibility_changed', entity: 'item' },
      { action: 'sale.created', entity: 'sale' },
      { action: 'offer.created', entity: 'offer' },
    ]) {
      await act(admin, ACTIONS, [row]);
    }
    expect(await codes()).toEqual([]);
  });

  it('is also found when this job runs in the middle of it, and not a second time', async () => {
    const [half, old] = [await addAdmin(), await addAdmin()];
    await act(half, ACTIONS + 1, [DECISION], [80, 40]);
    expect(await codes()).toEqual([`adminActions.${ACTIONS + 1}`]);
    await act(old, ACTIONS + 1, [DECISION], [100, 61]); // the job before has said so
    await act(old, 1, [DECISION], [10, 1]);
    expect(await codes()).toHaveLength(1);
  });
});
