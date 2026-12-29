import { PRICE_TOO_BIG } from '../text/money.ts';
import problems from '../text/problems.json';
import './all-refusals.ts';
import type { ApiError } from './call.ts';
import { fill, type Values, type Words } from './refusal-text.ts';

// The first page takes these from there. What is below comes with the screens that have a form, a list or a photo.
export { type Refusal, refusalText, waitText } from './refusal-text.ts';

const FIELDS: Record<string, string | Words> = { ...problems.fields, price_too_big: PRICE_TOO_BIG };
const OTHERS: Record<string, Record<string, string>> = {
  file: problems.file,
  cells: problems.cells,
  warnings: problems.warnings,
  photo: problems.photo,
};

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
