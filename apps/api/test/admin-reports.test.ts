import { randomUUID } from 'node:crypto';

import { businessConfig } from '@app/config';
import { auditLog, items, notices, ratings, reports, users } from '@app/db';
import { photoKeys } from '@app/domain';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';

import { MOST_REPORTS } from '../src/admin-reports.ts';
import { type Person, startTestApi, type TestApi } from './test-api.ts';
import { codeOf, dealTools, errorOf, times } from './test-deals.ts';

let api: TestApi;
let deals: ReturnType<typeof dealTools>;
let admin: Person;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'), { connections: 12 });
  deals = dealTools(api);
  admin = await api.addPerson({}, { isAdmin: true });
});
beforeEach(async () => {
  await api.db.delete(reports);
});
afterAll(() => api.close());

const WORDS = { reason: 'scam', note: 'Please do not do this again' };
const report = async (who: Person, body: Record<string, unknown>) => {
  const response = await api.call(who, 'POST', '/v1/reports', { reason: 'scam', ...body });
  return response.json<{ id: string }>().id;
};
const get = (path: string, who = admin) => api.call(who, 'GET', `/v1/admin/reports${path}`);
const decide = (reportIds: string[], body: Record<string, unknown>, who = admin) =>
  api.call(who, 'POST', `/v1/admin/reports/${reportIds[0]}/decision`, { reportIds, ...body });

interface CaseLine {
  reportId: string;
  subject: string;
  reasons: string[];
  people: number;
  foundByUs: boolean;
  about: { handle: string };
  title: string | null;
  isYours: boolean;
}
interface CaseBody {
  reports: { id: string; decision: string | null }[];
  now: Record<string, unknown> | null;
  sameCert: { id: string }[];
  decisions: string[];
}
const caseOf = async (reportId: string) => (await get(`/${reportId}`)).json<CaseBody>();
const statusOf = async (person: Person) =>
  (await api.db.select().from(users).where(eq(users.id, person.id)))[0]?.status;
const noticesOf = async (person: Person) =>
  (await api.db.select().from(notices).where(eq(notices.userId, person.id))).map(
    ({ kind, status }) => `${kind} ${status}`,
  );

/** A shop with staff, a live item, a conversation about it with a message of each side, and a rating. */
async function createScene() {
  const deal = await deals.addDeal('completed');
  const { owner, staff, buyer, sellerId, saleId } = deal;
  const itemId = await api.addItem(sellerId, { visibility: 'live', priceCents: 5_000 });
  const started = await api.call(buyer, 'POST', '/v1/threads', { itemId, body: 'Hello' });
  const { thread, message } = started.json<{ thread: { id: string }; message: { id: string } }>();
  const write = async (who: Person, body: string) => {
    const response = await api.call(who, 'POST', `/v1/threads/${thread.id}/messages`, { body });
    return response.json<{ id: string }>().id;
  };
  const messageId = await write(staff, 'Go away');
  await deals.post(owner, `/sales/${saleId}/rating`, { stars: 5 });
  await deals.post(buyer, `/sales/${saleId}/rating`, { stars: 1, comment: 'A crook' });
  const isTheirs = and(eq(ratings.saleId, saleId), eq(ratings.side, 'buyer'));
  const [rating] = await api.db.select().from(ratings).where(isTheirs);
  const reporter = await api.addPerson({}, { displayName: 'Rita Reporter' });
  const ratingId = rating?.id ?? '';
  return {
    ...deal,
    itemId,
    threadId: thread.id,
    write,
    messageId,
    first: message.id,
    ratingId,
    reporter,
  };
}

