import { businessConfig } from '@app/config';
import { readShowDays } from '@app/domain';
import { and, eq, gt, isNull } from 'drizzle-orm';
import type { Pool } from 'pg';

import { writeAudit } from './audit.ts';
import { withTransaction } from './pool.ts';
import { shows } from './schema/index.ts';

const NAME = 'Test Show';
const TIME_ZONE = 'America/Chicago';

/**
 * A show that is open day and night from today on, for a version that a few people try: without payments an offer needs a
 * table at a show that is on, and only an admin can add one. It says in its name that it is not a real one. Safe to
 * repeat: while one is on for another day, nothing changes.
 */
export async function giveTestShow(pool: Pool, now = new Date()): Promise<'given' | 'kept'> {
  const today = Temporal.Instant.from(now.toISOString())
    .toZonedDateTimeISO(TIME_ZONE)
    .toPlainDate();
  const days = Array.from({ length: businessConfig.shows.maxDays }, (_, index) => ({
    date: today.add({ days: index }).toString(),
    opens: '00:00',
    closes: '23:59',
  }));
  const { hours, problems } = readShowDays(days, TIME_ZONE);
  const [first, last] = [hours[0], hours.at(-1)];
  if (problems.length > 0 || first === undefined || last === undefined) {
    throw new Error('The test show has no days');
  }
  const tomorrow = new Date(now.getTime() + 86_400_000);
  return withTransaction(pool, async (tx) => {
    const [there] = await tx
      .select({ id: shows.id })
      .from(shows)
      .where(and(eq(shows.name, NAME), isNull(shows.cancelledAt), gt(shows.endsAt, tomorrow)))
      .limit(1);
    if (there !== undefined) return 'kept';
    const values = {
      name: NAME,
      venue: 'Nowhere, only for trying the app',
      city: 'Chicago',
      region: 'IL',
      timeZone: TIME_ZONE,
      days: hours,
      startsAt: new Date(first.opensAt),
      endsAt: new Date(last.closesAt),
    };
    const [made] = await tx.insert(shows).values(values).returning({ id: shows.id });
    if (made === undefined) throw new Error('The test show was not saved');
    await writeAudit(tx, {
      actorId: null,
      action: 'show.created',
      entity: 'show',
      entityId: made.id,
      after: values,
    });
    return 'given';
  });
}
