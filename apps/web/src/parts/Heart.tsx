'use client';
import { useState } from 'react';

import type { ApiError } from '../api/call.ts';
import { useAnswer } from '../api/use-answer.ts';
import { refusalText } from '../api/refusals.ts';
import { useSend } from '../api/use-send.ts';
import { signInFirst } from '../auth/steps.ts';
import { useWho } from '../person.tsx';
import { go } from '../router.tsx';
import { run } from '../run.ts';
import { choose } from './ask.tsx';
import { Icon } from './icons.tsx';

/** One of the three. */
export interface FollowTarget {
  itemId?: string;
  sellerHandle?: string;
  showId?: string;
}

/** Whether this person follows something, and the way to change it. A stranger signs in first, and then it is done. */
export function useFollow(target: FollowTarget): { isOn: boolean; toggle: () => void } {
  const who = useWho();
  const refresh = ['GET /v1/follows/ids', 'GET /v1/follows'] as const;
  const { data } = useAnswer('GET /v1/follows/ids', who.state === 'account' ? {} : 'skip');
  const follow = useSend('POST /v1/follows', { refresh });
  const unfollow = useSend('DELETE /v1/follows/{followId}', { refresh });
  /** What was tapped, until the list has it. */
  const [wanted, setWanted] = useState<boolean>();
  const found = data?.follows.find(
    ({ itemId, sellerHandle, showId }) =>
      (target.itemId !== undefined && itemId === target.itemId) ||
      (target.sellerHandle !== undefined && sellerHandle === target.sellerHandle) ||
      (target.showId !== undefined && showId === target.showId),
  );
  const isOn = wanted ?? found !== undefined;

  async function change(): Promise<void> {
    setWanted(!isOn);
    const { error }: { error?: ApiError | undefined } = found
      ? await unfollow.send({ path: { followId: found.id } })
      : await follow.send({ body: target });
    if (error === undefined) return;
    setWanted(undefined);
    // A heart has no room for a sentence.
    const title = refusalText(error.route, error).text;
    await choose({ title, options: [{ value: 'ok', label: 'All right' }] });
  }
  return {
    isOn,
    toggle: () => {
      const here = location.pathname + location.search;
      if (who.state === 'nobody') go(signInFirst(here, { what: 'follow', ...target }));
      else run(change);
    },
  };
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
