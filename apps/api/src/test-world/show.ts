import { shows, type Transaction } from '@app/db';
import { readShowDays } from '@app/domain';

/** The only show of the test world, for the whole team. */
export const TEST_SHOW = '7e570000-0000-4000-8000-000000000001';
const timeZone = 'America/Chicago';
const DAYS = 14;

/**
 * Makes the show, or moves it, so that it is always on: from yesterday on, for as many days as a show can have. A show of
 * a hundred years would need an exception on many pages. Nobody hears of it, and no booth changes: unlike in the real
 * world everybody there wants to be there on each day.
 *
 * @returns its days, as whoever takes a booth has to name them
 */
export async function openShow(tx: Transaction): Promise<string[]> {
  const yesterday = Temporal.Now.plainDateISO(timeZone).subtract({ days: 1 });
  const dates = Array.from({ length: DAYS }, (_, days) => yesterday.add({ days }).toString());
  const { hours, problems } = readShowDays(
    dates.map((date) => ({ date, opens: '00:00', closes: '23:59' })),
    timeZone,
  );
  const [first, last] = [hours[0], hours.at(-1)];
  if (first === undefined || last === undefined || problems.length > 0) {
    throw new Error('The show has no days');
  }
  const times = {
    days: hours,
    startsAt: new Date(first.opensAt),
    endsAt: new Date(last.closesAt),
  };
  await tx
    .insert(shows)
    .values({
      id: TEST_SHOW,
      name: 'Test Card Show',
      venue: 'Test Hall',
      city: 'Dallas',
      region: 'TX',
      timeZone,
      ...times,
    })
    .onConflictDoUpdate({ target: shows.id, set: times });
  return dates;
}
