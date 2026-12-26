import { randomUUID } from 'node:crypto';

import { businessConfig } from '@app/config';
import { addresses, auditLog, disputes, items, shipments } from '@app/db';
import { DEAL_STATES, DISPUTE_STATES } from '@app/domain';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { startTestApi, type TestApi } from './test-api.ts';
import { codeOf, dealTools, errorOf, MINUTE, NUMBER, type SaleBody } from './test-deals.ts';

const { windows } = businessConfig;
let api: TestApi;
let deals: ReturnType<typeof dealTools>;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
  deals = dealTools(api);
});
afterAll(() => api.close());

type Deal = Awaited<ReturnType<typeof deals.addDeal>>;
const FAKE = { reason: 'fake', note: 'The label is wrong' };
const LOST = { reason: 'not_received', note: 'Nothing came' };
const report = ({ buyer, saleId }: Deal, body: Record<string, unknown> = FAKE) =>
  deals.post(buyer, `/sales/${saleId}/dispute`, body);
const answer = ({ owner, disputeId }: Deal & { disputeId: string }, body: object) =>
  deals.post(owner, `/disputes/${disputeId}/answer`, { ...body });
const withdraw = ({ buyer, disputeId }: Deal & { disputeId: string }) =>
  deals.post(buyer, `/disputes/${disputeId}/withdraw`);
const parcelOf = async ({ saleId }: Deal) =>
  (await api.db.select().from(shipments).where(eq(shipments.saleId, saleId)))[0];
const wentBack = () => deals.addDisputed({ status: 'returning', answer: 'return' });
/** As the clock does when one side is suspended. */
const askAdmin = ({ disputeId }: { disputeId: string }) =>
  api.db.update(disputes).set({ status: 'admin' }).where(eq(disputes.id, disputeId));
/** As an admin does. */
const takeDown = ({ itemId }: Pick<Deal, 'itemId'>, db: Pick<typeof api.db, 'update'> = api.db) =>
  db
    .update(items)
    .set({ removedAt: new Date(), visibility: 'private' })
    .where(eq(items.id, itemId));
/** All that a request can change. */
const everything = async () => [
  await api.db.select().from(disputes).orderBy(disputes.id),
  await api.db.$count(auditLog),
];

describe('reporting a problem', () => {
  it('stops the clock of the sale and gives the seller three days, once', async () => {
    const deal = await deals.addDeal('delivered');
    await deals.addPhotoOf(deal, deal.buyer);
    const first = await report(deal);
    expect([codeOf(first), first.headers['cache-control']]).toEqual(['201', 'no-store']);
    expect(first.json<SaleBody>().dispute).toMatchObject({
      ...FAKE,
      status: 'seller',
      answer: null,
      answerNote: null,
      decision: null,
      decisionNote: null,
      closedAt: null,
    });
    expect(await deals.stateOf(deal.saleId)).toEqual({
      sale: 'disputed/paid',
      item: 'disputed',
      dispute: ['seller', null, null],
      hoursLeft: windows.disputeAnswerMinutes / 60,
      money: ['charge'],
    });
    expect((await deals.look(deal.owner, deal.saleId)).dispute).toMatchObject(FAKE);

    const before = await everything();
    expect(codeOf(await report(deal))).toBe('200');
    expect(codeOf(await report(deal, { reason: 'damaged', note: 'x' }))).toBe('409 dispute_open');
    expect(codeOf(await report(deal, LOST))).toBe('409 dispute_open');
    expect(await everything()).toEqual(before);
  });

  it('needs a photo of the buyer that was uploaded', async () => {
    const deal = await deals.addDeal('delivered');
    const refused = async () => expect(codeOf(await report(deal))).toBe('409 photo_required');
    await refused();
    await deals.addPhotoOf(deal, deal.buyer, { status: 'waiting' });
    await deals.addPhotoOf(deal, deal.buyer, { status: 'rejected' });
    await deals.addPhotoOf(deal, deal.owner, { side: 'seller' });
    await refused();
    expect((await deals.stateOf(deal.saleId)).sale).toBe('delivered/paid');
    await deals.addPhotoOf(deal, deal.buyer, { status: 'processing' });
    expect(codeOf(await report(deal))).toBe('201');
  });

  it('is possible until the 48 hours are over, and not a minute longer', async () => {
    const [early, late] = [
      await deals.addDeal('delivered', { dueIn: 1 }),
      await deals.addDeal('delivered', { dueIn: -1 }), // before the job ran
    ];
    for (const deal of [early, late]) await deals.addPhotoOf(deal, deal.buyer);
    expect(codeOf(await report(early))).toBe('201');
    expect(codeOf(await report(late))).toBe('409 too_late');
    expect((await deals.look(late.buyer, late.saleId)).actions).not.toContain('report_problem');
  });

  it.each([
    ['reserved', '409 not_shipped'],
    ['sold', '409 not_shipped'],
    ['completed', '409 too_late'],
    ['refunded', '409 too_late'],
    ['cancelled', '409 too_late'],
  ] as const)('is not possible in the state %s', async (state, code) => {
    const deal = await deals.addDeal(state);
    await deals.addPhotoOf(deal, deal.buyer);
    for (const body of [FAKE, LOST]) expect(codeOf(await report(deal, body))).toBe(code);
  });

  it('says that the card is there, when nobody had said so before', async () => {
    const [sent, assumed] = [
      await deals.addDeal('shipped'),
      await deals.addDeal('delivered', { deliveredBy: 'deadline' }),
    ];
    for (const deal of [sent, assumed]) {
      await deals.addPhotoOf(deal, deal.buyer);
      const wrong = { reason: 'wrong_item', note: 'Another card' };
      expect(codeOf(await report(deal, wrong))).toBe('201');
      expect(await parcelOf(deal)).toMatchObject({ deliveredBy: 'receiver' });
    }
  });

  it.each([
    ['without a note', { reason: 'fake' }],
    ['with an empty note', { reason: 'fake', note: ' \n ' }],
    ['with a note that is too long', { reason: 'fake', note: 'x'.repeat(1_001) }],
    ['with the reason of the clock', { reason: 'check', note: 'x' }],
  ])('is refused %s', async (_, body) => {
    const deal = await deals.addDeal('delivered');
    expect(codeOf(await report(deal, body))).toBe('400 invalid_request');
  });
});

