import { businessConfig } from '@app/config';
import { type Database, disputeEvidence, type JobSender, type Transaction } from '@app/db';
import { DEAL_SIDES, isRunning, PHOTO_STATES } from '@app/domain';
import type { PhotoStorage, ProviderUnavailableError } from '@app/providers';
import { and, asc, eq, ne, type SQL } from 'drizzle-orm';
import { z } from 'zod';

import { type Actor, conflict, type Deal, type Locked, saleOver } from './aftercare.ts';
import { HttpError } from './errors.ts';
import { idSchema } from './fields.ts';
import { makeLinks } from './photos.ts';

type Evidence = typeof disputeEvidence.$inferSelect;

/** A photo for a dispute. Only for the two sides and admins. */
export const evidenceSchema = z
  .object({
    id: idSchema,
    from: z.enum(DEAL_SIDES),
    status: z
      .enum(PHOTO_STATES)
      .describe('waiting: not uploaded yet. processing: a worker checks it. rejected: see problem'),
    problem: z.string().nullable(),
    links: z
      .object({ large: z.url(), thumbnail: z.url() })
      .nullable()
      .describe(
        `Valid for ${businessConfig.photos.viewLinkMinutes} minutes. null = nothing to show`,
      ),
    createdAt: z.date(),
  })
  .meta({ id: 'DisputePhoto' });

export const refuseEvidence = ({ sale }: Deal): HttpError | undefined =>
  isRunning(sale.state) ? undefined : saleOver();

/** Makes room for a photo. It belongs to the sale, because a dispute needs one before it is opened. */
export async function addEvidence(
  tx: Transaction,
  deal: Locked,
  { id: userId, you: side }: Actor,
  evidenceId: string,
): Promise<Evidence> {
  const refusal = refuseEvidence(deal);
  if (refusal !== undefined) throw refusal;
  const saleId = deal.sale.id;
  const count = await tx.$count(
    disputeEvidence,
    and(
      eq(disputeEvidence.saleId, saleId),
      eq(disputeEvidence.side, side),
      ne(disputeEvidence.status, 'rejected'),
    ),
  );
  if (count >= businessConfig.disputes.photosPerSide) {
    throw conflict('too_many_photos', 'You have as many photos as you can have');
  }
  const [added] = await tx
    .insert(disputeEvidence)
    .values({ id: evidenceId, saleId, userId, side })
    .returning();
  if (added === undefined) throw new Error('The photo was not saved');
  return added;
}

/** The app has finished the upload. Only whoever began it can say so. */
export async function finishEvidence(
  tx: Transaction,
  jobs: JobSender,
  deal: Locked,
  userId: string,
  { evidenceId, isThere }: { evidenceId: string; isThere: boolean },
): Promise<void> {
  const isTheirs = and(
    eq(disputeEvidence.id, evidenceId),
    eq(disputeEvidence.saleId, deal.sale.id),
    eq(disputeEvidence.userId, userId),
  );
  const [photo] = await tx.select().from(disputeEvidence).where(isTheirs);
  if (photo === undefined) throw new HttpError(404, 'not_found', 'There is no such photo');
  if (photo.status !== 'waiting') return;
  const refusal = refuseEvidence(deal);
  if (refusal !== undefined) throw refusal;
  // From here on it counts as a photo for a dispute, so the word of the app is not enough.
  if (!isThere) throw conflict('not_uploaded', 'The photo has not arrived');
  await tx.update(disputeEvidence).set({ status: 'processing' }).where(isTheirs);
  await jobs.send(tx, 'evidence.process', { evidenceId });
}

/** The oldest first. When the storage does not answer, the links are missing and the rest still works. */
export async function loadEvidence(
  db: Pick<Database, 'select'>,
  storage: PhotoStorage,
  where: SQL | undefined,
  onUnavailable: (error: ProviderUnavailableError) => void,
): Promise<z.input<typeof evidenceSchema>[]> {
  const photos = await db
    .select()
    .from(disputeEvidence)
    .where(where)
    .orderBy(asc(disputeEvidence.createdAt), asc(disputeEvidence.id));
  // The worker makes the pictures of these once, and keeps no original.
  const ready = photos.filter((photo) => photo.status === 'ready');
  const files = ready.map(({ id }) => ({ id, rendering: 1, originalType: null }));
  const links = await makeLinks(storage, files, onUnavailable);
  return photos.map((photo) => viewEvidence(photo, links.get(photo.id)));
}

export const viewEvidence = (
  { id, side, status, problem, createdAt }: Evidence,
  links?: { large: string; thumbnail: string },
): z.input<typeof evidenceSchema> => ({
  id,
  from: side,
  status,
  problem,
  links: links === undefined ? null : { large: links.large, thumbnail: links.thumbnail },
  createdAt,
});