describe('the list of reports', () => {
  it('has one line for each thing, the oldest first, and nothing private', async () => {
    const { owner, staff, buyer, itemId, messageId, ratingId, reporter } = await createScene();
    const other = await api.addPerson();
    const ids = [
      await report(buyer, { messageId, note: 'a private note' }),
      await report(reporter, { itemId, reason: 'fake' }),
      await report(reporter, { ratingId, reason: 'abuse' }),
      await report(other, { itemId, reason: 'gone', note: 'a private note' }),
      await report(buyer, { itemId, reason: 'fake' }),
      await report(reporter, { handle: buyer.handle, reason: 'impersonation' }),
    ];
    const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute));
    for (const [index, id] of ids.entries()) {
      // The rating and the person at the same moment, so that the id decides.
      const createdAt = at(index === 5 ? 2 : index);
      await api.db.update(reports).set({ createdAt }).where(eq(reports.id, id));
    }
    const found: CaseLine[] = [];
    const texts: string[] = [];
    for (let after = ''; ;) {
      const response = await get(`?limit=1${after}`);
      expect([response.statusCode, response.headers['cache-control']]).toEqual([200, 'no-store']);
      const page = response.json<{ cases: CaseLine[]; next: string | null }>();
      texts.push(response.body);
      found.push(...page.cases);
      if (page.next === null) break;
      after = `&after=${page.next}`;
    }
    const [message, item, rating, , , person] = ids;
    expect(found.map(({ reportId }) => reportId)).toEqual([
      message,
      item,
      ...[rating, person].toSorted((a = '', b = '') => (a < b ? -1 : 1)),
    ]);
    const since = at(1).toISOString();
    expect(found[1]).toEqual({
      reportId: item,
      subject: 'item',
      reasons: ['fake', 'gone'],
      people: 3,
      foundByUs: false,
      since,
      about: { handle: owner.handle, displayName: 'The Shop', status: 'active' },
      title: '2024 Topps Chrome #1 Shohei Ohtani (base)',
      isYours: false,
    });
    expect(found[0]).toMatchObject({ subject: 'message', about: { handle: staff.handle } });
    expect(found.find(({ subject }) => subject === 'rating')).toMatchObject({
      about: { handle: buyer.handle },
      title: null,
    });
    for (const secret of ['a private note', 'Go away', 'A crook', reporter.handle, 'Rita']) {
      expect(texts.join()).not.toContain(secret);
    }
    // The next page begins after a case that was decided meanwhile.
    const first = (await get('?limit=1')).json<{ next: string }>();
    await decide([first.next], { decision: 'none' });
    const second = (await get(`?limit=1&after=${first.next}`)).json<{ cases: CaseLine[] }>();
    expect(second.cases[0]?.reportId).toBe(item);
  });

  it('shows an admin that a case is their own, and not what it is about', async () => {
    const { itemId, staff, reporter } = await createScene();
    const id = await report(reporter, { itemId, reason: 'fake' });
    await api.asOwner.update(users).set({ isAdmin: true }).where(eq(users.id, staff.id));
    const { cases } = (await get('', staff)).json<{ cases: CaseLine[] }>();
    expect(cases).toMatchObject([{ reportId: id, isYours: true, reasons: [] }]);
    const overview = await api.call(staff, 'GET', '/v1/admin/overview');
    expect(overview.json()).toMatchObject({ waiting: { reports: { count: 1 } } });
  });
});

