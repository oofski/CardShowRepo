import type { FakeCard, SignedEvent } from '@app/providers/testing';
import type { LightMyRequestResponse } from 'fastify';
import { expect } from 'vitest';

import type { Person, TestApi } from '../apps/api/test/test-api.ts';
import type { QuickWorker } from './quick-worker.ts';

/**
 * In all that is private about someone, in what they write to somebody, and in the names of those who want none. So
 * one search finds everything. In two parts, because an error report has lines of our code.
 */
export const SECRET = ['zq', '7'].join('');
const PRIVATE_PHONE = '155597';
const PRIVATE_POSTCODE = '97531';
/** What each item has cost. Nothing else has this amount. */
const PRIVATE_CENTS = 9_753_197;

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
export interface Somebody extends Person {
  /** The saved card that they pay with. */
  cardRef: string;
}
export interface Shop {
  owner: Person;
  sellerId: string;
}

/** People, shops and copies of cards, all of them through the routes. Only Stripe and Supabase are stand-ins. */
export function marketTools(api: TestApi, worker: QuickWorker) {
  let count = 0;
  let certNumber = 84_000_000;

  async function send(
    who: Person | undefined,
    method: Method,
    path: string,
    body?: Record<string, unknown>,
  ): Promise<LightMyRequestResponse> {
    const token = who && (await api.auth.tokenFor(who));
    return api.app.inject({
      method,
      url: `/v1${path}`,
      headers: token === undefined ? {} : { authorization: `Bearer ${token}` },
      ...(body !== undefined && { payload: body }),
    });
  }
  /** For a step that has to work. */
  async function must<T = unknown>(...request: Parameters<typeof send>): Promise<T> {
    const response = await send(...request);
    if (response.statusCode >= 300) {
      throw new Error(`${request[1]} ${request[2]}: ${response.statusCode} ${response.body}`);
    }
    return response.statusCode === 204 ? (undefined as T) : response.json<T>();
  }

  async function deliver({ body, signature }: SignedEvent): Promise<void> {
    const response = await api.app.inject({
      method: 'POST',
      url: '/v1/webhooks/stripe',
      headers: { 'content-type': 'application/json', 'stripe-signature': signature },
      payload: body,
    });
    expect(response.statusCode).toBe(200);
  }
  /** Until Stripe has nothing more to say, and the worker nothing more to do. */
  async function settle(): Promise<void> {
    for (;;) {
      await worker.runAll();
      const events = api.payments.takeEvents();
      if (events.length === 0) return;
      for (const event of events) await deliver(event);
    }
  }

  /** @param isKnown whether everyone may read the handle and the name */
  async function addPerson(isKnown = false): Promise<Person> {
    const number = String((count += 1)).padStart(4, '0');
    const user = api.auth.addUser({
      email: `${SECRET}.${number}@example.com`,
      phone: `+${PRIVATE_PHONE}0${number}`,
    });
    const handle = `${isKnown ? 'known' : SECRET}_${number}`;
    const person = Object.assign(user, { handle });
    const displayName = `${isKnown ? 'Known' : SECRET} Person`;
    await must(person, 'POST', '/me', { handle, displayName, confirmedAge: 18 });
    await must(person, 'PUT', '/me/address', {
      name: `${SECRET} Name`,
      line1: `${number} ${SECRET} Street`,
      line2: `${SECRET} Floor`,
      city: `${SECRET} City`,
      region: 'TX',
      postalCode: `${PRIVATE_POSTCODE}-${number}`,
    });
    return person;
  }

  async function addAdmin(): Promise<Person> {
    const admin = await addPerson(true);
    await api.database.query('update app.users set is_admin = true where id = $1', [admin.id]);
    return admin;
  }

  /** Someone who can buy. */
  async function addBuyer(isKnown = false, card: FakeCard = 'works'): Promise<Somebody> {
    const person = await addPerson(isKnown);
    await must(person, 'POST', '/me/payment-methods');
    const [row] = await api.database.query(
      'select provider_customer_id as ref from app.users where id = $1',
      [person.id],
    );
    const cardRef = api.payments.addCard(String(row?.['ref']), card); // on the form of Stripe
    return Object.assign(person, { cardRef });
  }

  /** Someone who can sell online. */
  async function addShop(): Promise<Shop> {
    const owner = await addPerson(true);
    const { sellerId } = await must<{ sellerId: string }>(owner, 'POST', '/seller');
    await must(owner, 'POST', '/seller/onboarding');
    const [row] = await api.database.query(
      'select provider_account_id as ref from app.seller_accounts where id = $1',
      [sellerId],
    );
    api.payments.changeSeller(String(row?.['ref']), { enabled: true, need: null });
    return { owner, sellerId };
  }

  /** A slab, a raw card or a box, and what it is of. */
  async function addCopy(
    { owner }: Shop,
    product: Record<string, unknown>,
    {
      grade = null,
      visibility = 'live',
      priceCents = 50_000,
    }: { grade?: string | null; visibility?: string; priceCents?: number | null } = {},
  ): Promise<{ itemId: string; cardId: string; boxId: string }> {
    certNumber += 1;
    const slab = { grader: 'PSA', grade, certNumber: String(certNumber) };
    const item = await must<{
      id: string;
      card: { id: string } | null;
      sealedProduct: { id: string } | null;
    }>(owner, 'POST', '/items', {
      ...product,
      ...(grade !== null && { slab }),
      priceCents,
      costCents: PRIVATE_CENTS,
      ships: true,
    });
    await api.addPhoto(item.id); // the way of a photo has its own tests
    if (visibility !== 'private') {
      const change = { itemIds: [item.id], visibility };
      const { refused } = await must<{ refused: unknown[] }>(owner, 'POST', '/items/bulk', change);
      expect(refused).toEqual([]);
    }
    return { itemId: item.id, cardId: item.card?.id ?? '', boxId: item.sealedProduct?.id ?? '' };
  }

  const bid = (who: Somebody, body: Record<string, unknown>) =>
    send(who, 'POST', '/bids', { paymentMethodId: who.cardRef, ...body });
  async function mustBid(who: Somebody, body: Record<string, unknown>): Promise<string> {
    const response = await bid(who, body);
    if (response.statusCode !== 201) throw new Error(`POST /bids: ${response.body}`);
    return response.json<{ id: string }>().id;
  }

  /** What of all this a text gives away that nobody but the person may know. */
  function findSecrets(text: string): string[] {
    // Not as a part of a longer number or an id, where any five digits come up now and then.
    const alone = (number: string | number) => `(?<![\\da-f])${number}(?![\\da-f])`;
    const words = [
      `.{0,20}${SECRET}.{0,20}`,
      `${PRIVATE_PHONE}\\d{5}`,
      alone(PRIVATE_POSTCODE),
      alone(PRIVATE_CENTS),
      // Every name that Stripe gives a customer, a card or a payment has the number of this run in it.
      `\\w+_${api.payments.seed.toString(36)}_\\d+`,
    ];
    return text.match(new RegExp(words.join('|'), 'gi')) ?? [];
  }

  return {
    send,
    must,
    settle,
    addPerson,
    addAdmin,
    addBuyer,
    addShop,
    addCopy,
    bid,
    mustBid,
    findSecrets,
  };
}
export type MarketTools = ReturnType<typeof marketTools>;
