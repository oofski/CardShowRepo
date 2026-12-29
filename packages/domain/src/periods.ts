/** Some days of the calendar, both included, and when they begin and end. The end is the first moment after them. */
export interface Slot {
  from: string;
  to: string;
  startsAt: Date;
  endsAt: Date;
}

/**
 * The last days on the clock of a place, with today, cut into pieces for a chart. They are counted back from today, so
 * only the first piece can have fewer days than the others. A day has 23 or 25 hours when the clock changes.
 */
export function lastDays(
  { days, step }: { days: number; step: number },
  timeZone: string,
  now: Date,
): Slot[] {
  const today = Temporal.Instant.fromEpochMilliseconds(now.getTime())
    .toZonedDateTimeISO(timeZone)
    .toPlainDate();
  const ago = (count: number) => today.subtract({ days: count });
  const startOf = (day: Temporal.PlainDate) =>
    new Date(day.toZonedDateTime(timeZone).epochMilliseconds);
  return Array.from({ length: Math.ceil(days / step) }, (_, index) => {
    const last = (Math.ceil(days / step) - 1 - index) * step;
    const [from, to] = [ago(Math.min(last + step, days) - 1), ago(last)];
    return {
      from: from.toString(),
      to: to.toString(),
      startsAt: startOf(from),
      endsAt: startOf(to.add({ days: 1 })),
    };
  });
}
