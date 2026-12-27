'use client';
import { PAID_PLANS, type PaidPlan } from '@app/domain';
import { useState } from 'react';

import type { SellerPlan, Settings, Subscription } from '../../api/schema.ts';
import { useAnswer } from '../../api/use-answer.ts';
import { useSend } from '../../api/use-send.ts';
import { ask } from '../../parts/ask.tsx';
import { Button } from '../../parts/Button.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Loaded } from '../../parts/Loaded.tsx';
import { Note } from '../../parts/Note.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { usePayments, useSettings } from '../../person.tsx';
import { useServices } from '../../services.tsx';
import { money } from '../../text/money.ts';
import { dayText } from '../../text/times.ts';
import { type CameBack, NotOpened, SAYS, useCameBack, useGoToStripe } from './stripe-pages.tsx';

type Offered = Settings['plans'][number];
export const PLAN_NAMES: Record<SellerPlan['plan'], string> = {
  free: 'Free plan',
  seller: 'Seller plan',
  team: 'Team plan',
  corporate: 'Corporate plan',
};

/** Which plan the shop has, and what others cost. Stripe sends people back to this address. */
export default function Plan() {
  const payments = usePayments();
  const back = useCameBack();
  const present = useAnswer('GET /v1/subscriptions', {});
  const { supportEmail } = useServices().app;
  const mail = <a href={`mailto:${supportEmail}`}>{supportEmail}</a>;
  return (
    <Frame title="Plan" back="/account">
      <div className="narrow stack">
        <Loaded by={present} shapes="page">
          {(plan) => (
            <>
              <Outcome back={back} subscription={plan.subscription} />
              <Present plan={plan} />
              {payments && plan.subscription === null && plan.from === 'free' && (
                <Plans present={plan.plan} />
              )}
              <p>Need more? Write to {mail}.</p>
            </>
          )}
        </Loaded>
      </div>
    </Frame>
  );
}

function Present({ plan }: { plan: SellerPlan }) {
  const payments = usePayments();
  const offered = useSettings()?.plans.find((one) => one.plan === plan.plan);
  return (
    <section className="panel stack tight">
      <h2>{PLAN_NAMES[plan.plan]}</h2>
      <p>{shownText(plan)}</p>
      {payments && offered && <p>{feeText(offered)}</p>}
      {plan.from === 'granted' && <p>You have this plan from us, and there is nothing to pay.</p>}
      {plan.subscription && <Paid subscription={plan.subscription} />}
    </section>
  );
}

function shownText({ published: { count, limit } }: SellerPlan): string {
  const verb = count === 1 ? 'is' : 'are';
  if (limit === null) return `${count} of your cards ${verb} shown. There is no limit.`;
  const text = `${count} of ${limit} cards ${verb} shown.`;
  return count > limit ? `${text} They stay, but you cannot show another one.` : text;
}

const feeText = ({ appFeeBps }: Offered): string =>
  appFeeBps === 0
    ? 'Online you only pay what the card payment costs.'
    : `Online you pay ${appFeeBps / 100}% of the price, or what the card payment costs when that is more.`;

/** What has come of the visit to Stripe. The address says "done", and only the plan itself says whether it is. */
function Outcome({
  back: { says, refresh, ask: askStripe },
  subscription,
}: {
  back: CameBack;
  subscription: Subscription | null;
}) {
  const { error, isSending } = refresh;
  if (isSending && !error) return <Note kind="info" text="One moment. We ask Stripe." />;
  if (error?.code === 'payments_off') return null; // what the page shows is all that we know
  if (error) return <Refused by={refresh} onAgain={askStripe} />;
  if (says !== SAYS.bought) return null;
  if (subscription?.state === 'active') {
    return <Note kind="good" text={`You have the ${PLAN_NAMES[subscription.plan]} now.`} />;
  }
  return (
    <Note
      kind="info"
      text="Stripe has told us nothing about a payment yet. That can take a minute."
      action={{ label: 'Look again', onTap: askStripe }}
    />
  );
}

