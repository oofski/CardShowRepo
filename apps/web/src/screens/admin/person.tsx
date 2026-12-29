'use client';
import './admin.css';

import { type ReactNode, useState } from 'react';

import type { AdminUser } from '../../api/schema.ts';
import { useAnswer } from '../../api/use-answer.ts';
import { useSend } from '../../api/use-send.ts';
import { ask, choose } from '../../parts/ask.tsx';
import { Badge } from '../../parts/Badge.tsx';
import { Button } from '../../parts/Button.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Loaded } from '../../parts/Loaded.tsx';
import { Note } from '../../parts/Note.tsx';
import { PersonLine } from '../../parts/PersonLine.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { toast } from '../../parts/toast.tsx';
import { usePayments } from '../../person.tsx';
import { money } from '../../text/money.ts';
import { dayText, timeText } from '../../text/times.ts';
import { collectionHref } from '../collection/words.ts';
import { phoneText } from '../people/contact.ts';
import { PLAN_NAMES } from '../shop/plan-names.ts';
import { AboutNotice, UNDONE } from './AboutNotice.tsx';
import { DECIDED_ABOUT, LOCK_EFFECT } from './decisions.ts';
import { TakeBack } from './TakeBack.tsx';
import { OutcomeForm, TellForm, type Words } from './Tell.tsx';
import { SALE_STATES } from './words.ts';

const CHANGE = 'PATCH /v1/admin/users/{handle}';

/** Somebody, by their handle: what we have told them, what they buy and sell, and what an admin can change. */
export default function Person({ id }: { id: string }) {
  const handle = id.toLowerCase();
  const found = useAnswer('GET /v1/admin/users/{handle}', { path: { handle } });
  return (
    <Frame title="Person" back="/admin/people">
      <div className="narrow stack">
        <Loaded by={found} shapes="page">
          {(user) => (
            <>
              <About user={user} />
              {user.seller && <Shop user={user} seller={user.seller} />}
              {user.collection && <Collection handle={handle} cards={user.collection.cards} />}
              {user.openReports === null ? (
                <Note
                  kind="info"
                  text="This is you, somebody you work with, or somebody whom you have reported. Another admin has to decide about them."
                />
              ) : (
                <Decide user={user} />
              )}
              <Sales user={user} />
              <Notices user={user} />
            </>
          )}
        </Loaded>
      </div>
    </Frame>
  );
}

const LEVELS = [
  'Email or phone is not confirmed',
  'Email and phone are confirmed',
  'Stripe has checked who they are',
  'Trusted by us',
];

