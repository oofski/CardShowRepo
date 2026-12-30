'use client';
import { useState } from 'react';

import type { Answer } from '../../api/call.ts';
import { problemsOf } from '../../api/refusals.ts';
import { useAnswer, useList } from '../../api/use-answer.ts';
import { useSend } from '../../api/use-send.ts';
import { Button } from '../../parts/Button.tsx';
import { CardRow } from '../../parts/CardRow.tsx';
import { Empty } from '../../parts/Empty.tsx';
import { MoneyField } from '../../parts/Field.tsx';
import { Form } from '../../parts/Form.tsx';
import { Loaded } from '../../parts/Loaded.tsx';
import { More } from '../../parts/More.tsx';
import { Price } from '../../parts/Price.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { toast } from '../../parts/toast.tsx';
import { useAddress } from '../../router.tsx';
import { money } from '../../text/money.ts';
import { tableText } from '../../text/place.ts';
import { AskForNews } from '../people/AskForNews.tsx';
import { TILES } from './filters.ts';
import { useTheShow } from './the-show.ts';
import { Tiles } from './Tiles.tsx';
import { WantSheet, WHO_SEES } from './WantSheet.tsx';

type Want = Answer<'GET /v1/wants'>['wants'][number];

const LIST = '/watching?tab=wants';

/** What somebody looks for, and what we found of it. Some of that can still be "Coming soon". */
export function Wants() {
  const showId = useAddress().query.get('showId');
  return showId === null ? <WantList /> : <WalkAlong showId={showId} />;
}

function WantList() {
  const wants = useList('GET /v1/wants', {});
  const matches = useList('GET /v1/wants/matches', { query: { limit: TILES } });
  const { show } = useTheShow();
  const [isAdding, setAdding] = useState(false);
  const [changing, setChanging] = useState<Want>();
  const found = (matches.data ?? []).flatMap((page) => page.matches);
  return (
    <div className="stack">
      <div className="line">
        <p className="muted">{WHO_SEES}</p>
        <Button icon="plus" kind="second" onTap={() => setAdding(true)}>
          Add a card
        </Button>
      </div>
      {found.length > 0 && (
        <section className="stack tight">
          <h2>What we found</h2>
          {show && (
            <Button icon="pin" href={`${LIST}&showId=${show.id}`}>
              Walk along at {show.name}
            </Button>
          )}
          <Tiles listings={found.map(({ listing }) => listing)} />
          <More list={matches} />
        </section>
      )}
      <Loaded by={wants}>
        {(pages) => {
          const all = pages.flatMap((page) => page.wants);
          if (all.length === 0) {
            return (
              <Empty text="Add a card that you look for, and we tell you when one is for sale." />
            );
          }
          return (
            <section className="stack tight">
              <h2>What you look for</h2>
              <ul className="rows">
                {all.map((want) => (
                  <CardRow key={want.id} item={want.title} onTap={() => setChanging(want)}>
                    <span className="muted">{copyText(want)}</span>
                    {want.offered.count > 0 && <span>{want.offered.count} found</span>}
                  </CardRow>
                ))}
              </ul>
              <More list={wants} />
              <AskForNews after="want" />
            </section>
          );
        }}
      </Loaded>
      <WantSheet isOpen={isAdding} onClose={() => setAdding(false)} />
      <Sheet
        title={changing?.title ?? ''}
        isOpen={changing !== undefined}
        onClose={() => setChanging(undefined)}
      >
        {changing && <ChangeWant want={changing} onDone={() => setChanging(undefined)} />}
      </Sheet>
    </div>
  );
}

/** Any copy, up to $400. The title says the grade already. */
function copyText({ copy, grader, maxPriceCents }: Want): string {
  const which = { any: 'Any copy, ', raw: 'Not graded, ', slab: grader ? '' : 'In a slab, ' }[copy];
  const price = maxPriceCents === null ? 'any price' : `up to ${money(maxPriceCents)}`;
  return which + (which === '' ? price.charAt(0).toUpperCase() + price.slice(1) : price);
}

const CHANGED = ['GET /v1/wants', 'GET /v1/wants/matches'] as const;

/** Another card or another grade is a new entry. */
function ChangeWant({ want, onDone }: { want: Want; onDone: () => void }) {
  const [cents, setCents] = useState<number | null | undefined>(want.maxPriceCents);
  const change = useSend('PATCH /v1/wants/{wantId}', { refresh: CHANGED });
  const stop = useSend('DELETE /v1/wants/{wantId}', { refresh: CHANGED });
  const path = { wantId: want.id };

  async function save() {
    if (cents === undefined) return;
    const { answer } = await change.send({ path, body: { maxPriceCents: cents } });
    if (answer) onDone();
  }
  async function end() {
    const { error } = await stop.send({ path });
    if (error && error.code !== 'not_found') return;
    toast('It is off your list.');
    onDone();
  }
  return (
    <Form onSend={save} error={change.error}>
      <p>{copyText(want)}</p>
      <MoneyField
        label="Up to"
        cents={cents}
        onCents={setCents}
        hint="Empty: any price"
        problem={problemsOf(change.error)('/maxPriceCents')}
      />
      <Refused by={change} onAgain={save} />
      <Button kind="main" isSubmit isBusy={change.isSending} needsConnection>
        Save
      </Button>
      {want.cardId !== null && (
        <Button href={`/cards/${want.cardId}`}>All copies of this card</Button>
      )}
      <Refused by={stop} onAgain={end} />
      <Button icon="trash" isBusy={stop.isSending} onTap={end} needsConnection>
        Stop looking
      </Button>
    </Form>
  );
}

/** Everything from the list that is at one show, in the order of the tables. */
function WalkAlong({ showId }: { showId: string }) {
  const found = useAnswer('GET /v1/wants/matches', { query: { showId } });
  return (
    <div className="stack">
      <Button icon="back" href={LIST}>
        My want list
      </Button>
      <Loaded by={found}>
        {({ matches }) =>
          matches.length === 0 ? (
            <Empty text="Nothing from your list is at this show." />
          ) : (
            <>
              <p className="muted">In the order of the booths.</p>
              <ul className="rows">
                {matches.map(({ listing }) => {
                  const booth = listing.booths.find(({ show }) => show.id === showId);
                  return (
                    <CardRow
                      key={listing.id}
                      item={listing}
                      photo={listing.photo?.thumbnail ?? null}
                      cut={listing.photo?.cut}
                      hasBadges
                      href={`/items/${listing.id}`}
                    >
                      <Price price={listing.price} />
                      <span>
                        {booth?.tableNumber ? tableText(booth.tableNumber) : 'Booth not known yet'},{' '}
                        {listing.seller.displayName} @{listing.seller.handle}
                      </span>
                    </CardRow>
                  );
                })}
              </ul>
            </>
          )
        }
      </Loaded>
    </div>
  );
}