/** Also there while payments are off: what somebody pays for goes on. */
function Paid({ subscription }: { subscription: Subscription }) {
  const { priceCents, state, paidUntil, endsAt, payBefore } = subscription;
  const free = useSettings()?.plans.find(({ plan }) => plan === 'free');
  const goToStripe = useGoToStripe();
  const portal = useSend('POST /v1/subscriptions/portal', { refresh: ['GET /v1/subscriptions'] });
  const cancel = useSend('POST /v1/subscriptions/cancel', {
    refresh: ['GET /v1/subscriptions', 'GET /v1/me'],
  });

  async function open() {
    const { answer } = await portal.send({});
    if (answer) goToStripe(answer.url);
  }
  async function end() {
    const until = paidUntil === null ? 'It ends at once.' : `It runs until ${dayText(paidUntil)}.`;
    const limit = free?.publishedItemLimit;
    const isSure = await ask({
      title: `Cancel the ${PLAN_NAMES[subscription.plan]}?`,
      text:
        `${until} Your cards and your team stay.` +
        (limit ? ` After that you can show ${limit} cards at the same time.` : ''),
      yes: 'Cancel the plan',
      no: 'Keep it',
      careful: true,
    });
    if (isSure) await cancel.send({});
  }
  return (
    <>
      <p>{money(priceCents)} a month.</p>
      {endsAt !== null ? (
        <p>It is cancelled, and ends on {dayText(endsAt)}.</p>
      ) : state === 'active' ? (
        paidUntil && <p>Paid until {dayText(paidUntil)}. Then it goes on for another month.</p>
      ) : (
        <Note
          kind="warn"
          text={
            state === 'past_due' && payBefore
              ? `The last payment did not work. Change your card before ${dayText(payBefore)}, or the plan ends.`
              : 'The last payment did not work, so the plan does not count at the moment. Change your card.'
          }
        />
      )}
      <NotOpened by={portal} onAgain={open} />
      <Refused by={cancel} onAgain={end} />
      <div className="two">
        <Button kind="second" needsConnection isBusy={portal.isSending} onTap={open}>
          Change the plan or the card
        </Button>
        {endsAt === null && (
          <Button needsConnection isBusy={cancel.isSending} onTap={end}>
            Cancel the plan
          </Button>
        )}
      </div>
    </>
  );
}

/** What a seller can buy, from the settings of the API. */
function Plans({ present }: { present: SellerPlan['plan'] }) {
  const plans = useSettings()?.plans.filter(({ plan }) => plan !== present) ?? [];
  const goToStripe = useGoToStripe();
  const buy = useSend('POST /v1/subscriptions', { refresh: ['GET /v1/subscriptions'] });
  const [chosen, setChosen] = useState<PaidPlan>();
  async function choose(plan: PaidPlan) {
    setChosen(plan);
    const { answer } = await buy.send({ body: { plan } });
    if (answer) goToStripe(answer.url);
  }
  return (
    <>
      {plans.map((plan) => (
        <OnePlan key={plan.plan} plan={plan} isBusy={buy.isSending} onChoose={choose} />
      ))}
      <NotOpened by={buy} onAgain={() => chosen && choose(chosen)} />
    </>
  );
}

interface OnePlanProps {
  plan: Offered;
  isBusy: boolean;
  onChoose: (plan: PaidPlan) => Promise<void>;
}

function OnePlan({ plan, isBusy, onChoose }: OnePlanProps) {
  const { monthlyPriceCents, publishedItemLimit, profitReport, profitByShow, staffLogins } = plan;
  const paid = PAID_PLANS.find((one) => one === plan.plan);
  return (
    <section className="panel stack tight">
      <h2>{PLAN_NAMES[plan.plan]}</h2>
      <p>
        <b>
          {monthlyPriceCents === null
            ? 'We agree on a price with you.'
            : `${money(monthlyPriceCents)} a month`}
        </b>
      </p>
      <ul className="stack tight">
        <li>
          {publishedItemLimit === null
            ? 'Show as many cards as you like.'
            : `Show ${publishedItemLimit} cards at the same time.`}
        </li>
        <li>{feeText(plan)}</li>
        {profitReport && <li>See your profit{profitByShow && ', also for each show'}.</li>}
        {staffLogins && <li>Add people to your team.</li>}
      </ul>
      {paid && (
        <Button kind="second" needsConnection isBusy={isBusy} onTap={() => onChoose(paid)}>
          Choose the {PLAN_NAMES[paid]}
        </Button>
      )}
    </section>
  );
}
