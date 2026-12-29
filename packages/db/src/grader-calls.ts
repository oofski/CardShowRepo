import type { Grader } from '@app/domain';
import { lt, sql } from 'drizzle-orm';

import type { Database } from './pool.ts';
import { graderCalls } from './schema/index.ts';

/**
 * Whether we may ask this grader once more today (UTC). The API and all workers share the count. The call counts before
 * it is made: a crash then wastes one, and never makes one too many. So not in a transaction, which could take it back.
 */
export async function takeCall(
  db: Database,
  grader: Grader,
  callsPerDay: number,
): Promise<boolean> {
  if (callsPerDay < 1) return false;
  const taken = await db
    .insert(graderCalls)
    .values({ grader, day: sql`(now() at time zone 'UTC')::date`, count: 1 })
    .onConflictDoUpdate({
      target: [graderCalls.grader, graderCalls.day],
      set: { count: sql`${graderCalls.count} + 1` },
      setWhere: lt(graderCalls.count, callsPerDay),
    })
    .returning({ count: graderCalls.count });
  return taken.length === 1;
}