describe('a case', () => {
  it('has all reports about one thing, with what was seen, and it is written down who looked', async () => {
    const { owner, itemId, reporter, buyer } = await createScene();
    // Two were right before, one was not, and one is still open.
    for (const decision of ['none', 'warned', 'suspended', null] as const) {
      await api.db.insert(reports).values({
        reporterId: reporter.id,
        subject: 'person',
        subjectId: randomUUID(),
        reportedUserId: buyer.id,
        reason: 'other',
        decision,
        closedAt: decision === null ? null : new Date(),
      });
    }
    const id = await report(reporter, { itemId, reason: 'fake', note: 'The label is wrong' });
    await api.db
      .update(items)
      .set({ priceCents: 1, costCents: 7_654_321 })
      .where(eq(items.id, itemId));
    const second = await report(buyer, { itemId, reason: 'wrong_card' });
    const response = await get(`/${id}`);
    expect(response.headers['cache-control']).toBe('no-store');
    const body = response.json<CaseBody>();
    expect(body).toMatchObject({
      subject: 'item',
      about: { handle: owner.handle },
      reports: [
        {
          id,
          reason: 'fake',
          note: 'The label is wrong',
          listing: { id: itemId, price: { cents: 5_000 } },
          reporter: {
            handle: reporter.handle,
            displayName: 'Rita Reporter',
            decided: 3,
            upheld: 2,
          },
          decision: null,
          decidedAt: null,
        },
        { id: second, listing: { price: { cents: 1 } }, reporter: { decided: 0, upheld: 0 } },
      ],
      now: { subject: 'item', id: itemId, priceCents: 1, visibility: 'live', earlierReports: 2 },
      sameCert: [],
      decisions: ['none', 'remove', 'warn', 'suspend'],
    });
    for (const secret of ['7654321', owner.email, owner.phone, reporter.email]) {
      expect(response.body).not.toContain(secret);
    }
    const isLook = and(eq(auditLog.action, 'report.read'), eq(auditLog.entityId, id));
    expect(await api.db.select().from(auditLog).where(isLook)).toMatchObject([
      { actorId: admin.id, entity: 'report', before: null, after: null },
    ]);
    expect(codeOf(await get(`/${randomUUID()}`))).toBe('404 not_found');
  });

  it('shows the thing as it is now, whatever it is', async () => {
    const { buyer, owner, itemId, messageId, ratingId, reporter } = await createScene();
    const ids = {
      message: await report(buyer, { messageId }),
      rating: await report(reporter, { ratingId, reason: 'abuse' }),
      person: await report(reporter, { handle: buyer.handle }),
      item: await report(reporter, { itemId }),
    };
    expect(await caseOf(ids.message)).toMatchObject({
      now: { subject: 'message', from: 'seller', body: 'Go away' },
      decisions: ['none', 'warn', 'suspend'],
    });
    const rating = await caseOf(ids.rating);
    expect(rating).toMatchObject({
      reports: [{ listing: { stars: 1, comment: 'A crook' } }],
      now: { subject: 'rating', stars: 1, about: { handle: owner.handle } },
      decisions: ['none', 'remove', 'warn', 'suspend'],
    });
    await api.db.update(users).set({ displayName: 'New Name' }).where(eq(users.id, buyer.id));
    expect(await caseOf(ids.person)).toMatchObject({
      reports: [{ listing: { handle: buyer.handle, displayName: 'The Buyer' } }],
      now: { subject: 'person', displayName: 'New Name', status: 'active' },
      decisions: ['none', 'warn', 'suspend'],
    });
    expect(codeOf(await api.call(owner, 'DELETE', `/v1/items/${itemId}`))).toBe('204');
    expect(await caseOf(ids.item)).toMatchObject({
      reports: [{ listing: { id: itemId } }],
      now: null,
      decisions: ['none', 'warn', 'suspend'],
    });
    const gone = await decide([ids.item], { decision: 'remove', ...WORDS });
    expect(codeOf(gone)).toBe('409 not_removable');
  });

  it('names what others sell with the same certificate, and never a private item', async () => {
    const [mine, others] = [await createScene(), await createScene()];
    const slab = { grader: 'PSA', certNumber: '84512277', grade: '9' } as const;
    const live = { ...slab, visibility: 'live' } as const;
    const itemId = await api.addItem(mine.sellerId, live);
    const same = await api.addItem(others.sellerId, live);
    const seen = await api.addItem(others.sellerId, { ...live, certNumber: '11111111' });
    await api.addItem(others.sellerId, slab);
    await api.addItem(others.sellerId, { ...live, saleState: 'completed' });
    // Read in a bar code, with zeros in front and without the name of the grader.
    const found = { grader: null, number: '0011111111', times: 2 } as const;
    const photoId = await api.addPhoto(itemId, {
      originalType: 'image/jpeg',
      checks: {
        cornerState: 'unsure',
        foundCorners: null,
        warnings: [],
        measured: null,
        numbers: [{ ...found, format: 'code_128', place: 'photo' }],
      },
    });
    const { large, thumbnail, original } = photoKeys(photoId, 1);
    for (const key of [large, thumbnail, original]) {
      const file = { body: Buffer.from('x'), contentType: 'image/webp', createdAt: new Date() };
      api.storage.files.set(key, file);
    }
    const id = await report(mine.reporter, { itemId, reason: 'fake' });
    const body = await caseOf(id);
    expect(body.sameCert.map((one) => one.id).toSorted()).toEqual([same, seen].toSorted());
    expect(body.now).toMatchObject({ slab, photos: [{ kind: 'front' }], flags: [] });
    expect(JSON.stringify(body.now)).not.toContain('original');
  });
});

