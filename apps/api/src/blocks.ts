import { blocks, type Database, type Transaction, users, writeAudit } from '@app/db';
import { and, desc, eq } from 'drizzle-orm';

import { HttpError } from './errors.ts';

/** Whom someone has blocked, under their own name. A block that staff made is one of the owner. */
export async function listBlocks(db: Pick<Database, 'select'>, blockerId: string) {
  return db
    .select({
      id: blocks.id,
      person: { handle: users.handle, displayName: users.displayName },
      createdAt: blocks.createdAt,
    })
    .from(blocks)
    .innerJoin(users, eq(users.id, blocks.blockedId))
    .where(eq(blocks.blockerId, blockerId))
    .orderBy(desc(blocks.createdAt), desc(blocks.id));
}

/** The offers that the block closed stay closed. */
export async function removeBlock(
  tx: Transaction,
  blockerId: string,
  blockId: string,
): Promise<void> {
  const [removed] = await tx
    .delete(blocks)
    .where(and(eq(blocks.id, blockId), eq(blocks.blockerId, blockerId)))
    .returning();
  if (removed === undefined) throw new HttpError(404, 'not_found', 'There is no such block');
  await writeAudit(tx, {
    actorId: blockerId,
    action: 'block.removed',
    entity: 'block',
    entityId: removed.id,
    before: { blockerId, blockedId: removed.blockedId },
  });
}
