import { businessConfig } from '@app/config';
import { auditLog, blocks, chargebacks, shipments, users } from '@app/db';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from 'vitest';

import { startTestApi, type TestApi } from './test-api.ts';
import { codeOf, dealTools, errorOf, NUMBER, type SaleBody } from './test-deals.ts';

const { windows, shipping } = businessConfig;
let api: TestApi;
let deals: ReturnType<typeof dealTools>;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
  deals = dealTools(api);
});
afterEach(() => {
  shipping.signatureFromCents = null;
});
afterAll(() => api.close());

const OTHER_NUMBER = '1Z410E7W0392751591';
const parcel = { carrier: 'ups', trackingNumber: NUMBER };
const other = { ...parcel, trackingNumber: OTHER_NUMBER };
const parcelsOf = (saleId: string) =>
  api.db.select().from(shipments).where(eq(shipments.saleId, saleId)).orderBy(shipments.createdAt);
const openCase = (saleId: string, isRefundable: boolean) =>
  api.db.insert(chargebacks).values({
    saleId,
    providerRef: `du_${saleId}`,
    status: 'open',
    isRefundable,
    amountCents: 10_000,
    reason: 'fraudulent',
  });

describe('sending a card', () => {
  it('is saved once, however often it is sent', async () => {
    const { staff, buyer, saleId } = await deals.addDeal('sold');
    const send = (body = {}) =>
      deals.post(staff, `/sales/${saleId}/shipment`, { ...parcel, ...body });
    const first = await send();
    expect([codeOf(first), first.headers['cache-control']]).toEqual(['201', 'no-store']);
    expect(first.json<SaleBody>()).toMatchObject({
      state: 'shipped',
      shipment: {
        carrier: 'ups',
        trackingNumber: NUMBER,
        deliveredAt: null,
        deliveredBy: null,
        signatureRequired: false,
        looksWrong: false,
      },
    });
    expect(await deals.stateOf(saleId)).toMatchObject({
      sale: 'shipped/paid',
      item: 'shipped',
      hoursLeft: windows.deliveryMinutes / 60,
    });
    const [rows, entries] = [await parcelsOf(saleId), await api.db.$count(auditLog)];
    // The same number, typed in another way.
    const again = await send({ trackingNumber: '1z 5r8 939 03 5756 7127' });
    expect(codeOf(again)).toBe('200');
    expect([await parcelsOf(saleId), await api.db.$count(auditLog)]).toEqual([rows, entries]);
    // The buyer can follow it, and is not told that a number looks wrong.
    const { shipment } = await deals.look(buyer, saleId);
    expect(shipment).toMatchObject({ trackingNumber: NUMBER, looksWrong: null });
    expect(shipment?.['trackingUrl']).toContain(NUMBER);
  });

  it('can be corrected on its way, and keeps the time of the first number', async () => {
    const { owner, buyer, saleId } = await deals.addDeal('sold');
    const send = (trackingNumber: string) =>
      deals.post(owner, `/sales/${saleId}/shipment`, { carrier: 'ups', trackingNumber });
    const mistyped = await send(NUMBER.replace('7127', '7128'));
    expect(mistyped.json<SaleBody>().shipment).toMatchObject({ looksWrong: true });
    expect(mistyped.json<SaleBody>().actions).toContain('correct_tracking');
    const { dueAt } = mistyped.json<SaleBody>();
    const corrected = await send(OTHER_NUMBER);
    expect(codeOf(corrected)).toBe('201');
    expect(corrected.json<SaleBody>()).toMatchObject({
      dueAt,
      shipment: { trackingNumber: OTHER_NUMBER, looksWrong: false },
    });
    const [first, second] = await parcelsOf(saleId);
    expect([first?.replacedAt !== null, second?.replacedAt]).toEqual([true, null]);
    expect(second?.shippedAt).toEqual(first?.shippedAt);

    // Not once it is there. Sending the same again is still fine.
    await deals.post(buyer, `/sales/${saleId}/received`);
    expect(codeOf(await send(NUMBER))).toBe('409 not_your_turn');
    expect(codeOf(await send(OTHER_NUMBER))).toBe('200');
  });

  it('can be corrected when the buyer says that nothing came', async () => {
    const WEEKS = 15 * 24 * 60;
    const lost = [
      await deals.addDeal('shipped', { shippedAgo: WEEKS }),
      // The clock has assumed it, but nobody has seen it.
      await deals.addDeal('delivered', { shippedAgo: WEEKS, deliveredBy: 'deadline' }),
    ];
    for (const { owner, buyer, saleId } of lost) {
      const nothing = { reason: 'not_received', note: 'No scan at all' };
      expect(codeOf(await deals.post(buyer, `/sales/${saleId}/dispute`, nothing))).toBe('201');
      const [before] = await parcelsOf(saleId);
      const { dueAt, actions } = await deals.look(owner, saleId);
      expect(actions).toContain('correct_tracking');
      const send = () => deals.post(owner, `/sales/${saleId}/shipment`, other);
      expect([codeOf(await send()), codeOf(await send())]).toEqual(['201', '200']);
      const { shipment, ...sale } = await deals.look(buyer, saleId);
      expect([shipment?.['trackingNumber'], sale.dueAt]).toEqual([OTHER_NUMBER, dueAt]);
      const { shippedAt, deliveredAt, deliveredBy } = (await parcelsOf(saleId))[1] ?? {};
      expect({ shippedAt, deliveredAt, deliveredBy }).toEqual({
        shippedAt: before?.shippedAt,
        deliveredAt: before?.deliveredAt,
        deliveredBy: before?.deliveredBy,
      });
    }
  });

  it('can also be corrected by a buyer who sent it back, when the seller contests that', async () => {
    const back = await deals.addDisputed({ status: 'returning', answer: 'return' });
    const { owner, buyer, saleId, disputeId } = back;
    const contest = { answer: 'contest', note: 'Nothing came' };
    expect(codeOf(await deals.post(owner, `/disputes/${disputeId}/answer`, contest))).toBe('200');
    expect((await deals.look(buyer, saleId)).actions).toContain('correct_tracking');
    expect(codeOf(await deals.post(buyer, `/sales/${saleId}/shipment`, other))).toBe('201');
    expect((await deals.look(buyer, saleId)).returnShipment).toMatchObject({
      trackingNumber: OTHER_NUMBER,
    });
    // The buyer has the first parcel, so its number is what it is.
    expect((await deals.look(owner, saleId)).actions).not.toContain('correct_tracking');
    expect(codeOf(await deals.post(owner, `/sales/${saleId}/shipment`, other))).toBe(
      '409 not_your_turn',
    );
  });

  it.each([
    ['reserved', '409 not_your_turn'],
    ['delivered', '409 not_your_turn'],
    ['completed', '409 sale_over'],
    ['refunded', '409 sale_over'],
    ['cancelled', '409 sale_over'],
  ] as const)('is not possible in the state %s', async (state, code) => {
    const { owner, saleId } = await deals.addDeal(state);
    expect(codeOf(await deals.post(owner, `/sales/${saleId}/shipment`, other))).toBe(code);
  });

  it('is accepted a little late, as long as the clock has not ended the sale', async () => {
    const { owner, saleId } = await deals.addDeal('sold', { dueIn: -5 });
    expect(codeOf(await deals.post(owner, `/sales/${saleId}/shipment`, parcel))).toBe('201');
  });

  it('is refused while the bank has the money, and not while it only asks', async () => {
    const [asked, taken] = [await deals.addDeal('sold'), await deals.addDeal('sold')];
    await openCase(asked.saleId, true);
    await openCase(taken.saleId, false);
    const before = await deals.look(taken.owner, taken.saleId);
    expect([before.isBankDisputeOpen, before.actions]).toEqual([true, ['cancel', 'add_photo']]);
    const refused = await deals.post(taken.owner, `/sales/${taken.saleId}/shipment`, parcel);
    expect(codeOf(refused)).toBe('409 payment_disputed');
    expect(await parcelsOf(taken.saleId)).toEqual([]);
    expect((await deals.look(asked.owner, asked.saleId)).isBankDisputeOpen).toBe(true);
    const sent = await deals.post(asked.owner, `/sales/${asked.saleId}/shipment`, parcel);
    expect(codeOf(sent)).toBe('201');
  });

  it.each(['', 'sent it yesterday', 'https://www.ups.com/track?tracknum=1Z'])(
    'needs a number and not this: %s',
    async (trackingNumber) => {
      const { owner, saleId } = await deals.addDeal('sold');
      const body = { carrier: 'ups', trackingNumber };
      const response = await deals.post(owner, `/sales/${saleId}/shipment`, body);
      expect([codeOf(response), errorOf(response).details?.[0]?.path]).toEqual([
        '400 invalid_request',
        '/trackingNumber',
      ]);
      expect((await deals.stateOf(saleId)).sale).toBe('sold/paid');
    },
  );

  it('asks for a signature from a certain price on, once that is decided', async () => {
    const { owner, buyer, saleId } = await deals.addDeal('sold');
    shipping.signatureFromCents = 10_000;
    const send = (body = {}) =>
      deals.post(owner, `/sales/${saleId}/shipment`, { ...parcel, ...body });
    expect(codeOf(await send())).toBe('409 signature_required');
    expect(codeOf(await send({ signatureOrdered: true }))).toBe('201');
    expect((await deals.look(buyer, saleId)).shipment).toMatchObject({ signatureRequired: true });
    // A correction is the same parcel.
    expect(codeOf(await send({ trackingNumber: OTHER_NUMBER }))).toBe('201');
    expect((await deals.look(buyer, saleId)).shipment).toMatchObject({ signatureRequired: true });
    shipping.signatureFromCents = 10_001;
    const cheaper = await deals.addDeal('sold');
    const sent = await deals.post(cheaper.owner, `/sales/${cheaper.saleId}/shipment`, parcel);
    expect(codeOf(sent)).toBe('201');
  });
});

