import { setTimeout } from 'node:timers/promises';

import { businessConfig } from '@app/config';
import { type items, notifications } from '@app/db';
import type { FakeCard } from '@app/providers/testing';
import { eq } from 'drizzle-orm';

import { giveCard } from './purchase-scene.ts';
import type { Person, TestApi } from './test-api.ts';
import { codeOf } from './test-deals.ts';

export const SLAB = { grader: 'PSA', grade: '10' } as const;
/** What an admin sends to suspend someone. */
export const SUSPEND = { status: 'suspended', reason: 'scam', note: 'You have sold fakes' };
/** Someone with an address and a saved card. */
export interface Bidder {
  person: Person;
  card: string;
}
export interface Shop {
  owner: Person;
  sellerId: string;
}

export interface BidBody {
  id: string;
  slab: { grader: string; grade: string } | null;
  title: string;
  amountCents: number;
  status: string;
  endedBecause: string | null;
  expiresAt: string;
  shownFrom: string | null;
  offerId: string | null;
}
export interface SellerBids {
  bids: {
    id: string;
    title: string;
    amountCents: number;
    bidder: { handle: string; displayName: string } | null;
    youGetCents: number | null;
    items: { id: string; refusal: string | null }[];
  }[];
  total: number;
  next: string | null;
}

const HOUR = businessConfig.bids.shownEveryMinutes * 60_000;
/** Before a test that must not run into the next full hour, when everyone sees other bids. */
export async function waitForRoomInTheHour(): Promise<void> {
  const left = HOUR - (Date.now() % HOUR);
  if (left < 15_000) await setTimeout(left + 100);
}

/** What the tests of bids do again and again. */
export function bidTools(api: TestApi) {
  let number = 10_000_000;

  const addShop = async (values: Parameters<TestApi['addSeller']>[1] = {}): Promise<Shop> => {
    const owner = await api.addPerson({}, { verificationLevel: 2 });
    return { owner, sellerId: await api.addSeller(owner, values) };
  };
  /** A slab that is sold online, unless the values say something else. */
  const addCopy = async (
    sellerId: string,
    cardId: string,
    values: Partial<typeof items.$inferInsert> = {},
  ): Promise<string> => {
    number += 1;
    const slab = { cardId, ...SLAB, certNumber: String(number) };
    const itemId = await api.addItem(sellerId, {
      ...slab,
      visibility: 'live',
      ships: true,
      ...values,
    });
    await api.addPhoto(itemId);
    return itemId;
  };
  const addBidder = async (
    card: FakeCard = 'works',
    account: Parameters<TestApi['addPerson']>[1] = {},
  ): Promise<Bidder> => {
    const person = await api.addPerson({}, account);
    return { person, card: await giveCard(api, person, card) };
  };

  const post = (who: Person, path: string, body?: Record<string, unknown>) =>
    api.call(who, 'POST', `/v1${path}`, body);
  /** $100 for a PSA 10, without a name, unless more says something else. */
  const place = ({ person, card }: Bidder, cardId: string, more: Record<string, unknown> = {}) =>
    post(person, '/bids', {
      cardId,
      slab: SLAB,
      amountCents: 10_000,
      isAnonymous: true,
      paymentMethodId: card,
      ...more,
    });
  /** The same, for a test that is about something after it. */
  const addBid = async (...bid: Parameters<typeof place>): Promise<BidBody> => {
    const response = await place(...bid);
    if (response.statusCode !== 201) throw new Error(codeOf(response));
    return response.json<BidBody>();
  };
  const accept = (who: Person, bidId: string, itemId: string) =>
    post(who, `/bids/${bidId}/accept`, { itemId });
  const listFor = async (who: Person, query = ''): Promise<SellerBids> => {
    const response = await api.call(who, 'GET', `/v1/seller/bids${query}`);
    if (response.statusCode !== 200) throw new Error(codeOf(response));
    return response.json<SellerBids>();
  };
  /** As if it were an hour later, for all bids. */
  const passHour = () =>
    api.database.query(
      `update app.bids set created_at = created_at - interval '1 hour',
         expires_at = expires_at - interval '1 hour', ended_at = ended_at - interval '1 hour'`,
    );
  /** With the route, because that ends their bids too. */
  const suspend = async (admin: Person, { handle }: Person) => {
    const response = await api.call(admin, 'PATCH', `/v1/admin/users/${handle}`, SUSPEND);
    if (response.statusCode !== 200) throw new Error(codeOf(response));
  };
  /** After each test: a deadlock shows only here, because the caller just gets a 500. */
  const throwReported = () => {
    const [first] = api.reportError.mock.calls;
    if (first !== undefined) throw new Error('A request has failed', { cause: first[0] });
  };
  const newsOf = async ({ id }: Person) => {
    const rows = await api.db.select().from(notifications).where(eq(notifications.userId, id));
    return rows.map(({ kind, groupId, refId, sellerId }) => ({ kind, groupId, refId, sellerId }));
  };
  return {
    addShop,
    addCopy,
    addBidder,
    post,
    place,
    addBid,
    accept,
    listFor,
    passHour,
    suspend,
    throwReported,
    newsOf,
  };
}
