'use client';
import { useState } from 'react';

import { ABOUT_ITEMS } from '../../api/about-items.ts';
import { ApiError } from '../../api/call.ts';
import { now } from '../../api/clock.ts';
import { type Refusal, refusalText } from '../../api/refusals.ts';
import type { Answer } from '../../api/call.ts';
import { useSend } from '../../api/use-send.ts';
import { type Item, presentCopy, putItem, putVisibility, useCopy } from '../../offline/copy.ts';
import { useIsHere } from '../../here.ts';
import { ask, choose } from '../../parts/ask.tsx';
import { Button } from '../../parts/Button.tsx';
import { CardRow } from '../../parts/CardRow.tsx';
import { Choice } from '../../parts/Choice.tsx';
import { Note } from '../../parts/Note.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { toast } from '../../parts/toast.tsx';
import { usePayments, useShop } from '../../person.tsx';
import { tableText } from '../../text/place.ts';
import { noteMade, noteSent } from '../capture/own-changes.ts';
import { placesOf } from './stock.ts';

const BULK = 'POST /v1/items/bulk';
type Unshown = Answer<typeof BULK>['refused'][number];
type Way = Exclude<Item['visibility'], 'private'>;

const count = (number: number, one = 'card') => `${number} ${one}${number === 1 ? '' : 's'}`;

/** What became of many cards. */
export interface Outcome {
  way: Item['visibility'];
  done: number;
  refused: readonly Unshown[];
}

/** 31 are published now. */
export const outcomeText = ({ way, done }: Outcome): string =>
  `${done} ${done === 1 ? 'is' : 'are'} ${way === 'private' ? 'taken down' : 'published now'}.`;

/** For somebody who is on another page by now. They believe that all of it worked. */
export async function tellLate(way: Item['visibility'], text: string): Promise<void> {
  await choose({
    title: way === 'private' ? 'Not all cards are taken down' : 'Not all cards are published',
    text: `${text} The inventory says how each card is.`,
    options: [{ value: 'ok', label: 'All right' }],
  });
}

/** So many go in one request. */
const AT_ONCE = 500;

/** Publishes or takes down many cards. The API decides about each of them on its own. */
export function useShowMany(sellerId: string) {
  const bulk = useSend(BULK, { refresh: ABOUT_ITEMS });
  const isHere = useIsHere();
  async function show(
    ids: readonly string[],
    visibility: Item['visibility'],
  ): Promise<Outcome | undefined> {
    const outcome = { way: visibility, done: 0, refused: [] as Unshown[] };
    for (let at = 0; at < ids.length; at += AT_ONCE) {
      const itemIds = ids.slice(at, at + AT_ONCE);
      const { answer, error } = await bulk.send({ body: { sellerId, itemIds, visibility } });
      if (error !== undefined) {
        if (!isHere.current) await tellLate(visibility, refusalText(BULK, error).text);
        return undefined; // sending the same again changes nothing
      }
      outcome.done += answer.done.length;
      outcome.refused.push(...answer.refused);
      const shown = new Set(answer.done);
      for (const { id, version, visibility: before } of presentCopy().items) {
        // The API changes nothing about a card that is like that already.
        if (!shown.has(id) || before === visibility) continue;
        noteSent(id, version, { visibility }).state = 'over';
      }
      await putVisibility(answer.done, visibility);
    }
    return outcome;
  }
  return { bulk, show };
}

interface ShowSheetProps {
  /** The ids of the cards. */
  ids: readonly string[];
  sellerId: string;
  isOpen: boolean;
  onClose: () => void;
  /** Without it all is well, and the person has read that. */
  onOutcome: (outcome: Outcome) => void;
}

/** Asks who may see the cards, and publishes them. */
export function ShowSheet({ isOpen, onClose, ids, ...props }: ShowSheetProps) {
  return (
    <Sheet title={`Publish ${count(ids.length)}`} isOpen={isOpen} onClose={onClose}>
      <Ways {...props} ids={ids} />
    </Sheet>
  );
}

function Ways({ ids, sellerId, onOutcome }: Omit<ShowSheetProps, 'isOpen' | 'onClose'>) {
  const [way, setWay] = useState<Way>('live');
  const { bulk, show } = useShowMany(sellerId);
  const payments = usePayments();
  const { tables } = useCopy();
  const { present } = placesOf(tables, now());
  const table = tables.find((one) => one.show.id === present?.id)?.tableNumber;
  const place = present && `${table ? `${tableText(table)} at` : 'At'} ${present.name}`;
  async function send() {
    const outcome = await show(ids, way);
    if (outcome !== undefined) onOutcome(outcome);
  }
  return (
    <>
      <Choice
        legend="Who can see it?"
        value={way}
        onValue={setWay}
        options={[
          {
            value: 'live',
            label: 'Everyone, for sale now',
            hint: place ?? 'Buyers find it under All cards',
          },
          {
            value: 'next_show',
            label: 'At my next show',
            hint: 'Everyone sees it, with your next booth',
          },
          { value: 'teaser', label: 'Coming soon', hint: 'Everyone sees it, without a price' },
        ]}
      />
      {way === 'teaser' && <p>Open offers for them end.</p>}
      {way === 'next_show' && payments && <p>Open offers to buy them online end.</p>}
      <Refused by={bulk} onAgain={send} />
      <Button kind="main" needsConnection isBusy={bulk.isSending} onTap={send}>
        Publish {count(ids.length)}
      </Button>
    </>
  );
}

