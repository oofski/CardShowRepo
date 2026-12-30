import type { Show } from '../../api/schema.ts';

type Dated = Pick<Show, 'id' | 'name' | 'venue' | 'city' | 'region' | 'startsAt' | 'days'>;

/** 2026-01-09T16:00:00.000Z -> 20260109T160000Z */
const stamp = (moment: string) => new Date(moment).toISOString().replaceAll(/[-:]|\.\d+/g, '');
const clean = (text: string) =>
  text
    .trim()
    .replaceAll(/[\\;,]/g, String.raw`\$&`)
    .replaceAll(/\s+/g, ' ');

/** A line has 75 bytes at most, and what is longer goes on after a space in the next one. Never cut inside of a letter. */
function fold(line: string): string {
  const parts = [''];
  let bytes = 0;
  for (const letter of line) {
    const size = new TextEncoder().encode(letter).length;
    if (bytes + size > 75) {
      parts.push('');
      bytes = 1; // the space in front of it
    }
    parts[parts.length - 1] += letter;
    bytes += size;
  }
  return parts.join('\r\n ');
}

const HOUR_MS = 60 * 60_000;
/** A day before, when somebody can still pack what they want to trade, and before the doors open. */
const ALARMS = [
  { before: 24 * HOUR_MS, trigger: '-P1D' },
  { before: 2 * HOUR_MS, trigger: '-PT2H' },
];
/** Only what can still ring. In the last two hours that is the moment when the show opens. */
function alarmsFor(opensAt: string, now: number): string[] {
  const left = Date.parse(opensAt) - now;
  const triggers = ALARMS.filter(({ before }) => before < left).map(({ trigger }) => trigger);
  return triggers.length > 0 ? triggers : ['PT0S'];
}

/**
 * A show for the calendar of a phone (RFC 5545), one entry for each of its days, with the alarms at the first one. The web
 * server and the app write the same link: `now` only says which alarms are over.
 */
export function calendarFile(show: Dated, appUrl: string, now: number): string {
  const { id, name, venue, city, region, startsAt, days } = show;
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Dealt Cards//Shows//EN',
    ...days.flatMap(({ date, opensAt, closesAt }, index) => [
      'BEGIN:VEVENT',
      `UID:${id}-${date}@${new URL(appUrl).hostname}`,
      // It says when the entry was made. The same for everybody, for the link.
      `DTSTAMP:${stamp(startsAt)}`,
      `DTSTART:${stamp(opensAt)}`,
      `DTEND:${stamp(closesAt)}`,
      `SUMMARY:${clean(name)}`,
      `LOCATION:${clean(`${venue}, ${city}, ${region}`)}`,
      `URL:${appUrl}/shows/${id}`,
      ...(index === 0
        ? alarmsFor(opensAt, now).flatMap((trigger) => [
            'BEGIN:VALARM',
            'ACTION:DISPLAY',
            `DESCRIPTION:${clean(name)}`,
            `TRIGGER:${trigger}`,
            'END:VALARM',
          ])
        : []),
      'END:VEVENT',
    ]),
    'END:VCALENDAR',
  ];
  return `${lines.map(fold).join('\r\n')}\r\n`;
}

/** The same as a link, which also works before the app is there. */
export const calendarHref = (show: Dated, appUrl: string, now: number): string =>
  `data:text/calendar;charset=utf-8,${encodeURIComponent(calendarFile(show, appUrl, now))}`;

/** Fairview Card Show.ics, without signs that a phone does not take in a name. */
export const calendarName = ({ name }: Pick<Show, 'name'>): string =>
  `${name.replaceAll(/[^\p{L}\p{N} .-]+/gu, ' ').trim()}.ics`;
