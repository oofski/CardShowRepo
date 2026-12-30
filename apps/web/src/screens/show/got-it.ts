'use client';
import { useSend } from '../../api/use-send.ts';
import { choose } from '../../parts/ask.tsx';
import { toast } from '../../parts/toast.tsx';
import { cardName, copyName } from '../../text/card-name.ts';
import { shortTitle } from '../home/waits.ts';
import type { OnList, Stop } from './walk.ts';

const nameOf = ({ listing, offer }: OnList): string =>
  listing ? cardName(listing).line1 : shortTitle(offer?.title ?? 'A card');
const gradeOf = ({ listing }: OnList): string => (listing ? `, ${copyName(listing)}` : '');

/** What we ask after that. A card is on one list, on both, or on none when they have only made an offer. */
function questionFor(card: OnList) {
  const name = nameOf(card);
  const isWanted = card.wantIds.length > 0;
  if (card.followId === null) {
    if (!isWanted) return undefined;
    return { title: `Take ${name} off your want list?`, yes: 'Take it off', no: 'Keep looking' };
  }
  return isWanted
    ? {
        title: `Stop watching ${name}, and take it off your want list?`,
        yes: 'Yes, both',
        no: 'No, keep it',
      }
    : { title: `Stop watching ${name}?`, yes: 'Stop watching', no: 'Keep watching' };
}

/**
 * They have it. We only ask whether they still look for it: what they have paid and to whom is not for us to write down
 * (D25). `problems`: what did not go out.
 */
export function useGotIt(stop: Stop, onGot: () => void) {
  const refresh = ['GET /v1/follows/ids', 'GET /v1/follows'] as const;
  const unfollow = useSend('DELETE /v1/follows/{followId}', { refresh });
  const stopWanting = useSend('DELETE /v1/wants/{wantId}', {
    refresh: ['GET /v1/wants', 'GET /v1/wants/matches'],
  });

  async function got(): Promise<void> {
    const { cards } = stop;
    let [card] = cards;
    if (cards.length > 1) {
      const id = await choose({
        title: 'Which one did you get?',
        options: cards.map((one) => ({ value: one.id, label: nameOf(one) + gradeOf(one) })),
      });
      if (id === undefined) return;
      card = cards.find((one) => one.id === id);
    }
    onGot();
    const question = card && questionFor(card);
    if (card === undefined || question === undefined) return;
    const { title, yes, no } = question;
    const answer = await choose({
      title,
      options: [
        { value: 'yes', label: yes },
        { value: 'no', label: no },
      ],
    });
    if (answer !== 'yes') return;
    const { followId, wantIds } = card;
    // What is not there any more was taken off on another phone.
    const isOff = (error: { code: string } | undefined) => !error || error.code === 'not_found';
    let isDone = true;
    if (followId !== null) isDone = isOff((await unfollow.send({ path: { followId } })).error);
    for (const wantId of wantIds) {
      isDone = isOff((await stopWanting.send({ path: { wantId } })).error) && isDone;
    }
    if (isDone) toast('It is off your list.');
  }
  return { got, problems: [unfollow, stopWanting] };
}