describe('a parcel that never came', () => {
  const WEEK = windows.notReceivedAfterMinutes;

  it('can be reported from the seventh day on, and not a minute before', async () => {
    const early = await deals.addDeal('shipped', { shippedAgo: WEEK - 1 });
    const refused = await report(early, LOST);
    expect(codeOf(refused)).toBe('409 too_early');
    const from = new Date(errorOf(refused).details?.[0]?.known ?? '');
    const shippedAt = (await parcelOf(early))?.shippedAt.getTime() ?? 0;
    expect(from.getTime() - shippedAt).toBe(WEEK * MINUTE);
    expect((await deals.look(early.buyer, early.saleId)).actions).toEqual([
      'confirm_received',
      'add_photo',
      'report_problem',
    ]);

    const late = await deals.addDeal('shipped', { shippedAgo: WEEK + 1 });
    expect(codeOf(await report(late, LOST))).toBe('201'); // without a photo
    expect(await parcelOf(late)).toMatchObject({ deliveredAt: null });
    // It is not on its way back to anyone, and nobody can say that it is there.
    const received = await deals.post(late.buyer, `/sales/${late.saleId}/received`);
    expect(codeOf(received)).toBe('409 dispute_open');
  });

  it('can still be reported when only the clock says that it came', async () => {
    const values = { shippedAgo: windows.deliveryMinutes } as const;
    const assumed = await deals.addDeal('delivered', { ...values, deliveredBy: 'deadline' });
    const confirmed = await deals.addDeal('delivered', values);
    const over = await deals.addDeal('delivered', {
      ...values,
      deliveredBy: 'deadline',
      dueIn: -1,
    });
    expect(codeOf(await report(assumed, LOST))).toBe('201');
    expect(codeOf(await report(confirmed, LOST))).toBe('409 already_received');
    expect(codeOf(await report(over, LOST))).toBe('409 too_late');
  });

  it('can come after all for a card that is down, and nobody then says to take the dispute back', async () => {
    const deal = await deals.addDisputed({ reason: 'not_received', note: LOST.note });
    await takeDown(deal);
    const received = await deals.post(deal.buyer, `/sales/${deal.saleId}/received`);
    expect(codeOf(received)).toBe('409 dispute_open');
    expect(received.json()).toMatchObject({
      error: { message: 'There is a dispute about this sale' },
    });
    const { actions } = await deals.look(deal.buyer, deal.saleId);
    expect(actions).toEqual(['add_photo', 'report_problem']);
    await deals.addPhotoOf(deal, deal.buyer);
    expect(codeOf(await report(deal))).toBe('200');
  });

  it('can come after all, and then be a fake, once', async () => {
    const deal = await deals.addDeal('shipped', { shippedAgo: WEEK + 1 });
    const opened = await report(deal, LOST);
    const disputeId = opened.json<SaleBody>().dispute?.id ?? '';
    const said = { answer: 'contest', note: 'I sent it' };
    expect(codeOf(await answer({ ...deal, disputeId }, said))).toBe('200');
    await deals.setDue(deal.saleId, 5);

    expect(codeOf(await report(deal))).toBe('409 photo_required');
    await deals.addPhotoOf(deal, deal.buyer);
    const changed = await report(deal);
    expect(codeOf(changed)).toBe('200');
    // The seller has answered another question, so they get their three days again.
    expect(changed.json<SaleBody>().dispute).toMatchObject({
      id: disputeId,
      ...FAKE,
      status: 'seller',
      answer: null,
      answerNote: null,
    });
    expect(await deals.stateOf(deal.saleId)).toMatchObject({
      sale: 'disputed/paid',
      hoursLeft: windows.disputeAnswerMinutes / 60,
    });
    expect(await parcelOf(deal)).toMatchObject({ deliveredBy: 'receiver' });
    const other = await report(deal, { reason: 'damaged', note: 'x' });
    expect([codeOf(other), codeOf(await report(deal, LOST))]).toEqual([
      '409 dispute_open',
      '409 dispute_open',
    ]);
  });
});

