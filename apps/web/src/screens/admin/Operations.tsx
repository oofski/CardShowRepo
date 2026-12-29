'use client';
import { type ReactNode, useState } from 'react';

import type { Answer } from '../../api/call.ts';
import { useAnswer, useList } from '../../api/use-answer.ts';
import { Badge } from '../../parts/Badge.tsx';
import { Button } from '../../parts/Button.tsx';
import { CardRow } from '../../parts/CardRow.tsx';
import { Field } from '../../parts/Field.tsx';
import { Form } from '../../parts/Form.tsx';
import { Icon } from '../../parts/icons.tsx';
import { Loaded } from '../../parts/Loaded.tsx';
import { More } from '../../parts/More.tsx';
import { RELEASES } from '../../releases.ts';
import { go, Link, replace } from '../../router.tsx';
import { useServices } from '../../services.tsx';
import { showDays, timeText } from '../../text/times.ts';
import { useShows } from '../browse/the-show.ts';
import { AboutPerson } from './AboutPerson.tsx';
import { toHandle } from './handle.ts';
import { countText, megabytes } from './numbers.ts';

type Overview = Answer<'GET /v1/admin/overview'>;
type Work = Answer<'GET /v1/admin/operations'>;

/** Whether the servers work, what waits for a person, and the way to everything else. `allShows`: where all of them are. */
export function Operations({ allShows }: { allShows: string | undefined }) {
  const overview = useAnswer('GET /v1/admin/overview', {});
  const operations = useAnswer('GET /v1/admin/operations', {});
  return (
    <div className="dash-parts">
      <div className="dash-two dash-headed">
        <Loaded by={operations} shapes="page">
          {(work) => <Running work={work} />}
        </Loaded>
        <section className="stack tight">
          <h3>What waits for a person</h3>
          <Loaded by={overview}>{(waiting) => <WaitingRows overview={waiting} />}</Loaded>
        </section>
      </div>
      <div className="dash-two dash-headed">
        <FindPerson />
        <Shows allShows={allShows} />
      </div>
      {overview.data && <p className="muted">Your network: {overview.data.yourNetwork}</p>}
    </div>
  );
}

const DATABASE: Record<Work['status']['database'], string> = {
  ok: 'Works',
  read_only: 'Nearly full, so nobody can save',
  down: 'Does not answer',
};
const WORKER = { ok: 'Works', late: 'Has done nothing for five minutes' };
const JOBS = { ok: 'On time', late: 'One is late by more than ten minutes' };

function Running({ work: { status, photos } }: { work: Work }) {
  const { release } = useServices().app;
  const { database, worker, jobs } = status;
  const isFine = [database, worker, jobs].every((part) => part === 'ok');
  const { working, oldestAt, refused, storedBytes } = photos;
  const since = oldestAt === null ? '' : `, the oldest since ${timeText(oldestAt)}`;
  return (
    <section className="stack tight">
      <div className="line start">
        <h3>Is everything running?</h3>
        <Badge kind={isFine ? 'good' : 'bad'}>{isFine ? 'Yes' : 'No'}</Badge>
      </div>
      <dl className="panel facts">
        <Part name="Database" isFine={database === 'ok'}>
          {DATABASE[database]}
        </Part>
        <Part name="Work in the background" isFine={worker === 'ok'}>
          {WORKER[worker]}
        </Part>
        <Part name="Jobs" isFine={jobs === 'ok'}>
          {JOBS[jobs]}
        </Part>
        <div>
          <dt>Photos that are being made</dt>
          <dd>{working === 0 ? 'None' : `${countText(working)}${since}`}</dd>
        </div>
        <div>
          <dt>Photos refused in the last 7 days</dt>
          <dd>{countText(refused)}</dd>
        </div>
        <div>
          <dt>Space that photos take</dt>
          <dd>{megabytes(storedBytes)}</dd>
        </div>
        <div>
          <dt>Version that is live</dt>
          <dd>
            {RELEASES[0].version}, build {release.slice(0, 7)}
          </dd>
        </div>
      </dl>
      <Link className="out" href="/whats-new">
        What's new in this version
      </Link>
    </section>
  );
}

function Part({ name, isFine, children }: { name: string; isFine: boolean; children: ReactNode }) {
  return (
    <div>
      <dt>{name}</dt>
      <dd className={isFine ? 'dash-state' : 'dash-state dash-wrong'}>
        <Icon name={isFine ? 'check' : 'warning'} />
        {children}
      </dd>
    </div>
  );
}

function WaitingRows({ overview: { waiting, typedCards } }: { overview: Overview }) {
  return (
    <>
      <ul className="rows">
        <Waiting title="Reports" href="/admin/reports" what={waiting.reports} />
        <Waiting title="Answers to our messages" href="/admin/answers" what={waiting.answers} />
        <Waiting title="Problems with sales" href="/admin/disputes" what={waiting.disputes} />
        <CardRow item="Cards that nobody has checked" href="/admin/cards">
          <span>{typedCards.toLocaleString('en-US')}</span>
        </CardRow>
        <CardRow item="Waitlist" href="/admin/waitlist">
          <span>Who wants to hear when we open</span>
        </CardRow>
      </ul>
      {waiting.sellers.count > 0 && <ClosedSellers />}
    </>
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
      <h3>Stripe has closed their account</h3>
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
    <section className="stack tight">
      <h3>People</h3>
      <div className="panel">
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
      </div>
    </section>
  );
}

/** So many stand on the page. What comes below them would be far away otherwise. */
const FIRST_SHOWS = 4;

function Shows({ allShows }: { allShows: string | undefined }) {
  const { list, shows } = useShows();
  const isShort = allShows !== undefined;
  const isMore = shows.length > FIRST_SHOWS || list.hasMore;
  return (
    <section className="stack tight">
      <h3>Shows</h3>
      <Loaded by={list}>
        {() =>
          shows.length > 0 && (
            <ul className="rows">
              {(isShort ? shows.slice(0, FIRST_SHOWS) : shows).map((show) => (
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
      {!isShort && <More list={list} />}
      <div className="two">
        {isShort && isMore && <Button onTap={() => replace(allShows)}>All shows</Button>}
        <Button kind="second" icon="plus" href="/admin/shows/new">
          Add a show
        </Button>
      </div>
    </section>
  );
}
