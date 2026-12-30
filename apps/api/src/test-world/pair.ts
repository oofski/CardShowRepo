import { randomUUID } from 'node:crypto';

import { type Database, testPairs, withTransaction, writeAudit } from '@app/db';
import { eq } from 'drizzle-orm';
import type { Pool } from 'pg';

/** The two people of the test world whom an admin can be. */
export type TestPair = Pick<typeof testPairs.$inferSelect, 'buyerId' | 'sellerId'>;

export async function findPair(
  db: Pick<Database, 'select'>,
  adminId: string,
): Promise<TestPair | undefined> {
  const { adminUserId, buyerId, sellerId } = testPairs;
  const [pair] = await db
    .select({ buyerId, sellerId })
    .from(testPairs)
    .where(eq(adminUserId, adminId));
  return pair;
}

/** The pair of an admin, or a new one. Two requests at the same moment get the same. */
export async function givePair(pool: Pool, adminId: string): Promise<TestPair> {
  return withTransaction(pool, async (tx) => {
    const ids = { buyerId: randomUUID(), sellerId: randomUUID() };
    const [made] = await tx
      .insert(testPairs)
      .values({ adminUserId: adminId, ...ids })
      .onConflictDoNothing({ target: testPairs.adminUserId })
      .returning();
    if (made === undefined) {
      const known = await findPair(tx, adminId);
      if (known === undefined) throw new Error('The pair was not saved');
      return known;
    }
    // Only this time. Whom somebody is at the moment is nothing that the server hears of.
    await writeAudit(tx, {
      actorId: adminId,
      action: 'testing.started',
      entity: 'test_pair',
      entityId: adminId,
      after: ids,
    });
    return ids;
  });
}