describe('the answer of the seller', () => {
  it('can be a refund, whoever it waits for', async () => {
    for (const status of ['seller', 'admin', 'return', 'returning'] as const) {
      const deal = await deals.addDisputed({ status });
      const refund = () => answer({ ...deal, owner: deal.staff }, { answer: 'refund' });
      expect([status, codeOf(await refund())]).toEqual([status, '200']);
      const state = {
        sale: 'refunded/refund_pending',
        item: 'refunded',
        dispute: ['closed', 'refund', 'refunded'],
        hoursLeft: null,
        money: ['charge', 'refund'],
      };
      expect(await deals.stateOf(deal.saleId)).toEqual(state);
      const before = await everything();
      expect(codeOf(await refund())).toBe('200');
      expect(codeOf(await answer(deal, { answer: 'return' }))).toBe('409 dispute_closed');
      expect([await deals.stateOf(deal.saleId), await everything()]).toEqual([state, before]);
    }
  });

  it('can be to take the card back, and then the buyer sees where to', async () => {
    const deal = await deals.addDisputed();
    const agree = () => answer(deal, { answer: 'return', note: 'Send it, please' });
    expect(codeOf(await agree())).toBe('409 address_required');
    await api.addAddress(deal.staff.id); // not theirs: it goes to the owner
    expect(codeOf(await agree())).toBe('409 address_required');
    await api.addAddress(deal.owner.id, { line1: '9 Shop St', replacedAt: new Date() });
    const current = await api.addAddress(deal.owner.id, { line1: '10 Shop St' });
    expect(codeOf(await agree())).toBe('200');
    expect(codeOf(await agree())).toBe('200');
    expect(await deals.stateOf(deal.saleId)).toMatchObject({
      sale: 'disputed/paid',
      dispute: ['return', 'return', null],
      hoursLeft: windows.returnMinutes / 60,
    });

    // It stays the address of that day.
    await api.db.update(addresses).set({ replacedAt: new Date() }).where(eq(addresses.id, current));
    await api.addAddress(deal.owner.id, { line1: '11 New St' });
    const buyer = await deals.look(deal.buyer, deal.saleId);
    expect(buyer.returnTo).toMatchObject({ line1: '10 Shop St' });
    expect(buyer.actions).toEqual(['ship', 'add_photo', 'withdraw']);
    for (const who of [deal.owner, deal.staff]) {
      const seller = await deals.look(who, deal.saleId);
      expect([seller.returnTo, seller.actions]).toEqual([null, ['add_photo', 'refund']]);
    }

    const parcel = { carrier: 'fedex', trackingNumber: '986578788855' };
    const send = () => deals.post(deal.buyer, `/sales/${deal.saleId}/shipment`, parcel);
    const sent = await send();
    expect([codeOf(sent), codeOf(await send())]).toEqual(['201', '200']);
    expect(sent.json<SaleBody>()).toMatchObject({
      returnShipment: { trackingNumber: '986578788855', looksWrong: false },
      shipment: { trackingNumber: NUMBER },
      actions: ['correct_tracking', 'add_photo'],
    });
    expect(await deals.stateOf(deal.saleId)).toMatchObject({
      dispute: ['returning', 'return', null],
      hoursLeft: (windows.deliveryMinutes + windows.inspectionMinutes) / 60,
    });
    const corrected = { ...parcel, trackingNumber: '477179081230' };
    const again = await deals.post(deal.buyer, `/sales/${deal.saleId}/shipment`, corrected);
    expect(codeOf(again)).toBe('201');

    const arrives = await deals.look(deal.owner, deal.saleId);
    expect(arrives.returnShipment).toMatchObject({
      trackingNumber: '477179081230',
      looksWrong: null,
    });
    expect(arrives.actions).toEqual(['confirm_received', 'add_photo', 'refund', 'contest']);
    const received = () => deals.post(deal.owner, `/sales/${deal.saleId}/received`);
    expect([codeOf(await received()), codeOf(await received())]).toEqual(['200', '200']);
    expect(await deals.stateOf(deal.saleId)).toMatchObject({
      sale: 'refunded/refund_pending',
      item: 'refunded',
      dispute: ['closed', 'return', 'refunded'],
      money: ['charge', 'refund'],
    });
    const over = await deals.look(deal.buyer, deal.saleId);
    expect([over.returnTo, over.shipTo, over.returnShipment?.['trackingNumber']]).toEqual([
      null,
      null,
      null,
    ]);
  });

  it('can be to contest it, with a note, also when what came back is wrong', async () => {
    const deal = await deals.addDisputed();
    expect(codeOf(await answer(deal, { answer: 'contest' }))).toBe('400 invalid_request');
    const contest = (note: string) => answer(deal, { answer: 'contest', note });
    expect(codeOf(await contest('It is real'))).toBe('200');
    expect(await deals.stateOf(deal.saleId)).toMatchObject({
      dispute: ['admin', 'contest', null],
      hoursLeft: windows.adminReminderMinutes / 60,
    });
    const before = await everything();
    expect(codeOf(await contest('It is real, really'))).toBe('200');
    expect(await everything()).toEqual(before);

    const back = await deals.addDisputed({ status: 'returning', answer: 'return' });
    const other = await answer(back, { answer: 'contest', note: 'This is another card' });
    expect(other.json<SaleBody>().dispute).toMatchObject({
      status: 'admin',
      answer: 'contest',
      answerNote: 'This is another card',
    });
    // It was asked for once already.
    expect(codeOf(await answer(back, { answer: 'return' }))).toBe('409 not_returnable');
  });

  it('still counts after the three days, until an admin has decided', async () => {
    const deal = await deals.addDisputed({ status: 'admin', answer: 'none' });
    const late = await answer(deal, { answer: 'contest', note: 'I was at a show' });
    expect(late.json<SaleBody>().dispute).toMatchObject({
      status: 'admin',
      answer: 'contest',
      answerNote: 'I was at a show',
    });
    await api.addAddress(deal.owner.id);
    expect(codeOf(await answer(deal, { answer: 'return' }))).toBe('200');
  });

  it('cannot be a return of a parcel that never came, or of one that we check', async () => {
    const lost = await deals.addDisputed({ reason: 'not_received' });
    const check = await deals.addDisputed({ reason: 'check', note: null, status: 'admin' });
    for (const deal of [lost, check]) {
      await api.addAddress(deal.owner.id);
      expect(codeOf(await answer(deal, { answer: 'return' }))).toBe('409 not_returnable');
    }
    const contest = await answer(check, { answer: 'contest', note: 'What is it?' });
    expect(codeOf(contest)).toBe('409 not_your_turn');
  });
});

