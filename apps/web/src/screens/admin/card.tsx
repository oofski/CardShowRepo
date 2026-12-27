'use client';
import { useState } from 'react';

import type { Input, ReadRoute } from '../../api/call.ts';
import { problemsOf } from '../../api/refusals.ts';
import type { AdminCard, Card } from '../../api/schema.ts';
import { useAnswer } from '../../api/use-answer.ts';
import { useSend } from '../../api/use-send.ts';
import { ask, choose } from '../../parts/ask.tsx';
import { Button } from '../../parts/Button.tsx';
import { type CardDraft, CardFields, toCard } from '../../parts/CardFields.tsx';
import { CardRow } from '../../parts/CardRow.tsx';
import { Form } from '../../parts/Form.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Loaded } from '../../parts/Loaded.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { toast } from '../../parts/toast.tsx';
import { usePayments } from '../../person.tsx';
import { replace } from '../../router.tsx';
import { cardName } from '../../text/card-name.ts';

const ROUTE = 'GET /v1/admin/cards/{cardId}';
const REFRESH = [
  ROUTE,
  'GET /v1/admin/cards',
  'GET /v1/admin/overview',
] as const satisfies ReadRoute[];

/** One card of the catalog. Whoever corrects it here corrects it for every seller. */
export default function CatalogCard({ id }: { id: string }) {
  const found = useAnswer(ROUTE, { path: { cardId: id } });
  return (
    <Frame title="Card of the catalog" back="/admin/cards">
      <div className="narrow stack">
        <Loaded by={found} shapes="page">
          {(one) => (
            <>
              <About one={one} />
              {/* Begins anew with what somebody else has saved meanwhile. */}
              <Correct key={JSON.stringify(one.card)} one={one} />
              <Similar one={one} />
            </>
          )}
        </Loaded>
      </div>
    </Frame>
  );
}

const nameOf = (card: Card): string => cardName({ card }).spoken;
const copies = (count: number) => `${count} ${count === 1 ? 'copy' : 'copies'}`;

function About({ one: { card, items, published, joined } }: { one: AdminCard }) {
  const { line1, line2, line3 } = cardName({ card });
  return (
    <section className="panel stack tight">
      <h2>{line1}</h2>
      <p>{[line2, line3].filter(Boolean).join(' · ')}</p>
      <p className="muted">
        Sellers have {copies(items)}, and show {published}.
      </p>
      <p>{card.source === 'seller' ? 'Nobody has checked it yet.' : 'It is checked.'}</p>
      {joined.length > 0 && (
        <p className="muted">
          {joined.length === 1 ? 'Another card was' : `${joined.length} cards were`} joined to it.
        </p>
      )}
    </section>
  );
}

/**
 * Only an admin can know this, and the API asks for it: with a card that keeps the old name, whoever looks for that one
 * still means it. true is the careful answer, because nobody can bring back who looked for what.
 */
async function isOldNameReal(old: string): Promise<boolean | undefined> {
  const answer = await choose({
    title: 'Is there also a real card with the old name?',
    text: `The old name is: ${old}. If there is such a card, whoever looks for it goes on looking for it. If the old name was a mistake, they look for the right card from now on. That cannot be taken back.`,
    options: [
      { value: 'yes', label: 'Yes, there is one' },
      { value: 'no', label: 'No, it was a mistake' },
      { value: 'unsure', label: 'I am not sure' },
    ],
  });
  return answer && answer !== 'no';
}

/** Two entries for one card. This one goes away, and the other one stays. */
function useJoin(from: Card) {
  const join = useSend('POST /v1/admin/cards/{cardId}/join', { refresh: REFRESH });
  async function joinTo(into: Card) {
    const isSure = await ask({
      title: 'Are these two the same card?',
      text: `${nameOf(from)} goes away, and its copies get this name: ${nameOf(into)}. Only somebody who works on the database can undo that.`,
      yes: 'Join them',
      no: 'Go back',
      careful: true,
    });
    if (!isSure) return;
    const oldNameExists = await isOldNameReal(nameOf(from));
    if (oldNameExists === undefined) return;
    const { answer } = await join.send({
      path: { cardId: from.id },
      body: { intoCardId: into.id, oldNameExists },
    });
    if (answer === undefined) return;
    toast('They are one card now.');
    replace(`/admin/cards/${answer.card.id}`);
  }
  return { join, joinTo };
}

