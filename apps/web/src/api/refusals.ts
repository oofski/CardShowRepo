import refusals from '../text/refusals.json';
import { dayText, timeText } from '../text/times.ts';
import type { ApiError, Route } from './call.ts';
import { isUnclear, ONCE } from './repeat.ts';

export interface Refusal {
  text: string;
  /** Where the person can do something about it. '' = the page that is open, without the filters in its address. */
  todo?: { label: string; href: string };
}

/** Words such as {price}. `plain` says it without them, for when the app does not know them. */
interface Words {
  text: string;
  plain?: string;
}
type Values = Record<string, string | number | undefined>;
const CODES: Record<string, Words & Refusal> = refusals.codes;
const WAITING: Record<string, Words> = refusals.waiting;
const FIELDS: Record<string, string | Words> = refusals.fields;
const OTHERS: Record<string, Record<string, string>> = {
  file: refusals.file,
  cells: refusals.cells,
  warnings: refusals.warnings,
  photo: refusals.photo,
};

function fill(words: string | Words, values: Values): string {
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
function meaningOf(route: Route, error: ApiError): string {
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

/** What is wrong with one field. `path` as the API names it, such as /card/year. */
export function issueText(path: string, issue: string, values: Values = {}): string {
  const isMoney = path.endsWith('Cents');
  const names = {
    too_small: isMoney ? 'amount_too_small' : 'field_too_small', // it is also a code of offers
    too_big: isMoney ? 'price_too_big' : 'field_too_big',
  };
  const key = issue === 'too_small' || issue === 'too_big' ? names[issue] : issue;
  return fill(FIELDS[`${path} ${key}`] ?? FIELDS[key] ?? FIELDS['_unknown'] ?? '', values);
}

/** The texts for the fields of a form: problemsOf(send.error)('/handle') */
export function problemsOf(
  error: ApiError | null | undefined,
  values: Values = {},
): (path: string) => string | undefined {
  const details = error?.code === 'invalid_request' ? (error.details ?? []) : [];
  return (path) => {
    const found = details.find((one) => one.path === path);
    return found && issueText(path, found.issue, { known: found.known, ...values });
  };
}

/** What is wrong with a list of cards, one of its cells or a photo, and what we have changed in a list. */
export const otherText = (
  about: 'file' | 'cells' | 'warnings' | 'photo',
  issue: string,
  values: Values = {},
): string => fill(OTHERS[about]?.[issue] ?? 'Please check this.', values);