describe('a dispute that the buyer takes back', () => {
  it('pays the seller, once', async () => {
    for (const status of ['seller', 'admin', 'return'] as const) {
      const deal = await deals.addDisputed({ status });
      expect([codeOf(await withdraw(deal)), codeOf(await withdraw(deal))]).toEqual(['200', '200']);
      expect(await deals.stateOf(deal.saleId)).toEqual({
        sale: 'completed/payout_pending',
        item: 'completed',
        dispute: ['closed', null, 'withdrawn'],
        hoursLeft: null,
        money: ['charge', 'transfer'],
      });
    }
  });

  it('is refused once the card is on its way back, when it is over, and when it is ours', async () => {
    const cases = [
      [{ status: 'returning' }, '409 return_sent'],
      [{ status: 'closed', decision: 'refunded', closedAt: new Date() }, '409 dispute_closed'],
      [{ reason: 'check', note: null, status: 'admin' }, '409 not_yours'],
    ] as const;
    for (const [values, code] of cases) {
      expect(codeOf(await withdraw(await deals.addDisputed(values)))).toBe(code);
    }
  });

  it.each(['seller', 'admin', 'return'] as const)(
    'is ours from the state %s, once we have taken the card down',
    async (status) => {
      const deal = await deals.addDisputed({ status });
      await takeDown(deal);
      const before = await everything();
      expect((await deals.look(deal.buyer, deal.saleId)).actions).not.toContain('withdraw');
      expect(codeOf(await withdraw(deal))).toBe('409 not_yours');
      expect(await everything()).toEqual(before);
      expect((await deals.stateOf(deal.saleId)).money).toEqual(['charge']);
      // An admin was wrong about it, and then it is a dispute like any other.
      await api.db.update(items).set({ removedAt: null }).where(eq(items.id, deal.itemId));
      expect((await deals.look(deal.buyer, deal.saleId)).actions).toContain('withdraw');
      expect(codeOf(await withdraw(deal))).toBe('200');
    },
  );

  it('is ours too when we take the card down at that moment', async () => {
    const deal = await deals.addDisputed();
    const isWaiting = sql`datname = current_database() and wait_event_type = 'Lock'`;
    const { answered } = await api.db.transaction(async (tx) => {
      await takeDown(deal, tx);
      const waits = withdraw(deal);
      const look = () => api.asOwner.execute(sql`select from pg_stat_activity where ${isWaiting}`);
      await expect.poll(async () => (await look()).rows.length, { interval: 5 }).toBe(1);
      return { answered: waits };
    });
    expect(codeOf(await answered)).toBe('409 not_yours');
    expect((await deals.stateOf(deal.saleId)).sale).toBe('disputed/paid');
  });

  it('pays the seller also when they are suspended: only the clock pays nobody then', async () => {
    const deal = await deals.addDisputed({ status: 'admin' });
    await deals.suspend(deal.owner);
    expect((await deals.look(deal.buyer, deal.saleId)).actions).toContain('withdraw');
    expect(codeOf(await withdraw(deal))).toBe('200');
    expect((await deals.stateOf(deal.saleId)).sale).toBe('completed/payout_pending');
  });

  it('stays refused when an admin has to decide about a card that went back', async () => {
    // Otherwise the seller would have the card and the money.
    const contested = await wentBack();
    const said = { answer: 'contest', note: 'Another card came back' };
    expect(codeOf(await answer(contested, said))).toBe('200');
    const lockedOut = await wentBack();
    await askAdmin(lockedOut);
    for (const deal of [contested, lockedOut]) {
      expect((await deals.look(deal.buyer, deal.saleId)).actions).not.toContain('withdraw');
      expect(codeOf(await withdraw(deal))).toBe('409 return_sent');
      expect(await deals.stateOf(deal.saleId)).toMatchObject({
        sale: 'disputed/paid',
        money: ['charge'],
      });
    }
  });
});

