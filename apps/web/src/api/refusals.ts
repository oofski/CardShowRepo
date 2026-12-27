import refusals from '../text/refusals.json';
import { dayText, timeText } from '../text/times.ts';
import type { ApiError, Route } from './call.ts';
import { ONCE } from './repeat.ts';

export interface Refusal {
  text: string;
  /** Where the person can do something about it. */
  todo?: { label: string; href: string };
}

/** Words such as {price}. `plain` says it without them, for when the app does not know them. */
interface Words {
  text: string;
  plain?: string;
}
type Values = Record<string, string | number | undefined>;
const CODES: Record<string, Words & Refusal> = refusals.codes;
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
  const { code, details = [], requestId, waitMs, message } = error;
  if (ONCE.has(route) && (code === 'offline' || code === 'unavailable')) {
    return { text: 'We do not know whether that arrived. Look at the list before you try again.' };
  }
  if (code === 'offline') return { text: 'No connection. Try again when you are back online.' };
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

/** While the app waits until it sends the same thing again. */
export const waitText = ({ status }: { status: number }, seconds: number): string =>
  status === 429
    ? `Too many at once. We go on by ourselves in ${seconds} s.`
    : `The app is very busy. We try again in ${seconds} s.`;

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
