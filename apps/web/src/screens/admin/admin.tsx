'use client';
import { useState } from 'react';

import type { Answer } from '../../api/call.ts';
import { useAnswer, useList } from '../../api/use-answer.ts';
import { Button } from '../../parts/Button.tsx';
import { CardRow } from '../../parts/CardRow.tsx';
import { Field } from '../../parts/Field.tsx';
import { Form } from '../../parts/Form.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Loaded } from '../../parts/Loaded.tsx';
import { More } from '../../parts/More.tsx';
import { go } from '../../router.tsx';
import { showDays, timeText } from '../../text/times.ts';
import { useShows } from '../browse/the-show.ts';
import { AboutPerson } from './AboutPerson.tsx';
import { toHandle } from './handle.ts';

type Overview = Answer<'GET /v1/admin/overview'>;

/** What waits for an admin, and the way to everything else. */
export default function Admin() {
  const overview = useAnswer('GET /v1/admin/overview', {});
  return (
    <Frame title="Admin" back="/account">
      <div className="narrow stack">
        <Loaded by={overview}>
          {({ waiting, typedCards, yourNetwork }) => (
            <>
              <ul className="rows">
                <Waiting title="Reports" href="/admin/reports" what={waiting.reports} />
                <Waiting
                  title="Answers to our messages"
                  href="/admin/answers"
                  what={waiting.answers}
                />
                <Waiting
                  title="Problems with sales"
                  href="/admin/disputes"
                  what={waiting.disputes}
                />
                <CardRow item="Cards that nobody has checked" href="/admin/cards">
                  <span>{typedCards.toLocaleString('en-US')}</span>
                </CardRow>
                <CardRow item="Waitlist" href="/admin/waitlist">
                  <span>Who wants to hear when we open</span>
                </CardRow>
              </ul>
              {waiting.sellers.count > 0 && <ClosedSellers />}
              <FindPerson />
              <Shows />
              <p className="muted">Your network: {yourNetwork}</p>
            </>
          )}
        </Loaded>
      </div>
    </Frame>
  );
}

interface WaitingProps {
  title: string;
  href: string;
  what: Overview['waiting']['reports'];
}

function Waiting({ title, href, what: { count, oldestAt } }: WaitingProps) {
  const age = oldestAt === null ? '' : `, the oldest since ${timeText(oldestAt)}`;
  return (
    <CardRow item={title} href={href}>
      <span>{count === 0 ? 'Nothing waits' : `${count.toLocaleString('en-US')}${age}`}</span>
    </CardRow>
  );
}

/** Nothing in the app ends this, so somebody has to know of it. */
function ClosedSellers() {
  const list = useList('GET /v1/admin/sellers', { query: { show: 'needs_us' } });
  return (
    <section className="panel stack tight">
      <h2>Stripe has closed their account</h2>
      <p>They cannot be paid, and only we can help. The RUNBOOK says how.</p>
      <Loaded by={list}>
        {(pages) =>
          pages
            .flatMap(({ sellers }) => sellers)
            .map((one) => <AboutPerson key={one.handle} person={one} />)
        }
      </Loaded>
      <More list={list} />
    </section>
  );
}

function FindPerson() {
  const [text, setText] = useState('');
  const handle = toHandle(text);
  return (
    <section className="panel">
      <Form onSend={() => handle !== '' && go(`/admin/people/${handle}`)}>
        <Field
          label="Find a person"
          hint="By the short name with the @"
          autoCapitalize="none"
          value={text}
          onValue={setText}
        />
        <Button kind="second" isSubmit isDisabled={handle === ''}>
          Find
        </Button>
      </Form>
    </section>
  );
}

function Shows() {
  const { list, shows } = useShows();
  return (
    <section className="stack tight">
      <h2>Shows</h2>
      <Button kind="second" icon="plus" href="/admin/shows/new">
        Add a show
      </Button>
      <Loaded by={list}>
        {() =>
          shows.length > 0 && (
            <ul className="rows">
              {shows.map((show) => (
                <CardRow key={show.id} item={show.name} href={`/shows/${show.id}/manage`}>
                  <span className="muted">
                    {show.city}, {show.region} · {showDays(show.days)}
                  </span>
                  {show.isCancelled && <span>Cancelled</span>}
                </CardRow>
              ))}
            </ul>
          )
        }
      </Loaded>
      <More list={list} />
    </section>
  );
}
