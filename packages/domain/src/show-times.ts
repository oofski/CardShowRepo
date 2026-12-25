/** A day of a show on the clock of the place: 2026-03-07, 09:00, 17:00. */
export interface ShowDay {
  date: string;
  opens: string;
  closes: string;
}

/** The same in UTC. */
export interface ShowHours {
  opensAt: string;
  closesAt: string;
}

export interface ShowDayProblem {
  /** Which day, in the order of the input. */
  index: number;
  field: keyof ShowDay;
  /** no_such_time: the clock skips it, or it comes twice, on the night when the clock changes. */
  issue: 'no_such_date' | 'no_such_time' | 'before_opening' | 'overlaps';
}

/**
 * The name under which Node knows a time zone. An abbreviation is refused: Node takes EST for Panama,
 * which has no summer time.
 */
export function cleanTimeZone(name: string): string | undefined {
  if (!name.includes('/')) return undefined;
  try {
    const { timeZone } = new Intl.DateTimeFormat('en', { timeZone: name }).resolvedOptions();
    return timeZone.includes('/') && !timeZone.startsWith('Etc/') ? timeZone : undefined;
  } catch {
    return undefined;
  }
}

/** The days in UTC, the first one first. The result is only usable when there are no problems. */
export function readShowDays(
  days: readonly ShowDay[],
  timeZone: string,
): { hours: ShowHours[]; problems: ShowDayProblem[] } {
  const problems: ShowDayProblem[] = [];
  const read = days.flatMap(({ date, opens, closes }, index) => {
    const day = attempt(() => Temporal.PlainDate.from(date));
    const at = (time: string) =>
      attempt(() =>
        day
          ?.toPlainDateTime(Temporal.PlainTime.from(time))
          .toZonedDateTime(timeZone, { disambiguation: 'reject' })
          .toInstant(),
      );
    const [opensAt, closesAt] = [at(opens), at(closes)];
    if (day === undefined) problems.push({ index, field: 'date', issue: 'no_such_date' });
    else if (opensAt === undefined) problems.push({ index, field: 'opens', issue: 'no_such_time' });
    else if (closesAt === undefined) {
      problems.push({ index, field: 'closes', issue: 'no_such_time' });
    } else if (Temporal.Instant.compare(opensAt, closesAt) >= 0) {
      problems.push({ index, field: 'closes', issue: 'before_opening' });
    } else return [{ index, opensAt, closesAt }];
    return [];
  });
  read.sort((a, b) => Temporal.Instant.compare(a.opensAt, b.opensAt));
  for (const [position, { index, opensAt }] of read.entries()) {
    const before = read[position - 1];
    if (before !== undefined && Temporal.Instant.compare(opensAt, before.closesAt) < 0) {
      problems.push({ index, field: 'opens', issue: 'overlaps' });
    }
  }
  const hours = read.map(({ opensAt, closesAt }) => ({
    opensAt: opensAt.toString(),
    closesAt: closesAt.toString(),
  }));
  return { hours, problems };
}

/** Temporal throws for a date or time that does not exist. */
function attempt<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch (error) {
    if (error instanceof RangeError) return undefined;
    throw error;
  }
}

/** The day as people at the show see it. */
export function localDay({ opensAt, closesAt }: ShowHours, timeZone: string): ShowDay {
  const at = (moment: string) => Temporal.Instant.from(moment).toZonedDateTimeISO(timeZone);
  const time = (moment: string) => at(moment).toPlainTime().toString({ smallestUnit: 'minute' });
  return {
    date: at(opensAt).toPlainDate().toString(),
    opens: time(opensAt),
    closes: time(closesAt),
  };
}
