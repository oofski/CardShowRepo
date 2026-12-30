import first from '../text/first-refusals.json';
import { dayText, timeText } from '../text/times.ts';
import type { ApiError, Route } from './call.ts';
import { isUnclear, ONCE } from './repeat.ts';

export interface Refusal {
  text: string;
  /** Where the person can do something about it. '' = the page that is open, without the filters in its address. */
  todo?: { label: string; href: string };
}

/** Words such as {price}. `plain` says it without them, for when the app does not know them. */
export interface Words {
  text: string;
  plain?: string;
}
export type Values = Record<string, string | number | undefined>;
type Texts = Record<string, Words & Refusal>;
/**
 * At first only what can happen without a connection, or to a stranger who looks at cards. The rest comes later, see
 * all-refusals.ts: the API has refused something then, so there is a connection. Until it is here the API says it itself.
 */
const CODES: Texts = { ...first.codes };
const WAITING: Record<string, Words> = first.waiting;
let isRestHere = false;
export const addTexts = (more: Texts): void => {
  Object.assign(CODES, more);
  isRestHere = true;
};
/** It can have come with another part of the app. Then nobody asks for it, also not without a connection. */
export const loadTexts = async (): Promise<object> =>
  isRestHere ? CODES : import('./all-refusals.ts');

export function fill(words: string | Words, values: Values): string {
  const { text, plain } = typeof words === 'string' ? { text: words, plain: undefined } : words;
  let isWhole = true;
  const filled = text.replaceAll(/\{(\w+)\}/g, (_, name: string) => {
    const value = values[name];
    isWhole &&= value !== undefined;
    return String(value ?? '');
  });
  return isWhole ? filled : (plain ?? filled);
}

/**
 * Why something did not work, for the person: first the text for this route, then the one for the code, then what the
 * API says, because it can grow. `values`: what the page knows for words such as {price}.
 */
export function refusalText(route: Route, error: ApiError, values: Values = {}): Refusal {
  const { details = [], requestId, waitMs, message } = error;
  const code = meaningOf(route, error);
  const words = CODES[`${route} ${code}`] ?? CODES[code];
  if (words === undefined) return { text: message };
  const known = details.find((one) => one.known !== undefined)?.known;
  const text = fill(words, {
    known,
    requestId,
    count: details.length > 0 ? details.length : undefined,
    time: waitMs === undefined ? undefined : timeText(Date.now() + waitMs),
    date: known !== undefined && !Number.isNaN(Date.parse(known)) ? dayText(known) : undefined,
    ...values,
  });
  return words.todo === undefined ? { text } : { text, todo: words.todo };
}

/** The code, or what it means for something that is sent only once, or only read. */
export function meaningOf(route: Route, error: ApiError): string {
  const { code, details = [] } = error;
  if (ONCE.has(route) && isUnclear(error)) return 'not_sure';
  if (code !== 'invalid_request' || !route.startsWith('GET ')) return code;
  // Nobody has typed the id of a page. Its link is wrong.
  const isAboutId = details.some(({ path }) => route.includes(`{${path.slice(1)}}`));
  return isAboutId ? 'not_found' : 'bad_search';
}

/** While the app waits until it sends the same thing again. Without `seconds` for a screen reader, which reads it once. */
export function waitText({ status, code }: { status: number; code: string }, seconds?: number) {
  const words = WAITING[status === 429 ? 'too_many_requests' : code] ?? WAITING['unavailable'];
  return fill(words ?? '', { seconds });
}