describe('a parcel that is there', () => {
  it('starts the 48 hours, once', async () => {
    const { buyer, owner, saleId } = await deals.addDeal('shipped');
    const say = () => deals.post(buyer, `/sales/${saleId}/received`);
    expect(codeOf(await say())).toBe('200');
    const { dueAt, shipment } = await deals.look(owner, saleId);
    expect(shipment).toMatchObject({ deliveredBy: 'receiver' });
    expect(await deals.stateOf(saleId)).toMatchObject({
      sale: 'delivered/paid',
      item: 'delivered',
      hoursLeft: windows.inspectionMinutes / 60,
    });
    expect(codeOf(await say())).toBe('200');
    expect((await deals.look(owner, saleId)).dueAt).toBe(dueAt);
  });

  it('gives no new 48 hours when the clock has assumed it before', async () => {
    const { buyer, saleId } = await deals.addDeal('delivered', {
      deliveredBy: 'deadline',
      shippedAgo: 15 * 24 * 60,
    });
    const [assumed] = await parcelsOf(saleId);
    const say = () => deals.post(buyer, `/sales/${saleId}/received`);
    expect(codeOf(await say())).toBe('200');
    expect(await deals.stateOf(saleId)).toMatchObject({ sale: 'delivered/paid', hoursLeft: 1 });
    // But their word counts from now on, so it cannot be lost any more.
    const { deliveredAt } = assumed ?? {};
    expect(await parcelsOf(saleId)).toMatchObject([{ deliveredBy: 'receiver', deliveredAt }]);
    const lost = { reason: 'not_received', note: 'Nothing came' };
    const entries = await api.db.$count(auditLog);
    expect([
      codeOf(await say()),
      codeOf(await deals.post(buyer, `/sales/${saleId}/dispute`, lost)),
      await api.db.$count(auditLog),
    ]).toEqual(['200', '409 already_received', entries]);
  });

  it('is not there while the buyer says that it never came, also when the clock had assumed it', async () => {
    const values = { deliveredBy: 'deadline', shippedAgo: 15 * 24 * 60 } as const;
    const { buyer, saleId } = await deals.addDeal('delivered', values);
    const lost = { reason: 'not_received', note: 'Nothing came' };
    await deals.post(buyer, `/sales/${saleId}/dispute`, lost);
    expect(codeOf(await deals.post(buyer, `/sales/${saleId}/received`))).toBe('409 dispute_open');
    const over = await deals.addDeal('completed', values);
    const late = await deals.post(over.buyer, `/sales/${over.saleId}/received`);
    expect(codeOf(late)).toBe('409 sale_over');
    const corrected = await deals.post(over.owner, `/sales/${over.saleId}/shipment`, other);
    expect(codeOf(corrected)).toBe('409 sale_over');
    for (const id of [saleId, over.saleId]) {
      expect(await parcelsOf(id)).toMatchObject([{ deliveredBy: 'deadline' }]);
    }
  });

  it('is never on the word of the seller', async () => {
    const { owner, staff, saleId } = await deals.addDeal('shipped');
    for (const who of [owner, staff]) {
      const said = await deals.post(who, `/sales/${saleId}/received`);
      expect(codeOf(said)).toBe('409 not_shipped');
    }
  });

  it.each([
    ['sold', '409 not_shipped'],
    ['refunded', '409 sale_over'],
  ] as const)('cannot be one that is %s', async (state, code) => {
    const { buyer, saleId } = await deals.addDeal(state);
    expect(codeOf(await deals.post(buyer, `/sales/${saleId}/received`))).toBe(code);
  });
});

