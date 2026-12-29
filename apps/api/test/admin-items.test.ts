import { auditLog, cards, type items, notices } from '@app/db';
import { photoKeys } from '@app/domain';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { type Person, startTestApi, type TestApi } from './test-api.ts';
import { codeOf, dealTools } from './test-deals.ts';

let api: TestApi;
let admin: Person;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
  admin = await api.addPerson({}, { isAdmin: true });
});
afterAll(() => api.close());

type Body = Record<string, unknown>;
const WORDS = { reason: 'fake', note: 'The label is not real' };
const SLAB = { grader: 'PSA', certNumber: '84512277', grade: '9' } as const;
const NO_SLAB = { grader: null, certNumber: null, grade: null };
async function send(
  who: Person,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  path: string,
  body?: Body,
) {
  const response = await api.call(who, method, `/v1${path}`, body);
  expect([method, path, codeOf(response)]).toEqual([method, path, String(response.statusCode)]);
  return response.json<Body & { id: string }>();
}
const look = (itemId: string) => send(admin, 'GET', `/admin/items/${itemId}`);
const remove = (itemId: string) => send(admin, 'POST', `/admin/items/${itemId}/removal`, WORDS);

async function addShop() {
  const owner = await api.addPerson();
  const sellerId = await api.addSeller(owner);
  const cardId = await api.addCard({ player: 'Zebedee Quokka' });
  /** With a photo that everyone can look at. */
  const addItem = async (values: Partial<typeof items.$inferInsert> = {}) => {
    const slab = { ...SLAB, cardId, serial: '7/99', priceCents: 77_700 };
    const itemId = await api.addItem(sellerId, { visibility: 'live', ...slab, ...values });
    return { itemId, photoId: await addPhoto(itemId) };
  };
  return { owner, sellerId, cardId, addItem };
}
async function addPhoto(itemId: string, kind: 'front' | 'other' = 'front'): Promise<string> {
  const photoId = await api.addPhoto(itemId, {
    kind,
    checks: {
      cornerState: 'unsure',
      foundCorners: null,
      warnings: [],
      measured: null,
      numbers: [
        {
          grader: null,
          number: SLAB.certNumber,
          format: 'code_128',
          place: 'label',
          times: 2,
        },
      ],
    },
  });
  const { large, thumbnail } = photoKeys(photoId, 1);
  for (const key of [large, thumbnail]) {
    const file = { body: Buffer.from('x'), contentType: 'image/webp', createdAt: new Date() };
    api.storage.files.set(key, file);
  }
  return photoId;
}
/** The owner makes something of it that nobody has seen. */
async function makeAnother(owner: Person, itemId: string): Promise<void> {
  const { version } = await send(owner, 'GET', `/items/${itemId}`);
  await send(owner, 'PATCH', `/items/${itemId}`, {
    version,
    card: { sport: 'golf', brand: 'Secret', year: '2020', setName: 'Secret', player: 'Secret' },
    slab: { grader: 'PSA', certNumber: '55555555', grade: '10' },
    serial: '5/55',
    priceCents: 55_555,
  });
}
/** Its number, price, serial, note and check. Written so that no random id or link has them by chance: one had 5555. */
const SECRET = /secret|5{8}|[:$]55,?555\b|555\.55|[" ]5\/55[" ]|differs/i;
const NOTHING = {
  title: null,
  card: null,
  sealedProduct: null,
  slab: null,
  serial: null,
  priceCents: null,
  flags: [],
  photos: [],
  sameCert: [],
};
const TITLE = '2024 Topps Chrome Zebedee Quokka #1 7/99, PSA 9';