describe('a decision', () => {
  const SUBJECTS = ['item', 'message', 'person', 'rating'] as const;
  const RESULTS = {
    none: 'none',
    remove: 'removed',
    warn: 'warned',
    suspend: 'suspended',
  } as const;
  type Decision = keyof typeof RESULTS;
  /** A report about each kind of thing, and whom it is about. */
  async function reportOne(subject: (typeof SUBJECTS)[number]) {
    const scene = await createScene();
    const { owner, staff, buyer, itemId, messageId, ratingId, reporter } = scene;
    const [who, about, target] = {
      item: [reporter, owner, { itemId }] as const,
      message: [buyer, staff, { messageId }] as const,
      person: [reporter, owner, { handle: owner.handle }] as const,
      rating: [reporter, buyer, { ratingId }] as const,
    }[subject];
    return { ...scene, about, id: await report(who, target), again: () => report(who, target) };
  }
  const rows = async () => [
    await api.db.select().from(notices),
    await api.db.select().from(reports),
  ];

  it.each(
    SUBJECTS.flatMap((subject) =>
      (['none', 'remove', 'warn', 'suspend'] as const)
        .filter((one) => one !== 'remove' || subject === 'item' || subject === 'rating')
        .map((decision) => [subject, decision] as const),
    ),
  )('about a reported %s: %s', async (subject, decision) => {
    const { about, itemId, id, owner } = await reportOne(subject);
    const body = decision === 'none' ? { decision } : { decision, ...WORDS };
    const response = await decide([id], body);
    expect([response.statusCode, response.headers['cache-control']]).toEqual([200, 'no-store']);
    expect(response.json()).toMatchObject({
      reports: [{ id, decision: RESULTS[decision], decidedAt: expect.any(String) as string }],
      decisions: [],
    });
    const told: Record<Decision, string[]> = {
      none: [],
      remove: [subject === 'item' ? 'item_removed sent' : 'rating_removed sent'],
      warn: ['warning sent'],
      suspend: ['suspended sent'],
    };
    expect(await noticesOf(about)).toEqual(told[decision]);
    expect(await statusOf(about)).toBe(decision === 'suspend' ? 'suspended' : 'active');
    const [saved] = await api.db.select().from(reports).where(eq(reports.id, id));
    const [notice] = await api.db.select().from(notices).where(eq(notices.userId, about.id));
    expect(saved).toMatchObject({ decidedBy: admin.id, noticeId: notice?.id ?? null });
    const page = await api.call(undefined, 'GET', `/v1/listings/${itemId}`);
    const isDown = subject === 'item' && decision === 'remove';
    const isActive = (await statusOf(owner)) === 'active';
    expect(page.statusCode).toBe(isActive && !isDown ? 200 : 404);
    expect(await listed()).toEqual([]);

    // The same again changes nothing. Another one, or one of another admin, is too late.
    const before = await rows();
    expect(codeOf(await decide([id], body))).toBe('200');
    const other = await api.addPerson({}, { isAdmin: true });
    expect(codeOf(await decide([id], body, other))).toBe('409 already_decided');
    const next = decision === 'warn' ? { decision: 'none' } : { decision: 'warn', ...WORDS };
    expect(codeOf(await decide([id], next))).toBe('409 already_decided');
    expect(await rows()).toEqual(before);
  });

  it.each(['message', 'person'] as const)('cannot take down a %s', async (subject) => {
    const { about, id, again } = await reportOne(subject);
    const before = await rows();
    expect(codeOf(await decide([id], { decision: 'remove', ...WORDS }))).toBe('409 not_removable');
    expect(await rows()).toEqual(before);
    expect(await noticesOf(about)).toEqual([]);
    // After a decision, the same person can report the same thing again.
    expect(await again()).toBe(id);
    await decide([id], { decision: 'none' });
    expect(await again()).not.toBe(id);
  });

  const listed = async () => (await get('')).json<{ cases: CaseLine[] }>().cases;

  it('closes only what the admin has seen: a report that comes in meanwhile stays open', async () => {
    const { itemId, buyer, reporter, owner } = await createScene();
    const seen = await report(reporter, { itemId, reason: 'fake' });
    const page = await caseOf(seen);
    const late = await report(buyer, { itemId, reason: 'stolen', note: 'It is mine' });
    const reportIds = page.reports.map(({ id }) => id);
    expect(codeOf(await decide(reportIds, { decision: 'none' }))).toBe('200');
    expect(await listed()).toMatchObject([{ reportId: late, reasons: ['stolen'], people: 1 }]);
    // One that is closed and one that is open: they have not seen the present case.
    expect(codeOf(await decide([seen, late], { decision: 'none' }))).toBe('409 already_decided');
    expect(codeOf(await decide([late], { decision: 'remove', ...WORDS }))).toBe('200');
    // Another report about what is down already closes without a second notice.
    await api.db.insert(reports).values({
      reporterId: (await api.addPerson()).id,
      subject: 'item',
      subjectId: itemId,
      reportedUserId: owner.id,
      reason: 'fake',
    });
    const [{ reportId } = { reportId: '' }] = await listed();
    expect(codeOf(await decide([reportId], { decision: 'remove', ...WORDS }))).toBe('200');
    expect(await noticesOf(owner)).toEqual(['item_removed sent']);
  });

  it('about someone who is suspended already closes the report and tells them nothing new', async () => {
    const { owner, reporter, buyer } = await createScene();
    const suspend = { decision: 'suspend', ...WORDS };
    await decide([await report(reporter, { handle: owner.handle })], suspend);
    const id = await report(buyer, { handle: owner.handle });
    expect((await caseOf(id)).decisions).toContain('suspend');
    const again = await decide([id], { ...suspend, note: 'Other words' });
    expect(again.json<CaseBody>().reports.at(-1)).toMatchObject({ id, decision: 'suspended' });
    expect(await noticesOf(owner)).toEqual(['suspended sent']);
    // This is how an admin says something more.
    const third = await report(reporter, { handle: owner.handle });
    await decide([third], { decision: 'warn', ...WORDS, note: 'Other words' });
    expect((await noticesOf(owner)).toSorted()).toEqual(['suspended sent', 'warning sent']);
  });

  it('can be about everything that a case shows, with one notice', async () => {
    const { buyer, reporter } = await createScene();
    const about = { subject: 'person', subjectId: buyer.id, reportedUserId: buyer.id } as const;
    const closed = { decision: 'none', closedAt: new Date() } as const;
    const people = await times(102, () => api.addPerson());
    const add = (values: Partial<typeof reports.$inferInsert>, who = people) =>
      api.db
        .insert(reports)
        .values(
          who.map(({ id }) => ({ ...about, reporterId: id, reason: 'scam' as const, ...values })),
        );
    await add({ ...closed, createdAt: new Date(0) }, [reporter]);
    await add({});
    const [{ reportId } = { reportId: '' }] = await listed();
    const page = await caseOf(reportId);
    // The one that is decided was first, and does not take the place of an open one.
    expect(page.reports.map(({ decision }) => decision)).toEqual([
      ...people.map(() => null),
      'none',
    ]);
    const open = page.reports.filter(({ decision }) => decision === null).map(({ id }) => id);
    expect(codeOf(await decide(open, { decision: 'warn', ...WORDS }))).toBe('200');
    expect(await listed()).toEqual([]);
    expect(await noticesOf(buyer)).toEqual(['warning sent']);
    const tooMany = Array.from({ length: MOST_REPORTS + 1 }, () => randomUUID());
    const refused = await decide(tooMany, { decision: 'none' });
    expect(errorOf(refused).details).toEqual([{ path: '/reportIds', issue: 'too_big' }]);
  });

  it('names reports about this one thing, and has words for the person', async () => {
    const { itemId, buyer, reporter } = await createScene();
    const [id, other] = [
      await report(reporter, { itemId }),
      await report(reporter, { handle: buyer.handle }),
    ];
    for (const reportIds of [[], [id, other], [id, randomUUID()], ['x']]) {
      const url = `/v1/admin/reports/${id}/decision`;
      const response = await api.call(admin, 'POST', url, { reportIds, decision: 'none' });
      expect([reportIds, codeOf(response)]).toEqual([reportIds, '400 invalid_request']);
    }
    for (const body of [
      {},
      { decision: 'maybe' },
      { decision: 'warn' },
      { decision: 'warn', reason: 'scam' },
      { decision: 'suspend', note: 'Why' },
      { decision: 'none', ...WORDS }, // nobody would read it
    ]) {
      expect([body, codeOf(await decide([id], body))]).toEqual([body, '400 invalid_request']);
    }
    // The same report twice, and in capitals, is one.
    expect(codeOf(await decide([id, id.toUpperCase()], { decision: 'none' }))).toBe('200');
  });

  it('is made once when two admins decide at the same moment', async () => {
    const other = await api.addPerson({}, { isAdmin: true });
    for (let round = 0; round < 20; round += 1) {
      const { itemId, owner, reporter, buyer } = await createScene();
      const ids = [await report(reporter, { itemId }), await report(buyer, { itemId })];
      const decision = ['remove', 'warn', 'suspend'][round % 3] ?? '';
      const both = await Promise.all([
        decide(ids, { decision, ...WORDS }),
        decide(ids.toReversed(), { decision, ...WORDS }, other),
      ]);
      expect(both.map(codeOf).toSorted()).toEqual(['200', '409 already_decided']);
      expect(await noticesOf(owner)).toHaveLength(1);
    }
    expect(api.reportError).not.toHaveBeenCalled();
  });
});