it('a block, a lost level and a suspended owner stop nobody who has paid', async () => {
  const { owner, buyer, saleId } = await deals.addDeal('shipped');
  await api.db.insert(blocks).values({ blockerId: owner.id, blockedId: buyer.id });
  await api.db.update(users).set({ verificationLevel: 0 }).where(eq(users.id, buyer.id));
  await deals.suspend(owner);
  expect(codeOf(await deals.post(buyer, `/sales/${saleId}/received`))).toBe('200');
  await deals.addPhotoOf({ saleId }, buyer);
  const report = { reason: 'damaged', note: 'A corner is bent' };
  expect(codeOf(await deals.post(buyer, `/sales/${saleId}/dispute`, report))).toBe('201');
});

describe('the address', () => {
  const PLACE = { name: 'Bea Buyer', line1: '77 Hidden Ln', line2: 'Apt 3', city: 'Plano' };
  const target = { ...PLACE, region: 'TX', postalCode: '75023', country: 'US' };

  it('is for the buyer until the sale is over, and for the seller until the card is there', async () => {
    const seen: Record<string, [buyer: boolean, seller: boolean]> = {};
    for (const state of [
      'reserved',
      'sold',
      'shipped',
      'delivered',
      'disputed',
      'completed',
      'refunded',
      'cancelled',
    ] as const) {
      const stranger = await api.addPerson();
      const { region, postalCode } = target;
      const shipToId = await api.addAddress(stranger.id, { ...PLACE, region, postalCode });
      const deal = await deals.addDeal(state, { shipToId });
      const [buyer, staff, owner] = [
        await deals.look(deal.buyer, deal.saleId),
        await deals.look(deal.staff, deal.saleId),
        await deals.look(deal.owner, deal.saleId),
      ];
      const shown = [buyer, staff, owner].flatMap(({ shipTo }) => shipTo ?? []);
      expect(shown).toEqual(shown.map(() => target)); // and no id
      expect(staff.shipTo).toEqual(owner.shipTo);
      seen[state] = [buyer.shipTo !== null, owner.shipTo !== null];
      // The number leads to the same town.
      const isShown = buyer.shipment?.['trackingNumber'] === NUMBER;
      expect(isShown).toBe(['shipped', 'delivered', 'disputed'].includes(state));
    }
    expect(seen).toEqual({
      reserved: [true, false],
      sold: [true, true],
      shipped: [true, true],
      delivered: [true, true],
      disputed: [true, false],
      completed: [false, false],
      refunded: [false, false],
      cancelled: [false, false],
    });
  });
});
