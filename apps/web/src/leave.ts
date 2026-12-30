import type { Call } from './api/call.ts';
import { repeat } from './api/repeat.ts';
import type { Auth } from './auth/session.ts';
import type { Entry } from './offline/entries.ts';
import { readUnsent, sendNow } from './offline/waiting.ts';
import { choose } from './parts/ask.tsx';
import { within } from './within.ts';

const loadPush = () => import('./offline/push.ts');

/**
 * Signs out, after a question when something waits. false: the person stays. 'global' ends the sign-in on all phones,
 * and throws when that is not certain, because a lost phone could still be signed in.
 */
export async function leave(
  { auth, call }: { auth: Auth; call: Call },
  scope: 'local' | 'global' = 'local',
): Promise<boolean> {
  const userId = auth.read()?.userId;
  if (userId !== undefined && !(await mayLeave(userId))) return false;
  if (scope === 'global') {
    await endAll(auth, call);
  } else {
    const drop = loadPush().then(({ dropDevice }) => dropDevice(call));
    await within(3_000, drop).catch(() => {});
    await within(3_000, auth.endSession()).catch(() => {});
  }
  auth.forget(); // watchPerson() in tidy.ts does the rest, here and in every other tab
  return true;
}

async function endAll(auth: Auth, call: Call): Promise<void> {
  // For each try: the API can ask for more time than that between two of them.
  const send = () => call('POST /v1/me/sign-out', {}, { signal: AbortSignal.timeout(20_000) });
  try {
    await repeat(send);
  } catch (error) {
    // It was done, and only the answer got lost: then the next try finds that the sign-in is over.
    if (auth.read() !== undefined) throw error;
  }
}

async function mayLeave(userId: string): Promise<boolean> {
  for (;;) {
    const unsent = await readUnsent(userId);
    if (unsent.length === 0) return true;
    const send = { value: 'send', label: 'Send them now' } as const;
    const answer = await choose({
      title: `${countUnsent(unsent)} not sent yet.`,
      text: 'What stays on this phone is sent when you sign in here again.',
      options: [
        ...(navigator.onLine === false ? [] : [send]),
        { value: 'keep', label: 'Sign out and keep them on this phone' },
        { value: 'stay', label: 'Stay' },
      ],
    });
    if (answer === 'keep') return true;
    if (answer !== 'send') return false;
    await sendNow().catch(() => {});
  }
}

const KINDS = [
  ['sale', 'sale', 'sales'],
  ['add', 'card', 'cards'],
  ['photo', 'photo', 'photos'],
] as const;

/** "3 sales and 1 card are" */
export function countUnsent(entries: readonly Pick<Entry, 'kind'>[]): string {
  const counts = KINDS.flatMap(([kind, one, many]) => {
    const count = entries.filter((entry) => entry.kind === kind).length;
    return count === 0 ? [] : [`${count} ${count === 1 ? one : many}`];
  });
  const words =
    counts.length > 1 ? `${counts.slice(0, -1).join(', ')} and ${counts.at(-1)}` : counts[0];
  return `${words} ${entries.length === 1 ? 'is' : 'are'}`;
}