describe('the answer to a notice', () => {
  type List = { notices: { id: string }[] };
  /** The last notice of someone, once they have answered it. */
  async function contest(who: Person): Promise<string> {
    const list = await api.call(who, 'GET', '/v1/me/notices');
    const id = list.json<List>().notices[0]?.id ?? '';
    const text = 'I never did that';
    const answered = await api.call(who, 'POST', `/v1/me/notices/${id}/answer`, { text });
    // They do not learn that someone has reported them.
    for (const { body } of [list, answered]) expect(body).not.toContain('eport');
    return id;
  }
  const lineOf = async (noticeId: string, who: Person) => {
    const list = await api.call(who, 'GET', '/v1/admin/notices?limit=100');
    return list.json<List>().notices.find(({ id }) => id === noticeId);
  };

  it.each([
    ['message', 'warn', { body: 'Go away' }],
    ['message', 'suspend', { body: 'Go away' }],
    ['item', 'remove', { removal: { note: WORDS.note } }],
    ['rating', 'remove', { stars: 1, comment: 'A crook' }],
  ] as const)('leads to the closed case: a %s, %s', async (subject, decision, now) => {
    const { owner, staff, buyer, itemId, messageId, ratingId, reporter } = await createScene();
    const [who, target, about] = {
      message: [buyer, { messageId }, staff] as const,
      item: [reporter, { itemId }, owner] as const,
      rating: [reporter, { ratingId }, buyer] as const,
    }[subject];
    const id = await report(who, target);
    await decide([id], { decision, ...WORDS });
    const noticeId = await contest(about);
    const second = await api.addPerson({}, { isAdmin: true });
    expect(await lineOf(noticeId, second)).toMatchObject({
      reportId: id,
      answer: { text: 'I never did that' },
      rating: subject === 'rating' ? { id: ratingId, about: { handle: owner.handle } } : null,
    });
    expect((await get(`/${id}`, second)).json()).toMatchObject({ now: { subject, ...now } });
    // Whoever is a part of it only sees that there is one.
    await api.asOwner.update(users).set({ isAdmin: true }).where(eq(users.id, who.id));
    const nothing = { reportId: null, rating: null, note: null, answer: null };
    expect(await lineOf(noticeId, who)).toMatchObject({ isYours: true, ...nothing });
  });

  it('leads to the case that was decided first', async () => {
    const { owner, itemId, reporter } = await createScene();
    const suspend = { decision: 'suspend', ...WORDS };
    const older = await report(reporter, { itemId });
    const because = await report(reporter, { handle: owner.handle });
    await decide([because], suspend);
    await decide([older], suspend); // they are locked out already
    expect(await lineOf(await contest(owner), admin)).toMatchObject({ reportId: because });
  });

  it('leads to no case when an admin did it on their own, also once a report is closed with it', async () => {
    const { owner, buyer, itemId, first, ratingId, reporter } = await createScene();
    const words = { reason: 'fake', note: 'We have seen it ourselves' };
    const suspended = { ...words, status: 'suspended' };
    for (const [who, target, decision, method, path, body] of [
      [owner, { itemId }, 'remove', 'POST', `items/${itemId}/removal`, words],
      [buyer, { ratingId }, 'remove', 'POST', `ratings/${ratingId}/removal`, words],
      // A harmless message, which has nothing to do with it.
      [buyer, { messageId: first }, 'suspend', 'PATCH', `users/${buyer.handle}`, suspended],
    ] as const) {
      const id = await report('messageId' in target ? owner : reporter, target);
      await api.call(admin, method, `/v1/admin/${path}`, body);
      const noticeId = await contest(who);
      expect(codeOf(await decide([id], { decision, ...WORDS }))).toBe('200');
      const [closed] = await api.db.select().from(reports).where(eq(reports.id, id));
      expect(closed).toMatchObject({ noticeId });
      expect(await lineOf(noticeId, admin)).toMatchObject({ note: words.note, reportId: null });
    }
  });
});

