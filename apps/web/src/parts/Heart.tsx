'use client';
import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';

import type { Answer, ApiError } from '../api/call.ts';
import { refusalText } from '../api/refusal-text.ts';
import { useAnswer } from '../api/use-answer.ts';
import { useSend } from '../api/use-send.ts';
import { signInFirst } from '../auth/steps.ts';
import { useWho } from '../person.tsx';
import { go } from '../router.tsx';
import { run } from '../run.ts';
import { ask, choose } from './ask.tsx';
import { Icon } from './icons.tsx';
import { addressOf } from './Refused.tsx';

/** One of the three. */
export interface FollowTarget {
  itemId?: string;
  sellerHandle?: string;
  showId?: string;
}

const IDS = 'GET /v1/follows/ids';
type Follow = Answer<typeof IDS>['follows'][number];

/** Whether this person follows something, and the way to change it. A stranger signs in first, and then it is done. */
export function useFollow(target: FollowTarget): { isOn: boolean; toggle: () => void } {
  const who = useWho();
  const queries = useQueryClient();
  const { data } = useAnswer(IDS, who.state === 'account' ? {} : 'skip');
  const refresh = [IDS, 'GET /v1/follows'] as const;
  const follow = useSend('POST /v1/follows', { refresh });
  const unfollow = useSend('DELETE /v1/follows/{followId}', { refresh });
  /** What was tapped last, until the server has it. The ref has it before the page is drawn again. */
  const [wanted, setWanted] = useState<boolean>();
  const latest = useRef<boolean>(undefined);
  const found = data?.follows.find(
    ({ itemId, sellerHandle, showId }) =>
      (target.itemId !== undefined && itemId === target.itemId) ||
      (target.sellerHandle !== undefined && sellerHandle === target.sellerHandle) ||
      (target.showId !== undefined && showId === target.showId),
  );
  const isOn = wanted ?? found !== undefined;
  const want = (next: boolean | undefined) => {
    latest.current = next;
    setWanted(next);
  };

  const signInAndFollow = () =>
    go(signInFirst(location.pathname + location.search, { what: 'follow', ...target }));

  /** Somebody can tap again meanwhile, so it goes on until the server has what was tapped last. */
  async function change(): Promise<void> {
    let present = found;
    while (latest.current !== (present !== undefined)) {
      const before = present;
      const { answer, error } = before
        ? await unfollow.send({ path: { followId: before.id } })
        : await follow.send({ body: target });
      const isGone = before !== undefined && error?.code === 'not_found'; // from another phone
      if (error !== undefined && !isGone) {
        want(undefined);
        // On a bad connection somebody can tap before the app knows that they have no name yet.
        if (error.code === 'account_required') signInAndFollow();
        else await explain(error);
        return;
      }
      present = answer ?? undefined;
      keep(before, present);
    }
    want(undefined);
  }

  /** The list is on its way. Until then this is what we know, for another heart of the same thing too. */
  function keep(before: Follow | undefined, present: Follow | undefined): void {
    queries.setQueryData<Answer<typeof IDS>>([IDS, {}], (old) => {
      const others = old?.follows.filter(({ id }) => id !== before?.id && id !== present?.id) ?? [];
      return { follows: present ? [...others, present] : others };
    });
  }

  function toggle(): void {
    if (who.state === 'nobody' || who.state === 'no_account') {
      signInAndFollow();
      return;
    }
    const isRunning = latest.current !== undefined;
    want(!isOn);
    if (!isRunning) run(change);
  }
  return { isOn, toggle };
}

/** A heart has no room for a sentence. */
async function explain(error: ApiError): Promise<void> {
  const { text: title, todo } = refusalText(error.route, error);
  if (todo === undefined) await choose({ title, options: [{ value: 'ok', label: 'All right' }] });
  else if (await ask({ title, yes: todo.label, no: 'All right' })) go(addressOf(todo));
}

/** `name`: what it is about, for a screen reader. In the corner of a tile, or in the top of a page. */
export function Heart({
  target,
  name,
  isInTop = false,
}: {
  target: FollowTarget;
  name: string;
  isInTop?: boolean;
}) {
  const { isOn, toggle } = useFollow(target);
  return (
    <button
      type="button"
      className={isInTop ? 'icon-button heart-top' : 'heart'}
      aria-pressed={isOn}
      aria-label={`Follow ${name}`}
      onClick={toggle}
    >
      <span>
        <Icon name="heart" />
      </span>
    </button>
  );
}