describe('the page of an item for an admin', () => {
  it('has a price only where everyone sees one', async () => {
    const { addItem } = await addShop();
    for (const [visibility, priceCents] of [
      ['teaser', null],
      ['next_show', 77_700],
      ['live', 77_700],
    ] as const) {
      const { itemId } = await addItem({ visibility });
      expect(await look(itemId)).toMatchObject({ visibility, priceCents, title: TITLE });
      expect(await remove(itemId)).toMatchObject({ visibility: 'private', priceCents: null });
    }
  });

  it('says nothing of what is private now, also not in the list of reports or in a case', async () => {
    const [{ owner, addItem }, other, reporter] = [
      await addShop(),
      await addShop(),
      await api.addPerson(),
    ];
    const { itemId } = await addItem();
    const { itemId: twin } = await other.addItem();
    const { id } = await send(reporter, 'POST', '/reports', { itemId, reason: 'fake' });
    const lineOf = async () => {
      const page = await send(admin, 'GET', '/admin/reports?limit=100');
      return (page['cases'] as Body[]).find(({ reportId }) => reportId === id);
    };
    expect(await lineOf()).toMatchObject({ title: TITLE });
    expect(await look(itemId)).toMatchObject({ title: TITLE, sameCert: [{ id: twin }] });

    const { version } = await send(owner, 'GET', `/items/${itemId}`);
    await send(owner, 'PATCH', `/items/${itemId}`, { version, visibility: 'private' });
    expect(await look(itemId)).toMatchObject({ id: itemId, visibility: 'private', ...NOTHING });
    await makeAnother(owner, itemId);
    const { sameCert, ...now } = NOTHING;
    const [page, line, found] = [
      await look(itemId),
      await lineOf(),
      await send(admin, 'GET', `/admin/reports/${id}`),
    ];
    expect(page).toMatchObject({ earlierReports: 1, removal: null, ...NOTHING });
    expect(line).toMatchObject({ title: null });
    // What people saw is in the report.
    expect(found).toMatchObject({
      reports: [{ listing: { card: { player: 'Zebedee Quokka' }, slab: SLAB } }],
      now: { visibility: 'private', ...now },
      sameCert,
    });
    expect(JSON.stringify([page, line, found['now']])).not.toMatch(SECRET);

    // Taking it down does not show it either.
    const removed = await remove(itemId);
    expect(removed).toMatchObject({ ...NOTHING, removal: { reason: 'fake' } });
    expect(await lineOf()).toMatchObject({ title: null });
  });

  it('shows an item that is taken down as it was then, whatever its owner makes of it', async () => {
    const { owner, cardId, addItem } = await addShop();
    const { itemId, photoId } = await addItem();
    const reporter = await api.addPerson();
    await send(reporter, 'POST', '/reports', { itemId, reason: 'fake' });
    const removed = await remove(itemId);
    expect(removed).toMatchObject({
      title: TITLE,
      card: { id: cardId },
      slab: SLAB,
      serial: '7/99',
      photos: [{ id: photoId, certCheck: 'match' }],
      flags: [],
    });
    await makeAnother(owner, itemId);
    await addPhoto(itemId, 'other');
    const page = await look(itemId);
    const links = expect.any(Array) as unknown[]; // new ones each time
    expect(page).toEqual({ ...removed, photos: links });
    expect(page).toMatchObject({ photos: [{ id: photoId, certCheck: null }] }); // it was about the slab of then
    expect(JSON.stringify(page)).not.toMatch(SECRET);
    const { cases } = await send(admin, 'GET', '/admin/reports?limit=100');
    expect(JSON.stringify(cases)).not.toMatch(SECRET);

    // Once it is back it is a private item like any other.
    await send(admin, 'DELETE', `/admin/items/${itemId}/removal`, { note: 'Sorry' });
    expect(await look(itemId)).toMatchObject({ removal: null, ...NOTHING });
  });

  it('knows a card without a number again, whose name has no lonely "#"', async () => {
    const owner = await api.addPerson();
    await api.addSeller(owner);
    const names = {
      brand: 'Upper Deck',
      year: '2002',
      setName: 'Golf',
      player: 'Annika Sorenstam',
    };
    const card = { sport: 'golf', ...names, cardNumber: '' };
    const { id: itemId } = await send(owner, 'POST', '/items', { card, ships: false });
    await send(owner, 'PATCH', `/items/${itemId}`, { version: 1, visibility: 'live' });
    const seen = { title: '2002 Upper Deck Golf Annika Sorenstam', card: names };
    expect(await look(itemId)).toMatchObject(seen);
    // What it was then is kept, and it is compared with the card.
    expect(await remove(itemId)).toMatchObject({ ...seen, visibility: 'private' });
  });

  it('still knows the card of an item that was taken down before names had a new order', async () => {
    const { cardId, addItem } = await addShop();
    const { itemId } = await addItem();
    await remove(itemId);
    // As it was written then: the old order in the notice, and no more than the parts of the slab in the history.
    const about = '2024 Topps Chrome #1 Zebedee Quokka (base) 7/99 PSA 9';
    await api.db.update(notices).set({ about }).where(eq(notices.itemId, itemId));
    const isIt = and(eq(auditLog.entityId, itemId), eq(auditLog.action, 'item.removed'));
    const [removal] = await api.db.select().from(auditLog).where(isIt);
    if (removal === undefined) throw new Error('Nothing says that it was taken down');
    const { actorId, action, entity, entityId, before, after } = removal;
    const { description, ...then } = after ?? {};
    expect(description).toBe(about); // the same words, so what comes next is really how it was before
    const entry = { actorId, action, entity, entityId, before, after: then };
    await api.db.insert(auditLog).values(entry);
    expect(await look(itemId)).toMatchObject({ title: about, card: { id: cardId }, slab: SLAB });
    await api.db.update(cards).set({ parallel: 'Gold' }).where(eq(cards.id, cardId));
    expect(await look(itemId)).toMatchObject({ title: about, card: null });
  });

  it('never takes a parallel for the base card that was taken down, and a rookie stays the same card', async () => {
    const { addItem } = await addShop();
    // Without a number, a serial or a slab the name of the one is how that of the other begins.
    const cardId = await api.addCard({ player: 'Zebedee Quokka', cardNumber: '' });
    const { itemId } = await addItem({ ...NO_SLAB, cardId, serial: null });
    const title = '2024 Topps Chrome Zebedee Quokka';
    expect(await remove(itemId)).toMatchObject({ title, card: { id: cardId } });
    await api.db.update(cards).set({ isRookie: true }).where(eq(cards.id, cardId));
    expect(await look(itemId)).toMatchObject({ title, card: { id: cardId } });
    await api.db.update(cards).set({ parallel: 'Gold' }).where(eq(cards.id, cardId));
    expect(await look(itemId)).toMatchObject({ title, card: null });
  });

  it('does not show the text of a card or a box that only its seller has corrected since', async () => {
    const owner = await api.addPerson();
    await api.addSeller(owner);
    const card = { sport: 'golf', brand: 'Upper Deck', year: '2001', setName: 'Golf' };
    const box = { sport: 'golf', brand: 'Upper Deck', year: '2001', boxType: 'hobby_box' };
    for (const [typed, corrected, title] of [
      [
        { card: { ...card, cardNumber: '1', player: 'Tiger Woods' } },
        { card: { ...card, cardNumber: '1', player: 'Secret' } },
        '2001 Upper Deck Golf Tiger Woods #1',
      ],
      [
        { sealedProduct: { ...box, name: 'Golf' } }, // without a barcode
        { sealedProduct: { ...box, name: 'Secret' } },
        '2001 Upper Deck Golf (hobby_box)',
      ],
    ] as const) {
      const { id: itemId } = await send(owner, 'POST', '/items', { ...typed, ships: false });
      await send(owner, 'PATCH', `/items/${itemId}`, { version: 1, visibility: 'live' });
      const removed = await remove(itemId);
      const [what] = Object.keys(typed);
      expect(removed).toMatchObject({ title, [what ?? '']: { brand: 'Upper Deck' } });
      await send(owner, 'PATCH', `/items/${itemId}`, { version: 3, ...corrected });
      const page = await look(itemId);
      expect(page).toMatchObject({ title, [what ?? '']: null });
      expect(JSON.stringify(page)).not.toMatch(SECRET);
    }
  });
});