describe('nobody decides about their own case', () => {
  it('whoever has reported it, is reported, works there or is one of the two sides', async () => {
    const { owner, staff, buyer, itemId, messageId, first, ratingId, reporter, sellerId } =
      await createScene();
    const colleague = await api.addPerson();
    await api.addStaff(sellerId, colleague);
    const people = [owner, staff, buyer, reporter, colleague];
    const cases: [string, Person[]][] = [
      [await report(reporter, { itemId }), [owner, staff, colleague, reporter]],
      [await report(buyer, { messageId }), [owner, staff, colleague, buyer]],
      [await report(owner, { messageId: first }), [owner, staff, colleague, buyer]],
      [await report(reporter, { handle: owner.handle }), [owner, staff, colleague, reporter]],
      [await report(reporter, { ratingId }), [owner, staff, colleague, buyer, reporter]],
    ];
    const ids = people.map(({ id }) => id);
    await api.asOwner.update(users).set({ isAdmin: true }).where(inArray(users.id, ids));
    // The staff of someone who is suspended have no membership any more, but they are not neutral.
    for (const status of ['active', 'suspended'] as const) {
      await api.db.update(users).set({ status }).where(eq(users.id, owner.id));
      for (const [id, parts] of cases) {
        for (const who of people.filter((one) => status === 'active' || one !== owner)) {
          const isPart = parts.includes(who);
          const outcomes = [
            codeOf(await get(`/${id}`, who)),
            codeOf(await get(`/${id}/conversation`, who)),
          ];
          expect([id, who.handle, outcomes[0]]).toEqual([
            id,
            who.handle,
            isPart ? '409 own_case' : '200',
          ]);
          if (!isPart) continue;
          expect(outcomes[1]).toBe('409 own_case');
          expect(codeOf(await decide([id], { decision: 'none' }, who))).toBe('409 own_case');
        }
      }
    }
    expect(await api.db.$count(reports, isNull(reports.closedAt))).toBe(cases.length);
  });

  it('nor whoever sells the slab that looks like the reported one', async () => {
    const [one, other] = [await createScene(), await createScene()];
    const otherItemId = await api.addItem(other.sellerId, { visibility: 'live' });
    const id = randomUUID();
    await api.db.insert(reports).values({
      id,
      subject: 'item',
      subjectId: one.itemId,
      reportedUserId: one.owner.id,
      reason: 'same_cert',
      listing: { otherItemId },
    });
    const members = [other.owner.id, other.staff.id];
    await api.asOwner.update(users).set({ isAdmin: true }).where(inArray(users.id, members));
    for (const who of [other.owner, other.staff]) {
      expect(codeOf(await get(`/${id}`, who))).toBe('409 own_case');
    }
    expect((await get(`/${id}`)).json()).toMatchObject({
      reports: [{ reporter: null, reason: 'same_cert', listing: { otherItemId } }],
    });
    expect((await get('')).json()).toMatchObject({ cases: [{ foundByUs: true, people: 0 }] });
  });

  it('also not about the answer to a notice that came from their report', async () => {
    const { itemId, owner, reporter } = await createScene();
    const id = await report(reporter, { itemId });
    await decide([id], { decision: 'warn', ...WORDS });
    const [notice] = await api.db.select().from(notices).where(eq(notices.userId, owner.id));
    await api.call(owner, 'POST', `/v1/me/notices/${notice?.id}/answer`, { text: 'No' });
    await api.asOwner.update(users).set({ isAdmin: true }).where(eq(users.id, reporter.id));
    const url = `/v1/admin/notices/${notice?.id}/decision`;
    const body = { decision: 'keep', note: 'Mine' };
    expect(codeOf(await api.call(reporter, 'POST', url, body))).toBe('409 own_case');
    expect(codeOf(await api.call(admin, 'POST', url, body))).toBe('200');
  });
});

