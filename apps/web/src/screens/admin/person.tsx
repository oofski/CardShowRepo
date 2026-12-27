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
import { PLAN_NAMES } from '../shop/plan.tsx';
import { AboutNotice, UNDONE } from './answers.tsx';
import { DECIDED_ABOUT } from './item.tsx';
import { LOCK_EFFECT } from './report.tsx';
import { TakeBack } from './TakeBack.tsx';
import { OutcomeForm, TellForm } from './Tell.tsx';
import { SALE_STATES } from './words.ts';

/** Somebody, by their handle: what we have told them, what they buy and sell, and what an admin can change. */
export default function Person({ id }: { id: string }) {
  const handle = id.toLowerCase();
  const found = useAnswer('GET /v1/admin/users/{handle}', { path: { handle } });
  return (
    <Frame title="Person" back="/admin">
      <div className="narrow stack">
        <Loaded by={found} shapes="page">
          {(user) => (
            <>
              <About user={user} />
              {user.seller && <Shop user={user} seller={user.seller} />}
              {user.openReports === null ? (
                <Note
                  kind="info"
                  text="This is you, or somebody you work with. Another admin has to decide about them."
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

function About({ user }: { user: AdminUser }) {
  const { status, verificationLevel, createdAt, openReports } = user;
  return (
    <section className="panel stack">
      <PersonLine person={user}>
        {status === 'suspended' && <Badge kind="bad">Locked</Badge>}
      </PersonLine>
      <Facts
        facts={[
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

function Decide({ user }: { user: AdminUser }) {
  const { handle, displayName, status, trusted, verificationLevel, seller } = user;
  const [isOpen, setOpen] = useState(false);
  const change = useSend('PATCH /v1/admin/users/{handle}', { refresh: DECIDED_ABOUT });
  const give = useSend('PATCH /v1/admin/sellers/{handle}', { refresh: DECIDED_ABOUT });
  const path = { handle };
  const isLocked = status === 'suspended';
  const act = isLocked ? 'Open the account again' : 'Lock the account';

  async function lock(body: Parameters<typeof change.send>[0]['body'], done: string) {
    const { error } = await change.send({ path, body });
    if (error !== undefined) return;
    toast(done);
    setOpen(false);
  }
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
        <Button needsConnection isBusy={!isOpen && change.isSending} onTap={trust}>
          {trusted ? 'Take the trust back' : 'Trust this seller'}
        </Button>
      )}
      {seller && (
        <Button needsConnection isBusy={give.isSending} onTap={changePlan}>
          Give them a plan
        </Button>
      )}
      {!isOpen && <Refused by={change} />}
      <Refused by={give} />
      <Sheet title={act} isOpen={isOpen} onClose={() => setOpen(false)}>
        {isLocked ? (
          <OutcomeForm
            act={act}
            effect="They can sign in again at once, and everyone sees their cards."
            kind="suspended"
            isKept={false}
            handle={handle}
            by={change}
            onSend={(note) => lock({ status: 'active', note }, 'The account is open again.')}
          />
        ) : (
          <TellForm
            act={act}
            effect={LOCK_EFFECT}
            kind="suspended"
            subject="person"
            handle={handle}
            by={change}
            onSend={(words) => lock({ status: 'suspended', ...words }, 'The account is locked.')}
          />
        )}
      </Sheet>
    </section>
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