it('a check tells both sides nothing but that we look at it', async () => {
  const deal = await deals.addDisputed({ reason: 'check', note: null, status: 'admin' });
  await deals.suspend(deal.owner);
  const buyer = await deals.look(deal.buyer, deal.saleId);
  expect(buyer.dispute).toMatchObject({ reason: 'check', note: null, answer: null });
  expect(buyer.actions).toEqual(['add_photo']);
  expect(JSON.stringify(buyer)).not.toContain('suspended');
  await deals.addPhotoOf(deal, deal.buyer);
  expect(codeOf(await report(deal))).toBe('409 dispute_open');
});

it('a dispute that does not exist and one of others are the same', async () => {
  const { disputeId } = await deals.addDisputed();
  const stranger = await api.addPerson();
  const ask = async (id: string) => {
    const response = await deals.post(stranger, `/disputes/${id}/withdraw`);
    return [response.statusCode, { ...errorOf(response), requestId: '' }];
  };
  expect(await ask(disputeId)).toEqual(await ask(randomUUID()));
});

/**
 * Every action that the page of a sale names, as a request. Paying is tested with the purchase: its route also
 * says 200 while there is nothing to do.
 */
const REQUESTS: Record<string, [path: 'sale' | 'dispute', string, Record<string, unknown>?]> = {
  ship: ['sale', 'shipment', { carrier: 'ups', trackingNumber: '1ZXX3150YW44070023' }],
  confirm_received: ['sale', 'received'],
  add_photo: ['sale', 'evidence', { contentType: 'image/webp', bytes: 100 }],
  report_problem: ['sale', 'dispute', { reason: 'damaged', note: 'x' }],
  report_not_received: ['sale', 'dispute', { reason: 'not_received', note: 'y' }],
  refund: ['dispute', 'answer', { answer: 'refund' }],
  take_back: ['dispute', 'answer', { answer: 'return' }],
  contest: ['dispute', 'answer', { answer: 'contest', note: 'z' }],
  withdraw: ['dispute', 'withdraw'],
  rate: ['sale', 'rating', { stars: 5 }],
  cancel: ['sale', 'cancel'],
};

