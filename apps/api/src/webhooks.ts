import { type JobSender, type Transaction, webhookEvents } from '@app/db';
import { InvalidSignatureError, type PaymentProvider, type ProviderEvent } from '@app/providers';

import { HttpError } from './errors.ts';

/** null = an event that we do not use. */
export function readEvent(
  payments: PaymentProvider,
  body: Buffer,
  signature: string | undefined,
): ProviderEvent | null {
  try {
    return payments.readEvent(body, signature);
  } catch (error) {
    if (!(error instanceof InvalidSignatureError)) throw error;
    throw new HttpError(400, 'invalid_signature', 'This does not come from the payment provider');
  }
}

/**
 * Keeps an event of the payment provider, and the job that looks at what it is about. The provider repeats an
 * event until it gets an answer, and sometimes after that: the second one adds nothing.
 */
export async function keepEvent(
  tx: Transaction,
  jobs: JobSender,
  { id, type, about, ref }: ProviderEvent,
): Promise<void> {
  const [event] = await tx
    .insert(webhookEvents)
    .values({ provider: 'stripe', eventId: id, type, about, objectRef: ref })
    .onConflictDoNothing()
    .returning({ id: webhookEvents.id });
  if (event !== undefined) await jobs.send(tx, 'provider.event', { eventId: event.id });
}