const draftOf = ({ id: _id, source: _source, makerCode, ...card }: Card): CardDraft => ({
  ...card,
  makerCode: makerCode ?? '',
  isAutograph: card.isAutograph ?? false,
  isRookie: card.isRookie ?? false,
});

function Correct({ one: { card } }: { one: AdminCard }) {
  const [draft, setDraft] = useState(() => draftOf(card));
  const payments = usePayments();
  const correct = useSend('PATCH /v1/admin/cards/{cardId}', { refresh: REFRESH });
  const { join, joinTo } = useJoin(card);
  const isSame = JSON.stringify(draft) === JSON.stringify(draftOf(card));
  const other = useAnswer(ROUTE, otherOf(correct.error));

  async function save(oldNameExists?: boolean): Promise<void> {
    const typed = toCard(draft);
    if (typed === undefined) return;
    const body: Input<'PATCH /v1/admin/cards/{cardId}'>['body'] = {
      ...typed,
      // A box without a tick also stands for what nobody has said yet, and that stays so.
      isAutograph: draft.isAutograph || (card.isAutograph === null ? null : false),
      isRookie: draft.isRookie || (card.isRookie === null ? null : false),
      ...(oldNameExists !== undefined && { oldNameExists }),
    };
    const { error } = await correct.send({ path: { cardId: card.id }, body });
    if (error === undefined) toast('Saved.');
    else if (needsAnswer(error)) {
      const answer = await isOldNameReal(nameOf(card));
      if (answer !== undefined) await save(answer);
    }
  }
  return (
    <section className="panel stack">
      <h2>Is something wrong?</h2>
      <Form onSend={() => save()} error={correct.error}>
        <CardFields
          value={draft}
          onChange={setDraft}
          problems={(name) => problemsOf(correct.error)(`/${name}`)}
        />
        {!isSame && (
          <p>
            Every seller who has this card gets the new name. With another name, open offers
            {payments && ' and bids'} for it end.
          </p>
        )}
        {!needsAnswer(correct.error) && !other.data && <Refused by={correct} />}
        <Button
          kind="main"
          isSubmit
          needsConnection
          isBusy={correct.isSending || join.isSending}
          isDisabled={isSame && card.source !== 'seller'}
        >
          {isSame ? 'It is right as it is' : 'Save'}
        </Button>
      </Form>
      {other.data && (
        <>
          <p>
            <b>There is a card with this name already.</b> {nameOf(other.data.card)}
          </p>
          <Button kind="second" needsConnection onTap={() => joinTo(other.data?.card ?? card)}>
            Join the two
          </Button>
        </>
      )}
      <Refused by={join} />
    </section>
  );
}

type Refusal = ReturnType<typeof useSend>['error'];

/** The name is another one now, and the API wants to know what the old one means. */
const needsAnswer = (error: Refusal): boolean =>
  error?.details?.some(({ path, issue }) => path === '/oldNameExists' && issue === 'required') ??
  false;

/** Which card has the name already. */
function otherOf(error: Refusal): Input<typeof ROUTE> | 'skip' {
  const cardId = error?.code === 'same_card' ? error.details?.[0]?.issue : undefined;
  return cardId === undefined ? 'skip' : { path: { cardId } };
}

function Similar({ one: { card, similar } }: { one: AdminCard }) {
  const { join, joinTo } = useJoin(card);
  if (similar.length === 0) return null;
  return (
    <section className="stack tight">
      <h2>Could it be one of these?</h2>
      <p>If two of them are the same card, join them. This one goes away then.</p>
      <Refused by={join} />
      <ul className="rows">
        {similar.map((other) => (
          <CardRow
            key={other.id}
            item={{ card: other }}
            href={`/admin/cards/${other.id}`}
            end={
              <Button needsConnection isBusy={join.isSending} onTap={() => joinTo(other)}>
                Join<span className="sr"> with {nameOf(other)}</span>
              </Button>
            }
          />
        ))}
      </ul>
    </section>
  );
}