/** What somebody can do about a refusal, for one card. `alone`: sell it at the table and do not send it. */
const REPAIRS: Partial<Record<Unshown['reason'], string>> = {
  not_identified: 'Name the card',
  photo_required: 'Take a photo',
  catalog_conflict: 'Open the card',
  removed: 'See why',
};
/** Of each reason. Nobody reads more of them in a sheet. */
const MOST_LINES = 10;
const MAY_BE_ALONE = new Set<string>(['photo_required', 'payments_off', 'payouts_required']);

/** 2 published, 1 not */
export function titleOf({ way, done, refused }: Outcome): string {
  const what = way === 'private' ? 'taken down' : 'published';
  return done === 0 ? `Not ${what}` : `${done} ${what}, ${refused.length} not`;
}

interface OutcomeProps<O> {
  outcome: O;
  sellerId: string;
  /** With undefined it closes. */
  onOutcome: (outcome: Outcome | undefined) => void;
}

/** Which cards were refused, and why. */
export function OutcomeSheet({ outcome, ...props }: OutcomeProps<Outcome | undefined>) {
  return (
    <Sheet
      title={outcome ? titleOf(outcome) : ''}
      isOpen={outcome !== undefined}
      onClose={() => props.onOutcome(undefined)}
    >
      {outcome && <Reasons outcome={outcome} {...props} />}
    </Sheet>
  );
}

function Reasons({ outcome, sellerId, onOutcome }: OutcomeProps<Outcome>) {
  const { items } = useCopy();
  const isOwner = useShop()?.role === 'owner';
  const { bulk, show } = useShowMany(sellerId);
  const look = useSend('GET /v1/items/{itemId}');
  const change = useSend('PATCH /v1/items/{itemId}'); // show() loads the pages again afterwards
  const isHere = useIsHere();
  const { way, done, refused } = outcome;
  const isDown = way === 'private';
  const reasons = [...new Set(refused.map(({ reason }) => reason))];
  const itemOf = (id: string) => items.find((item) => item.id === id);

  /** Nobody has to send these. Then they need neither a photo nor a payout check. */
  async function showAlone(reason: Unshown['reason']): Promise<void> {
    const same = refused.filter((one) => one.reason === reason);
    const isSure = await ask({
      title: `Publish ${count(same.length)} for the booth only?`,
      text: 'Nobody can buy them online then. You can change that on the page of each card.',
      yes: 'Yes, for the booth only',
      no: 'No',
    });
    if (!isSure) return;
    const ready: string[] = [];
    let problem: ApiError | undefined;
    for (const { itemId } of same) {
      const path = { itemId };
      // A colleague can have changed it since this phone has loaded its cards.
      const { answer: item, error: unknown } = await look.send({ path });
      if (item === undefined) {
        problem = unknown;
        break;
      }
      const body = { version: item.version, ships: false };
      const { answer, error } = await change.send({ path, body });
      if (answer === undefined) {
        problem = error;
        break;
      }
      noteSent(itemId, item.version, { ships: false }).state = 'over';
      noteMade(itemId, answer.version);
      await putItem(answer);
      ready.push(itemId);
    }
    if (ready.length === 0) {
      if (problem && !isHere.current) await tellLate(way, refusalText(problem.route, problem).text);
      return;
    }
    const next = await show(ready, way);
    if (next === undefined) return;
    const others = refused.filter(({ itemId }) => !ready.includes(itemId));
    const all = { way, done: done + next.done, refused: [...others, ...next.refused] };
    onOutcome(all.refused.length > 0 ? all : undefined);
    if (all.refused.length === 0) toast(outcomeText(all));
  }

  return (
    <>
      {outcome.done > 0 && <Note kind="good" text={outcomeText(outcome)} />}
      {reasons.map((reason) => {
        const same = refused.filter((one) => one.reason === reason);
        const { text, todo } = reasonText(reason);
        const label = REPAIRS[reason];
        return (
          <section key={reason} className="stack tight">
            <h3 className="reason">
              {count(same.length)} not {isDown ? 'taken down' : 'published'}
            </h3>
            <p>{text}</p>
            <ul className="rows">
              {same.slice(0, MOST_LINES).map(({ itemId, removedItemId }) => (
                <CardRow
                  key={itemId}
                  item={itemOf(itemId) ?? 'Card'}
                  {...(label && { href: `/inventory/${removedItemId ?? itemId}` })}
                >
                  {label && <span className="way-out">{label}</span>}
                </CardRow>
              ))}
            </ul>
            {same.length > MOST_LINES && <p>And {same.length - MOST_LINES} more.</p>}
            {MAY_BE_ALONE.has(reason) && (
              <Button
                needsConnection
                isBusy={bulk.isSending || look.isSending || change.isSending}
                onTap={() => showAlone(reason)}
              >
                For the booth only
              </Button>
            )}
            {todo && isOwner && <Button href={todo.href}>{todo.label}</Button>}
          </section>
        );
      })}
      <Refused by={look} />
      <Refused by={change} />
      <Refused by={bulk} />
      <Button kind="main" onTap={() => onOutcome(undefined)}>
        All right
      </Button>
    </>
  );
}

/** The words that the page of one card has for the same thing. */
function reasonText(code: Unshown['reason']): Refusal {
  const route = 'PATCH /v1/items/{itemId}';
  return refusalText(route, new ApiError(route, 409, { code, message: 'It did not work.' }));
}
