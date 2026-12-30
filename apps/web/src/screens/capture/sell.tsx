'use client';
import { useState } from 'react';

import { useAnswer } from '../../api/use-answer.ts';
import { useSend } from '../../api/use-send.ts';
import { now } from '../../api/clock.ts';
import { peek } from '../../capture/passed-on.ts';
import { useCopy } from '../../offline/copy.ts';
import { useWaiting } from '../../offline/waiting.ts';
import { Button } from '../../parts/Button.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Note } from '../../parts/Note.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { WorkingFor } from '../../parts/WorkingFor.tsx';
import { chooseSide, type Shop, useMe, useSettings, useShop } from '../../person.tsx';
import { go, Link } from '../../router.tsx';
import { testing } from '../../world.ts';
import { AskForNews } from '../people/AskForNews.tsx';
import { linesOf } from '../stock/stock.ts';
import './sell.css';

/** How cards come into the shop, and how somebody gets a shop. */
export default function Sell() {
  const shop = useShop();
  return (
    <Frame title="Sell">
      <div className="stack narrow">
        <WorkingFor />
        {shop === undefined ? <NoShop /> : <Ways shop={shop} />}
        <Button kind="second" icon="search" href="/look-up">
          Look up a slab
          <small>Only to look. Nothing is saved</small>
        </Button>
        <Invites />
      </div>
    </Frame>
  );
}

function NoShop() {
  const open = useSend('POST /v1/seller', { refresh: ['GET /v1/me'] });
  const free = useSettings()?.plans[0]?.publishedItemLimit;
  const send = async () => {
    const { answer } = await open.send({});
    // They are a seller by themselves then, also when they had chosen something else in a team of before. A test buyer stays
    // one until they choose, because the bar above the page says so.
    if (answer !== undefined && testing() === undefined) chooseSide('seller', true);
  };
  return (
    <div className="panel stack">
      <h2>Sell your cards</h2>
      <p>
        It is free. {typeof free === 'number' && `You can publish ${free} cards at the same time.`}
      </p>
      <Refused by={open} onAgain={send} />
      <Button kind="main" isBusy={open.isSending} onTap={send}>
        Open my shop
      </Button>
      <Button kind="second" icon="collection" href="/collection">
        Only show my collection
        <small>Nothing is for sale there, and it needs no shop</small>
      </Button>
    </div>
  );
}

function Ways({ shop: { sellerId } }: { shop: Shop }) {
  const copy = useCopy();
  const waiting = useWaiting();
  const today = new Date(now()).toDateString();
  const added = waiting.filter(
    (entry) =>
      entry.kind === 'add' &&
      entry.sellerId === sellerId &&
      new Date(entry.madeAt).toDateString() === today,
  ).length;
  const unnamed = linesOf(copy, waiting, sellerId, now()).filter(
    ({ isUnnamed, sale }) => isUnnamed && sale === undefined,
  ).length;
  const isNew = copy.loadedAt > 0 && copy.items.length === 0 && added === 0;
  /** Looked up before there was a shop. */
  const [passedOn, setPassedOn] = useState(peek);
  return (
    <>
      {passedOn && (
        <Note
          kind="info"
          text={`${passedOn.grader} ${passedOn.certNumber} waits.`}
          action={{
            label: 'Add it now',
            onTap: () => {
              const slab = peek(); // its hour can be over while this page is open
              setPassedOn(slab);
              if (slab) go('/sell/scan');
            },
          }}
        />
      )}
      <div className="stack tight">
        <Button kind="main" icon="camera" href="/sell/photo">
          Take a picture
          <small>Any card, graded or not</small>
        </Button>
        <div className="scan-areas stack tight">
          <Button kind="second" icon="scan" href="/sell/scan">
            Scan a slab
            <small>Reads the certificate number of a graded card</small>
          </Button>
          <Button kind="second" icon="box" href="/sell/scan?what=box">
            Scan a sealed box
            <small>Reads the barcode on the box</small>
          </Button>
        </div>
        <Button kind="second" icon="plus" href="/sell/type">
          Type it in
        </Button>
        <Button kind="second" icon="grid" href="/sell/import">
          Add a list
          <small>Faster for many cards</small>
        </Button>
      </div>
      {added > 0 && (
        <p>
          <b>{added}</b> added today with this phone.
        </p>
      )}
      {unnamed > 0 && (
        <Note
          kind="info"
          text={`${unnamed} of your cards ${unnamed === 1 ? 'has' : 'have'} no name yet. Buyers see a card when it has one.`}
          action={{ label: 'Name them', href: '/inventory?show=unnamed' }}
        />
      )}
      {isNew && <Next />}
      {added > 0 && <AskForNews after="item" />}
    </>
  );
}

/** For somebody who has just opened their shop. */
function Next() {
  const { data } = useAnswer('GET /v1/seller/booths', {});
  if (data === undefined || data.booths.length > 0) return null;
  return (
    <Note
      kind="info"
      text="Where are you next? Add your booth, and buyers at the show find your cards."
      action={{ label: 'Add my booth', href: '/seller/tables' }}
    />
  );
}

/** Somebody wants this person on their team. */
function Invites() {
  const me = useMe();
  // The API tells it only to people who have confirmed both, and asks them to do it. Nobody wants that at a mere look.
  const [isAsked, setAsked] = useState(false);
  const mayAsk = isAsked || (me !== undefined && me.verificationLevel > 0);
  const { data, error, reload, route } = useAnswer('GET /v1/invites', mayAsk ? {} : 'skip');
  const accept = useSend('POST /v1/invites/{inviteId}/accept', {
    refresh: ['GET /v1/me', 'GET /v1/invites'],
  });
  /** The handle of the shop. */
  const [joining, setJoining] = useState<string>();
  // The same tap may have worked and got no answer, and then the invite is used. The app is just looking.
  const isIn = me?.sellers.some(({ seller }) => seller.handle === joining) ?? false;
  const isDone = accept.error?.code === 'not_found' && (isIn || accept.isSending);
  if (!mayAsk) {
    return (
      <p>
        Were you asked to join a team? <Button onTap={() => setAsked(true)}>Show my invites</Button>
      </p>
    );
  }
  return (
    <>
      {isAsked && <Refused by={{ route, error, reload }} />}
      {isAsked && data?.invites.length === 0 && <p>Nobody has invited you yet.</p>}
      {data?.invites.map(({ id, sellerName, sellerHandle }) => (
        <section key={id} className="panel stack tight">
          <p>
            <b>{sellerName}</b> <Link href={`/sellers/${sellerHandle}`}>@{sellerHandle}</Link> wants
            you on their team.
          </p>
          <Button
            kind="main"
            isBusy={accept.isSending}
            onTap={() => {
              setJoining(sellerHandle);
              return accept.send({ path: { inviteId: id } });
            }}
          >
            Join
          </Button>
        </section>
      ))}
      {!isDone && <Refused by={accept} />}
    </>
  );
}
