'use client';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { ABOUT_ITEMS } from '../../api/about-items.ts';
import type { Answer } from '../../api/call.ts';
import { problemsOf } from '../../api/refusals.ts';
import type { Offer } from '../../api/schema.ts';
import { mayPass } from '../../api/repeat.ts';
import { useAnswer } from '../../api/use-answer.ts';
import { useSend } from '../../api/use-send.ts';
import { putItem } from '../../offline/copy.ts';
import { Button } from '../../parts/Button.tsx';
import { MoneyField } from '../../parts/Field.tsx';
import { Form } from '../../parts/Form.tsx';
import { Loaded, Loading } from '../../parts/Loaded.tsx';
import { Note } from '../../parts/Note.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { toast } from '../../parts/toast.tsx';
import { useShop } from '../../person.tsx';
import { money } from '../../text/money.ts';
import { isFree } from '../capture/free.ts';
import { noteMade, noteRefused, noteSent } from '../capture/own-changes.ts';
import { useOffers } from '../deals/shop-offers.ts';
import { Missing } from './Does.tsx';
import { endedBy } from './rules.ts';

const ITEM = 'GET /v1/items/{itemId}';
type Item = Answer<typeof ITEM>;

interface PriceSheetProps {
  /** The own card. Undefined while the sheet is closed. */
  itemId: string | undefined;
  /** What the others ask, for somebody who thinks about a price. */
  others: string | undefined;
  /** For what the chosen shop has. A lower price can end one of them. */
  offers: readonly Offer[];
  onClose: () => void;
}

/** A new price for an own card, without leaving the page that says what others ask and pay. */
export function PriceSheet({ itemId, onClose, ...rest }: PriceSheetProps) {
  return (
    <Sheet title="Change my price" isOpen={itemId !== undefined} onClose={onClose}>
      {itemId !== undefined && <Fresh itemId={itemId} onClose={onClose} {...rest} />}
    </Sheet>
  );
}

/** The API only changes the version that this person has seen. So the card is asked for when the sheet opens. */
function Fresh({ itemId, offers, ...rest }: PriceSheetProps & { itemId: string }) {
  const item = useAnswer(ITEM, { path: { itemId } });
  const sellerId = useShop()?.sellerId;
  // Somebody can work for two shops, and the page only knows the offers to the one that they have chosen.
  const otherId = item.data?.sellerId === sellerId ? undefined : item.data?.sellerId;
  const theirs = useOffers(otherId);
  return (
    <Loaded by={item}>
      {(found) =>
        theirs.isKnown ? (
          <>
            <PriceForm item={found} offers={otherId ? (theirs.all ?? []) : offers} {...rest} />
            {theirs.by.error && <Missing text="The offers for it did not load." by={theirs.by} />}
          </>
        ) : (
          <Loading onAgain={theirs.by.reload} />
        )
      }
    </Loaded>
  );
}

const textOf = (cents: number | null) => (cents === null ? 'Ask me' : money(cents));

function PriceForm({
  item,
  others,
  offers,
  onClose,
}: Omit<PriceSheetProps, 'itemId'> & { item: Item }) {
  const { id: itemId, version, priceCents, saleState } = item;
  const path = { itemId };
  const queries = useQueryClient();
  const change = useSend('PATCH /v1/items/{itemId}', { refresh: ABOUT_ITEMS });
  const look = useSend(ITEM);
  /** As this person has seen it first. A colleague can change it meanwhile, and then the field says so. */
  const [seen] = useState(priceCents);
  const [cents, setCents] = useState<number | null | undefined>(priceCents);
  const isLocked = saleState !== 'available';
  const lost = endedBy(offers, itemId, cents);

  async function show(latest: Item): Promise<void> {
    queries.setQueryData([ITEM, { path }], latest);
    await putItem(latest);
  }
  async function save(): Promise<void> {
    if (cents === undefined || change.isSending || look.isSending) return;
    if (cents === priceCents) return onClose();
    if (cents === 0 && !(await isFree())) return;
    const body = { priceCents: cents };
    // The page of the card tells its own changes from those of a colleague, so it has to know of this one.
    const sent = noteSent(itemId, version, body);
    let { answer, error } = await change.send({ path, body: { ...body, version } });
    if (answer !== undefined) noteMade(itemId, answer.version);
    else if (error !== undefined && mayPass(error)) sent.state = 'lost';
    else noteRefused(itemId, sent);
    if (error?.code === 'version_conflict') {
      const { answer: latest } = await look.send({ path });
      // The answer to an earlier try got lost, or a colleague wanted the same.
      if (latest?.priceCents === cents) answer = latest;
      else if (latest !== undefined) await show(latest);
    }
    if (answer === undefined) return;
    sent.state = 'over';
    onClose();
    toast(`Your price is ${textOf(answer.priceCents)} now.`);
    await show(answer);
  }
  if (isLocked) {
    const text =
      saleState === 'reserved'
        ? 'Somebody has it on hold. You can change the price when it is free again.'
        : 'It is sold.';
    return <Note kind="info" text={text} />;
  }
  return (
    <Form onSend={save} error={change.error}>
      {others !== undefined && <p>{others}</p>}
      <MoneyField
        label="My price"
        hint="Empty: buyers see “Ask me”"
        cents={cents}
        onCents={setCents}
        problem={problemsOf(change.error)('/priceCents')}
        now={seen === priceCents ? undefined : textOf(priceCents)}
      />
      {lost && (
        <Note
          kind="warn"
          text={
            `${lost.isYourTurn ? 'The offer of' : 'Your offer to'} ${lost.other.displayName} for ` +
            `${money(lost.amountCents)} ends with this price.`
          }
        />
      )}
      <Refused by={change} onAgain={save} />
      <Button kind="main" isSubmit isBusy={change.isSending || look.isSending} needsConnection>
        Save
      </Button>
    </Form>
  );
}
