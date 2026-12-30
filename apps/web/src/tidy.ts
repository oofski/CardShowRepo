import type { Auth } from './auth/session.ts';
import { endSignIn, forgetSignIn } from './auth/steps.ts';
import { forgetOthers } from './kept.ts';
import { forgetSent } from './offline/waiting.ts';
import { run } from './run.ts';
import { within } from './within.ts';
import { endTesting, hasMoved, inRoom, testing, write } from './world.ts';

/** Whose things may be on this phone. It is written before the first of them and deleted after the last. */
const owner = () => inRoom('owner');

/** Both come when there is something to forget. The first page of a stranger does without them. */
const loadCopy = () => import('./offline/copy.ts');
const loadPush = () => import('./offline/push.ts');
const loadRoom = () => import('./offline/room.ts');
/** Whether something of the test world is still on this phone (world.ts). */
const hasTested = () =>
  [localStorage, sessionStorage].some((storage) =>
    Object.keys(storage).some((key) => key.startsWith('testing')),
  );

/**
 * Deletes everything of anybody else than this person. What waits and is not sent stays, and only they can send it. false:
 * testing has ended by itself, and the page goes on to the dashboard.
 */
export async function tidy(userId: string | undefined): Promise<boolean> {
  if (testing() === undefined && hasTested()) {
    // Nothing on a page comes from there. So nobody waits for long, and the next start tries again.
    const room = await within(5_000, loadRoom()).catch(() => undefined);
    if (room?.hasEnded()) {
      endTesting();
      return false;
    }
    if (room !== undefined) write(undefined);
    await within(5_000, Promise.resolve(room?.forgetRoom())).catch(() => {});
  }
  const before = localStorage.getItem(owner());
  if (before !== null && before !== userId) {
    forgetOthers(userId);
    const work = [
      loadPush().then(({ stopPush }) => stopPush()),
      loadCopy().then(({ forgetCopy }) => forgetCopy(userId)),
      forgetSent(userId),
    ];
    const results = await Promise.allSettled(work.map((one) => within(5_000, one)));
    // The name of the owner stays, so the next start of the app tries again.
    if (results.some(({ status }) => status === 'rejected')) return true;
    localStorage.removeItem(owner());
  }
  if (userId !== undefined) localStorage.setItem(owner(), userId);
  return true;
}

/**
 * Notices when somebody else is signed in, or nobody any more, whether this tab, another one or the server has ended
 * it. The page then starts anew, so that nothing of the person is left in its memory.
 *
 * `follow` does that when testing has begun or ended in another tab, once nothing that is typed here gets lost.
 */
export function watchPerson(auth: Auth, follow: (beginAnew: () => void) => void): () => void {
  let known = auth.read()?.userId;
  // '' is the same page once more: at its door our team signs out to use another account.
  const beginAnew = () => location.replace(location.pathname === '/portal' ? '' : '/cards');
  return auth.subscribe(() => {
    const userId = auth.read()?.userId;
    // Somebody has begun or ended testing in another tab. This page belongs to the world of before.
    if (hasMoved()) {
      if (userId === known) follow(beginAnew);
      else beginAnew(); // of whoever has signed out nothing stays
      return;
    }
    if (userId === known) return;
    const isNew = known === undefined;
    known = userId;
    if (isNew) {
      endSignIn();
      run(() => tidy(userId));
      return;
    }
    forgetSignIn();
    run(() => tidy(userId).finally(beginAnew));
  });
}
