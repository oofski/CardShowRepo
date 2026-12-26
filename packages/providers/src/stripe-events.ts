import type Stripe from 'stripe';
import { z } from 'zod';

import { InvalidSignatureError } from './errors.ts';
import type { ProviderEvent } from './payments.ts';

/** What a person switches on for our webhook, all of it as "thin" events (docs/RUNBOOK.md). */
export const STRIPE_EVENTS = {
  'v1.payment_intent.succeeded': 'payment',
  'v1.payment_intent.payment_failed': 'payment',
  'v1.payment_intent.requires_action': 'payment',
  'v1.payment_intent.canceled': 'payment',
  'v1.refund.created': 'refund', // also one that someone makes by hand
  'v1.refund.updated': 'refund',
  'v1.refund.failed': 'refund',
  'v1.transfer.reversed': 'transfer',
  'v1.charge.dispute.created': 'chargeback',
  'v1.charge.dispute.updated': 'chargeback',
  'v1.charge.dispute.closed': 'chargeback',
  'v1.charge.dispute.prevented': 'chargeback', // "closed" does not come for it
  'v1.charge.dispute.funds_withdrawn': 'chargeback',
  'v1.charge.dispute.funds_reinstated': 'chargeback',
  'v1.checkout.session.completed': 'subscription',
  'v1.checkout.session.expired': 'subscription',
  'v1.customer.subscription.created': 'subscription',
  'v1.customer.subscription.updated': 'subscription',
  'v1.customer.subscription.deleted': 'subscription',
  'v2.core.account[configuration.recipient].capability_status_updated': 'seller_account',
  'v2.core.account[requirements].updated': 'seller_account',
  'v2.core.account.closed': 'seller_account',
} as const satisfies Partial<
  Record<Stripe.V2.Core.EventNotification['type'], ProviderEvent['about']>
>;

const aboutByType = new Map<string, ProviderEvent['about']>(Object.entries(STRIPE_EVENTS));

/** A thin event has no more than this. Real money is refused like a wrong signature. */
const eventSchema = z.object({
  id: z.string(),
  type: z.string(),
  livemode: z.literal(false),
  related_object: z.object({ id: z.string().optional() }).nullish(),
});

export function readStripeEvent(
  stripe: Stripe,
  secret: string,
  rawBody: Uint8Array,
  signature: string | undefined,
): ProviderEvent | null {
  let event: z.infer<typeof eventSchema>;
  try {
    // Refuses a signature older than 5 minutes, and a "snapshot" event, which holds personal data.
    event = eventSchema.parse(stripe.parseEventNotification(rawBody, signature ?? '', secret));
  } catch {
    throw new InvalidSignatureError(); // the error of the package holds the body
  }
  const about = aboutByType.get(event.type);
  const ref = event.related_object?.id;
  if (about === undefined || ref === undefined) return null;
  return { id: event.id, type: event.type, about, ref };
}