it('finds everything by an id in capitals too', async () => {
  const deals = dealTools(api);
  const deal = await deals.addDisputed({ status: 'admin' });
  const { owner, addItem } = await addShop();
  const { itemId } = await addItem();
  const reporter = await api.addPerson();
  const big = (id: string) => id.toUpperCase();

  const follow = await send(reporter, 'POST', '/follows', { itemId: big(itemId) });
  expect(follow).toMatchObject({ itemId });
  const started = await api.call(reporter, 'POST', '/v1/threads', { itemId, body: 'Hello' });
  const { message } = started.json<{ message: { id: string } }>();
  const reported = [
    await send(reporter, 'POST', '/reports', { itemId: big(itemId), reason: 'fake' }),
    await send(owner, 'POST', '/reports', { messageId: big(message.id), reason: 'abuse' }),
  ].map(({ id }) => id);
  const [ofItem = '', ofMessage = ''] = reported;
  await send(admin, 'GET', `/admin/reports/${big(ofMessage)}/conversation`);
  expect(await send(admin, 'GET', `/admin/reports/${big(ofItem)}`)).toMatchObject({
    now: { title: TITLE },
  });

  expect(await look(big(itemId))).toMatchObject({ title: TITLE });
  expect(await remove(big(itemId))).toMatchObject({ title: TITLE, visibility: 'private' });
  const [notice] = await api.db.select().from(notices).where(eq(notices.userId, owner.id));
  const noticeId = big(notice?.id ?? '');
  await send(owner, 'POST', `/me/notices/${noticeId}/answer`, { text: 'It is real' });
  const keep = { decision: 'keep', note: 'It is not' };
  await send(admin, 'POST', `/admin/notices/${noticeId}/decision`, keep);
  await send(admin, 'DELETE', `/admin/items/${big(itemId)}/removal`, { note: 'It is real' });
  await send(admin, 'POST', `/admin/reports/${big(ofItem)}/decision`, {
    reportIds: [big(ofItem)],
    decision: 'none',
  });

  await send(admin, 'GET', `/admin/disputes/${big(deal.disputeId)}`);
  const decision = { decision: 'refund', note: 'It is fake' };
  await send(admin, 'POST', `/admin/disputes/${big(deal.disputeId)}/decision`, decision);
  expect(api.reportError).not.toHaveBeenCalled();
});