it('names an action exactly when its route takes it', async () => {
  const running = DISPUTE_STATES.filter((status) => status !== 'closed');
  const scenes: [string, () => Promise<Deal & { disputeId?: string }>][] = [
    ...DEAL_STATES.filter((state) => state !== 'disputed').map(
      (state) => [state, () => deals.addDeal(state)] as const satisfies [string, unknown],
    ),
    ['shipped long ago', () => deals.addDeal('shipped', { shippedAgo: 8 * 24 * 60 })],
    ['assumed', () => deals.addDeal('delivered', { deliveredBy: 'deadline', shippedAgo: 20_000 })],
    ['too late', () => deals.addDeal('delivered', { dueIn: -1 })],
    ...running.map(
      (status) =>
        [`fake ${status}`, () => deals.addDisputed({ status })] as const satisfies [
          string,
          unknown,
        ],
    ),
    ['late', () => deals.addDisputed({ status: 'admin', answer: 'none' })],
    ['lost', () => deals.addDisputed({ reason: 'not_received' })],
    [
      'went back',
      async () => {
        const deal = await wentBack();
        await askAdmin(deal);
        return deal;
      },
    ],
    ['check', () => deals.addDisputed({ reason: 'check', note: null, status: 'admin' })],
    [
      'taken down',
      async () => {
        const deal = await deals.addDisputed({ status: 'return' });
        await takeDown(deal);
        return deal;
      },
    ],
  ];
  const wrong: string[] = [];
  let taken = 0;
  for (const [name, make] of scenes) {
    for (const side of ['buyer', 'owner'] as const) {
      for (const [action, [kind, path, body]] of Object.entries(REQUESTS)) {
        const deal = await make();
        if (kind === 'dispute' && deal.disputeId === undefined) continue;
        await deals.addPhotoOf(deal, deal.buyer);
        await api.addAddress(deal.owner.id);
        const { actions } = await deals.look(deal[side], deal.saleId);
        // The number can be corrected on the same route.
        const isNamed =
          actions.includes(action) || (action === 'ship' && actions.includes('correct_tracking'));
        const id = kind === 'sale' ? deal.saleId : deal.disputeId;
        const response = await deals.post(deal[side], `/${kind}s/${id}/${path}`, body);
        // The same again is taken too, although there is nothing left to do. So is the word of a buyer after
        // the clock has assumed that the card is there, but nobody has to ask them for it.
        const isAgain =
          response.statusCode === 200 &&
          ((action === 'confirm_received' && side === 'buyer' && name !== 'lost') ||
            (action === 'report_not_received' && name === 'lost') ||
            (action === 'take_back' && name === 'went back') ||
            (action === 'cancel' && ['refunded', 'cancelled'].includes(name)));
        if (response.statusCode < 400) taken += 1;
        if (response.statusCode < 400 !== isNamed && !isAgain) {
          wrong.push(`${name}, ${side}, ${action}: ${isNamed} but ${codeOf(response)}`);
        }
      }
    }
  }
  expect(wrong).toEqual([]);
  expect(taken).toBeGreaterThan(40);
}, 60_000);
