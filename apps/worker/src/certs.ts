import { certLookups, createDatabase, type Database, graderCalls, items } from '@app/db';
import type { Grader } from '@app/domain';
import type { GraderProvider } from '@app/providers';
import { and, desc, eq, isNotNull, lt, notExists, sql } from 'drizzle-orm';
import type { Pool } from 'pg';

/**
 * Asks each grader about certificates in the inventory that have no answer yet, until all are done or the
 * day's calls are used up. The schedule starts it again.
 */
export async function checkCerts(
  pool: Pool,
  graders: readonly GraderProvider[],
  callsPerDay: number,
  signal: AbortSignal,
): Promise<void> {
  const db = createDatabase(pool);
  for (const provider of graders) {
    const { grader } = provider;
    while (!signal.aborted) {
      const certNumber = await nextCert(db, grader);
      if (certNumber === undefined || !(await takeCall(db, grader, callsPerDay))) break;
      const answer = await provider.lookUp(certNumber, signal);
      await db
        .insert(certLookups)
        .values({ grader, certNumber, ...answer })
        .onConflictDoNothing({ target: [certLookups.grader, certLookups.certNumber] });
    }
  }
}

async function nextCert(db: Database, grader: Grader): Promise<string | undefined> {
  const [item] = await db
    .select({ certNumber: items.certNumber })
    .from(items)
    .where(
      and(
        eq(items.grader, grader),
        isNotNull(items.certNumber),
        notExists(
          db
            .select({ one: sql`1` })
            .from(certLookups)
            .where(
              and(
                eq(certLookups.grader, items.grader),
                eq(certLookups.certNumber, items.certNumber),
              ),
            ),
        ),
      ),
    )
    // What buyers can see comes first. Then any, so that one number that always fails holds up nothing.
    .orderBy(desc(sql`${items.visibility} <> 'private'`), sql`random()`)
    .limit(1);
  return item?.certNumber ?? undefined;
}

/** Counts a call before it is made: a crash then wastes one, and never makes one too many. */
async function takeCall(db: Database, grader: Grader, callsPerDay: number): Promise<boolean> {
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
