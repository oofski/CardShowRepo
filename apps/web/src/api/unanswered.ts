import { readOwn, writeOwn } from '../kept.ts';

/**
 * What went out and has no clear answer yet. Whoever closes the form, or the phone closes the app, and types the same
 * again sends the same request once more, and not a second message or a second expense.
 */
type Unanswered = Record<string, { clientId: string; sentAt: number }>;

const NAME = 'unanswered';
/** After that somebody means it a second time. */
const KEPT_MS = 60 * 60_000;

function read(): Unanswered {
  const isRecent = ({ sentAt }: { sentAt: number }) => Math.abs(Date.now() - sentAt) < KEPT_MS;
  const all = Object.entries(readOwn<Unanswered>(NAME) ?? {});
  return Object.fromEntries(all.filter(([, one]) => isRecent(one)));
}

/** The same for two inputs that only differ in their clientId. */
export const keyOf = (route: string, input: unknown): string =>
  `${route} ${JSON.stringify(input, (name, value: unknown) => (name === 'clientId' ? undefined : value))}`;

/** Call it before something goes out. Gives the clientId to send: the one from before when it is the same thing. */
export function noteSent(key: string, clientId: string): string {
  const all = read();
  const known = all[key]?.clientId ?? clientId;
  writeOwn(NAME, { ...all, [key]: { clientId: known, sentAt: Date.now() } });
  return known;
}

/** There is a clear yes or no. */
export function noteAnswered(clientId: string): void {
  const left = Object.entries(read()).filter(([, one]) => one.clientId !== clientId);
  writeOwn(NAME, left.length === 0 ? undefined : Object.fromEntries(left));
}
