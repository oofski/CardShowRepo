import type { Answer } from '../api/call.ts';
import { dateIn, showDay } from './times.ts';

type Listing = Answer<'GET /v1/listings'>['listings'][number];

/** 214 -> Booth 214, 214-216 -> Booths 214-216. A place with a name such as Lobby stands alone, and so does one that says it. */
export function tableText(tableNumber: string): string {
  if (!/\d/.test(tableNumber) || /\b(?:booth|table)/i.test(tableNumber)) return tableNumber;
  return `${/\d(?:-?[A-Z])?\s*[-,]\s*\w*\d/.test(tableNumber) ? 'Booths' : 'Booth'} ${tableNumber}`;
}

/** The same in two parts, for a page where the number stands alone and large: "Booth" and "14". Lobby has no word before it. */
export function tableParts(tableNumber: string): { word: string; number: string } {
  const text = tableText(tableNumber);
  const [, word = '', number = text] = /^(Booths?) (.+)$/.exec(text) ?? [];
  return { word, number };
}

/** Sat, Jan 3 without the weekday, on the clock of the show. */
const startDay = ({ startsAt, timeZone }: Listing['booths'][number]['show']) =>
  showDay(dateIn(timeZone, startsAt)).replace(/^\w+, /, '');

/** Where somebody finds the card. `payments`: see usePayments(). Without them nobody reads a word about shipping. */
export function placeText(
  { booths, visibility, ships }: Pick<Listing, 'booths' | 'visibility' | 'ships'>,
  now: number,
  payments: boolean,
): string {
  const [booth] = booths;
  const isSent = ships && payments;
  if (visibility === 'next_show' && booths.length > 1) {
    return `At ${booths.length === 2 ? 'two' : booths.length} shows. Ask the seller where it is.`;
  }
  if (booth === undefined) {
    if (isSent) return 'Ships';
    if (visibility === 'next_show') return 'Next show, date not known yet';
    return 'Ask the seller where to see it';
  }
  const { show, tableNumber } = booth;
  const isOn = Date.parse(show.startsAt) <= now;
  const table = tableNumber === null ? undefined : tableText(tableNumber);
  const parts = isOn
    ? [table ?? `At ${show.name}, booth not known yet`]
    : [`${show.name}, ${startDay(show)}`, table];
  return [...parts, isSent ? 'Ships' : undefined].filter(Boolean).join(' · ');
}