describe('the conversation of a reported message', () => {
  it('ends with the last open report, and it is written down who has read it', async () => {
    const { owner, staff, buyer, threadId, write, first, messageId, itemId, reporter } =
      await createScene();
    const id = await report(buyer, { messageId });
    const read = async (query = '') => {
      const response = await get(`/${id}/conversation${query}`);
      expect([response.statusCode, response.headers['cache-control']]).toEqual([200, 'no-store']);
      return response.json<{ messages: { number: number; body: string }[]; isMore: boolean }>();
    };
    await write(buyer, 'A secret of tomorrow');
    expect(await read()).toEqual({
      about: '2024 Topps Chrome #1 Shohei Ohtani (base)',
      messages: [
        {
          number: 1,
          from: 'buyer',
          writer: { handle: buyer.handle, displayName: 'The Buyer' },
          body: 'Hello',
          sentAt: expect.any(String) as string,
        },
        expect.objectContaining({ number: 2, from: 'seller', body: 'Go away' }) as object,
      ],
      isMore: false,
    });
    expect(await read('?limit=1')).toMatchObject({ messages: [{ number: 2 }], isMore: true });
    expect(await read('?limit=1&before=2')).toMatchObject({
      messages: [{ number: 1 }],
      isMore: false,
    });
    // As far as the database can count.
    expect((await read('?before=2147483647')).messages).toHaveLength(2);
    for (const before of ['0', '2147483648', '99999999999999999999']) {
      const refused = await get(`/${id}/conversation?before=${before}`);
      expect(codeOf(refused)).toBe('400 invalid_request');
    }
    const isRead = and(eq(auditLog.action, 'thread.read'), eq(auditLog.entityId, threadId));
    expect(await api.db.select().from(auditLog).where(isRead)).toMatchObject(
      Array.from({ length: 4 }, () => ({ actorId: admin.id, after: { reportId: id } })),
    );
    // A second report about the same message lets them see up to there.
    expect(await report(owner, { messageId: first })).toBeDefined();
    await api.db.insert(reports).values({
      reporterId: reporter.id,
      subject: 'message',
      subjectId: messageId,
      reportedUserId: staff.id,
      reason: 'abuse',
    });
    expect((await read()).messages).toHaveLength(3);

    const aboutItem = await report(reporter, { itemId });
    expect(codeOf(await get(`/${aboutItem}/conversation`))).toBe('409 not_a_message');
    const { reports: all } = await caseOf(id);
    await decide(
      all.map((one) => one.id),
      { decision: 'none' },
    );
    expect(codeOf(await get(`/${id}/conversation`))).toBe('409 already_decided');
    // And an admin sees no conversation in any other way.
    const url = `/v1/threads/${threadId}/messages`;
    expect(codeOf(await api.call(admin, 'GET', url))).toBe('404 not_found');
  });
});