function Facts({ facts }: { facts: readonly (readonly [string, ReactNode])[] }) {
  return (
    <dl className="facts">
      {facts.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Only what they have confirmed gets here from the sign-in, and it can lose that again. */
function Contact({ text, isConfirmed }: { text: string | null; isConfirmed: boolean }) {
  if (text === null) return 'None that is confirmed';
  return (
    <>
      <span className="admin-contact">{text}</span>{' '}
      <Badge kind={isConfirmed ? 'good' : 'warn'}>
        {isConfirmed ? 'Confirmed' : 'Not confirmed'}
      </Badge>
    </>
  );
}

function About({ user }: { user: AdminUser }) {
  const { status, verificationLevel, createdAt, openReports } = user;
  const { email, emailConfirmed, phone, phoneConfirmed } = user;
  return (
    <section className="panel stack">
      <PersonLine person={user}>
        {status === 'suspended' && <Badge kind="bad">Locked</Badge>}
      </PersonLine>
      <Facts
        facts={[
          ['Email', <Contact key="email" text={email} isConfirmed={emailConfirmed} />],
          [
            'Phone number',
            <Contact key="phone" text={phone && phoneText(phone)} isConfirmed={phoneConfirmed} />,
          ],
          ['With us since', dayText(createdAt)],
          ['Checked', LEVELS[verificationLevel] ?? String(verificationLevel)],
          ...(openReports === null ? [] : [['Open reports', String(openReports)] as const]),
        ]}
      />
    </section>
  );
}

const PAYOUT_NEEDS = {
  details: 'Stripe needs more from them',
  review: 'Stripe looks at it',
  support: 'Stripe has closed the account',
};

function Shop({
  user: { handle },
  seller,
}: {
  user: AdminUser;
  seller: NonNullable<AdminUser['seller']>;
}) {
  const payments = usePayments();
  const { plan, payouts, published, completedOnlineSales, disputesLost, bankCases, rating } =
    seller;
  const { enabled, need } = payouts;
  const hasOnline = payments || enabled || need !== null || completedOnlineSales > 0;
  return (
    <section className="panel stack">
      <h2>Their shop</h2>
      <Facts
        facts={[
          ['Plan', PLAN_NAMES[plan]],
          ['Cards shown', String(published)],
          ['Stars', rating ? `${rating.average} (${rating.count})` : 'No ratings yet'],
          ...(hasOnline
            ? ([
                ['Payouts', need ? PAYOUT_NEEDS[need] : enabled ? 'Ready' : 'Not begun'],
                ['Sold online', String(completedOnlineSales)],
                ['Ended with money back', String(disputesLost)],
                ['Asked for by a bank', String(bankCases)],
              ] as const)
            : []),
        ]}
      />
      <Button href={`/sellers/${handle}`}>See the shop as everyone does</Button>
    </section>
  );
}

function Collection({ handle, cards }: { handle: string; cards: number }) {
  return (
    <section className="panel stack">
      <h2>Their collection</h2>
      <Facts facts={[['Cards that everyone sees', String(cards)]]} />
      <Button href={collectionHref(handle)}>See it as everyone does</Button>
    </section>
  );
}

function Decide({ user }: { user: AdminUser }) {
  const { handle, displayName, status, trusted, verificationLevel, seller } = user;
  const [isOpen, setOpen] = useState(false);
  const change = useSend(CHANGE, { refresh: DECIDED_ABOUT });
  const give = useSend('PATCH /v1/admin/sellers/{handle}', { refresh: DECIDED_ABOUT });
  const path = { handle };
  const act = status === 'suspended' ? 'Open the account again' : 'Lock the account';
  const Act = status === 'suspended' ? OpenAgain : Lock;
  const close = () => setOpen(false);

  async function trust() {
    const isSure = await ask({
      title: trusted ? `Trust ${displayName} no more?` : `Trust ${displayName}?`,
      text: trusted
        ? 'They count like every other seller again.'
        : 'They get the highest level. Only do that for somebody whom you know.',
      yes: trusted ? 'Take the trust back' : 'Trust them',
      no: 'Cancel',
    });
    if (!isSure) return;
    const { error } = await change.send({ path, body: { trusted: !trusted } });
    if (error === undefined) toast('Saved.');
  }
  async function changePlan() {
    const plan = await choose({
      title: `Which plan do we give ${displayName}?`,
      text: 'They pay nothing for it. If they pay for one already, that ends with its month.',
      options: [
        { value: 'seller', label: PLAN_NAMES.seller },
        { value: 'team', label: PLAN_NAMES.team },
        { value: 'corporate', label: PLAN_NAMES.corporate },
        { value: 'none', label: 'None, only what they pay for' },
      ],
    });
    if (plan === undefined) return;
    const { error } = await give.send({
      path,
      body: { grantedPlan: plan === 'none' ? null : plan },
    });
    if (error === undefined) toast('Saved.');
  }
  return (
    <section className="stack tight">
      <h2>What do we do?</h2>
      <Button kind="second" needsConnection onTap={() => setOpen(true)}>
        {act}
      </Button>
      {verificationLevel >= 2 && (
        <Button needsConnection isBusy={change.isSending} onTap={trust}>
          {trusted ? 'Take the trust back' : 'Trust this seller'}
        </Button>
      )}
      <Refused by={change} />
      {seller && (
        <Button needsConnection isBusy={give.isSending} onTap={changePlan}>
          Give them a plan
        </Button>
      )}
      <Refused by={give} />
      <Sheet title={act} isOpen={isOpen} onClose={close}>
        <Act handle={handle} act={act} onDone={close} />
      </Sheet>
    </section>
  );
}

interface ActProps {
  handle: string;
  /** What the button says. */
  act: string;
  onDone: () => void;
}

function Lock({ handle, act, onDone }: ActProps) {
  const change = useSend(CHANGE, { refresh: DECIDED_ABOUT });
  async function send(words: Words) {
    const { error } = await change.send({
      path: { handle },
      body: { status: 'suspended', ...words },
    });
    if (error !== undefined) return;
    toast('The account is locked.');
    onDone();
  }
  return (
    <TellForm
      act={act}
      effect={LOCK_EFFECT}
      kind="suspended"
      subject="person"
      handle={handle}
      by={change}
      onSend={send}
    />
  );
}

function OpenAgain({ handle, act, onDone }: ActProps) {
  const change = useSend(CHANGE, { refresh: DECIDED_ABOUT });
  async function send(note: string) {
    const { error } = await change.send({ path: { handle }, body: { status: 'active', note } });
    if (error !== undefined) return;
    toast('The account is open again.');
    onDone();
  }
  return (
    <OutcomeForm
      act={act}
      effect="They can sign in again at once, and everyone sees their cards."
      kind="suspended"
      isKept={false}
      handle={handle}
      by={change}
      onSend={send}
    />
  );
}

function Sales({ user: { sales } }: { user: AdminUser }) {
  if (sales.length === 0) return null;
  return (
    <section className="stack tight">
      <h2>What they buy and sell now</h2>
      <ul className="stack tight">
        {sales.map(({ id, side, title, state, dueAt, amountCents }) => (
          <li key={id} className="panel">
            <p>
              <b>{title}</b>
            </p>
            <p>
              {side === 'buyer' ? 'They buy it' : 'They sell it'} for {money(amountCents)}.{' '}
              {SALE_STATES[state]}.
            </p>
            {dueAt && <p className="muted">This ends {timeText(dueAt)}.</p>}
          </li>
        ))}
      </ul>
    </section>
  );
}

const OUTCOMES = { sent: 'Not answered yet', answered: 'Answered', kept: 'It stays' };

function Notices({ user: { notices, handle } }: { user: AdminUser }) {
  if (notices.length === 0) return null;
  return (
    <section className="stack tight">
      <h2>What we have told them</h2>
      {notices.map((notice) => {
        const { id, kind, status, isYours } = notice;
        return (
          <article key={id} className="panel stack">
            <AboutNotice notice={notice} />
            {status === 'withdrawn' ? (
              <p>
                <b>We have taken it back.</b>
              </p>
            ) : (
              <>
                <p>{OUTCOMES[status]}</p>
                {!isYours && (
                  <TakeBack
                    noticeId={id}
                    kind={kind}
                    handle={handle}
                    act="Take it back"
                    effect={UNDONE[kind]}
                  />
                )}
              </>
            )}
          </article>
        );
      })}
    </section>
  );
}