describe('a report', () => {
  const send = (who: Person, body: Record<string, unknown>) =>
    api.call(who, 'POST', '/v1/reports', { reason: 'abuse', ...body });

  it('can be about a rating that is about a seller, or about the reporter', async () => {
    const { owner, staff, buyer, saleId, ratingId, reporter } = await createScene();
    const isOfSeller = and(eq(ratings.saleId, saleId), eq(ratings.side, 'seller'));
    const [ofSeller] = await api.db.select().from(ratings).where(isOfSeller);
    const aboutBuyer = ofSeller?.id ?? '';
    for (const who of [reporter, owner, staff]) {
      expect(codeOf(await send(who, { ratingId }))).toBe('201');
    }
    expect(codeOf(await send(buyer, { ratingId }))).toBe('409 own_content');
    // What a seller says about a buyer is only on the page of that sale.
    expect(codeOf(await send(buyer, { ratingId: aboutBuyer }))).toBe('201');
    expect(codeOf(await send(reporter, { ratingId: aboutBuyer }))).toBe('404 not_found');
    const [saved] = await api.db.select().from(reports).where(eq(reports.subjectId, aboutBuyer));
    expect(saved).toMatchObject({ subject: 'rating', reportedUserId: owner.id });

    // Not one that nobody can see: not yet, not any more, or of a seller who is suspended.
    const stranger = await api.addPerson();
    const set = (values: Partial<typeof ratings.$inferInsert>) =>
      api.db.update(ratings).set(values).where(eq(ratings.id, ratingId));
    await set({ visibleAt: new Date(Date.now() + 60_000) });
    expect(codeOf(await send(stranger, { ratingId }))).toBe('404 not_found');
    await set({ visibleAt: new Date(), removedAt: new Date() });
    expect(codeOf(await send(stranger, { ratingId }))).toBe('404 not_found');
    await set({ removedAt: null });
    await deals.suspend(owner);
    expect(codeOf(await send(stranger, { ratingId }))).toBe('404 not_found');
    expect(codeOf(await send(stranger, { ratingId: randomUUID() }))).toBe('404 not_found');
  });

  it('has a reason that fits, and only one that a person can have', async () => {
    const { itemId, buyer, messageId, ratingId, owner } = await createScene();
    const refused = [
      { itemId, reason: 'impersonation' },
      { itemId, reason: 'same_cert' },
      { itemId, reason: 'photo_of_other' },
      { messageId, reason: 'gone' },
      { handle: owner.handle, reason: 'wrong_card' },
      { ratingId, reason: 'gone' },
      { ratingId, itemId },
    ];
    for (const body of refused) {
      expect([body, codeOf(await send(buyer, body))]).toEqual([body, '400 invalid_request']);
    }
    expect(codeOf(await send(buyer, { itemId, reason: 'gone' }))).toBe('201');
    expect(codeOf(await send(buyer, { handle: owner.handle, reason: 'impersonation' }))).toBe(
      '201',
    );
  });

  it('is refused when too many of one person are open, also when they come at once', async () => {
    const most = businessConfig.moderation.openReportsPerPerson;
    const reporter = await api.addPerson();
    const people = await times(most + 5, () => api.addPerson());
    const answers = await Promise.all(people.map(({ handle }) => send(reporter, { handle })));
    const isTheirs = eq(reports.reporterId, reporter.id);
    expect(answers.filter(({ statusCode }) => statusCode === 201)).toHaveLength(most);
    const refused = answers.filter(({ statusCode }) => statusCode !== 201);
    expect(new Set(refused.map(codeOf))).toEqual(new Set(['409 too_many_reports']));
    expect(await api.db.$count(reports, isTheirs)).toBe(most);
    // One that they have sent already is still there, and once one is decided there is room again.
    const [open] = await api.db.select().from(reports).where(isTheirs).limit(1);
    const known = people.find(({ id }) => id === open?.subjectId);
    expect(codeOf(await send(reporter, { handle: known?.handle }))).toBe('200');
    await decide([open?.id ?? ''], { decision: 'none' });
    expect(codeOf(await send(reporter, { handle: known?.handle }))).toBe('201');
  });
});
