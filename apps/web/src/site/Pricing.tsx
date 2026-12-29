import { feesOf } from '@app/domain';
import type { ReactNode } from 'react';

import { money } from '../text/money.ts';
import { End, EndSoon, GoodToKnow, MailLink, MainLink } from './parts.tsx';
import { Picture } from './Picture.tsx';
import { plansOf } from './plans.ts';
import { type Known, Site } from './Site.tsx';

type Plans = NonNullable<ReturnType<typeof plansOf>>;
type Processing = NonNullable<Known['processing']>;

/** 400 -> 4% */
const percent = (bps: number) => `${bps / 100}%`;
/** In a sum both digits always stand there: $4.00 */
const exact = (cents: number) => (cents % 100 === 0 ? `${money(cents)}.00` : money(cents));
const small = (cents: number) => (cents < 100 ? `${cents} cents` : money(cents));

/** What an online sale costs on a plan. */
const feeLine = (appFeeBps: number) =>
  appFeeBps === 0
    ? 'Online sales: card processing only'
    : `Online sales: ${percent(appFeeBps)}, or the card processing cost if that is higher`;

export function Pricing({ known }: { known: Known }) {
  const { appName, isOpen } = known;
  return (
    <Site known={known} here="/pricing">
      <Prices known={known} />
      {isOpen ? (
        <End
          title="Put your first card online."
          text="One account to buy and to sell. You need an email address and a US phone number."
          picture="end-sellers"
        >
          <MainLink href="/sell">Start selling</MainLink>
        </End>
      ) : (
        <EndSoon appName={appName} href="/waitlist#selling" picture="end-sellers" />
      )}
    </Site>
  );
}

function Prices({ known }: { known: Known }) {
  const { appName, supportEmail, isOpen, payments, processing } = known;
  const plans = plansOf(known.plans);
  // The API has never answered. This is true whatever it would say.
  if (payments === undefined || plans === undefined || processing === undefined) {
    return (
      <>
        <Top title="Free to browse and buy.">
          When a buyer pays you at your booth, we take no fee.
        </Top>
        <InEveryPlan title="For sellers" />
      </>
    );
  }
  if (!isOpen) {
    return (
      <>
        <Top title={`Start with ${plans.limit} cards for free.`}>
          Browsing and buying are free. These are our planned prices for sellers. They can change
          before we open.
        </Top>
        <Planned plans={plans} appName={appName} supportEmail={supportEmail} />
        <Sums plans={plans} processing={processing}>
          {' '}
          Paying online comes later.
        </Sums>
      </>
    );
  }
  if (!payments) return <Free limit={plans.limit} supportEmail={supportEmail} />;
  return (
    <>
      <Top title={`Start with ${plans.limit} cards for free.`}>
        Browsing and buying are free. The plans are for sellers. You change your plan in the app.
      </Top>
      <Sold plans={plans} supportEmail={supportEmail} />
      <InEveryPlan
        title="In every plan"
        after={
          <p className="text muted">
            You can cancel a plan at any time. It then runs to the end of the month that you have
            paid. Your cards and your team stay.
          </p>
        }
      />
      <Sums plans={plans} processing={processing} />
    </>
  );
}

function Top({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="piles">
      <div className="in">
        <div className="words">
          <h1>{title}</h1>
          <p className="lead">{children}</p>
        </div>
        <Picture name="piles" isFirst />
      </div>
    </section>
  );
}

/** What everybody can do in the software, whoever pays or not. */
function InEveryPlan({ title, after }: { title: string; after?: ReactNode }) {
  return (
    <GoodToKnow title={title} after={after}>
      <li>Add as many cards as you like. Scan slabs, type cards in, or add a list.</li>
      <li>No fee when a buyer pays you at your booth.</li>
      <li>Show a card now, at your next show, or as “Coming soon”.</li>
      <li>A page with your cards, and a QR code for your table.</li>
      <li>
        Your offers, messages and sales in one place, and what your cards and your shows have cost
        you.
      </li>
    </GoodToKnow>
  );
}

function PlanList({ children }: { children: ReactNode }) {
  return (
    <section className="part">
      <div className="in">
        <h2 className="sr">The plans</h2>
        <ul className="plans">{children}</ul>
      </div>
    </section>
  );
}

function Plan({
  name,
  per,
  children,
}: {
  name: string;
  /** Small, next to the name. */
  per?: string;
  /** The points of the list. */
  children: ReactNode;
}) {
  return (
    <li className="plan">
      <h3>
        {name}
        {per && (
          <>
            {' '}
            <small>{per}</small>
          </>
        )}
      </h3>
      <ul>{children}</ul>
    </li>
  );
}

const Corporate = ({ supportEmail }: { supportEmail: string }) => (
  <Plan name="Corporate">
    <li>
      Contact us at <MailLink address={supportEmail} />
    </li>
  </Plan>
);

/**
 * The list of the founder, word for word. It is a plan, and the software does not do all of it: docs/DECISIONS.md, D47. So
 * only the numbers come from the settings.
 */
function Planned({
  plans: { free, seller, team, limit },
  appName,
  supportEmail,
}: {
  plans: Plans;
  appName: string;
  supportEmail: string;
}) {
  return (
    <PlanList>
      <Plan name="Free">
        <li>
          {limit} published cards <small>Add as many more as you like</small>
        </li>
        <li>{feeLine(free.appFeeBps)}</li>
      </Plan>
      <Plan name={seller.price} per="a month">
        <li>Unlimited publishing</li>
        <li>Bulk scan</li>
        <li>Profit tracking</li>
        <li>
          Comps <small>What cards sold for on {appName}</small>
        </li>
        <li>{feeLine(seller.appFeeBps)}</li>
      </Plan>
      <Plan name={team.price} per="a month">
        <li>All of the {seller.price} plan</li>
        <li>Team logins</li>
        <li>Profit by show</li>
        <li>Export</li>
        <li>{feeLine(team.appFeeBps)}</li>
      </Plan>
      <Corporate supportEmail={supportEmail} />
    </PlanList>
  );
}

/** What the software does today. No plan sells what everybody has. */
function Sold({
  plans: { free, seller, team },
  supportEmail,
}: {
  plans: Plans;
  supportEmail: string;
}) {
  const pointsOf = (plan: Plans['free']) => (
    <>
      <li>
        {plan.publishedItemLimit === null
          ? 'Unlimited publishing'
          : `${plan.publishedItemLimit} published cards`}
      </li>
      {plan.profitReport && <li>Profit tracking</li>}
      {plan.profitByShow && <li>Profit by show</li>}
      {plan.staffLogins && <li>Team logins</li>}
      <li>{feeLine(plan.appFeeBps)}</li>
    </>
  );
  return (
    <PlanList>
      <Plan name="Free">{pointsOf(free)}</Plan>
      <Plan name={seller.price} per="a month">
        {pointsOf(seller)}
      </Plan>
      <Plan name={team.price} per="a month">
        {pointsOf(team)}
      </Plan>
      <Corporate supportEmail={supportEmail} />
    </PlanList>
  );
}

/** While nobody can pay online there is nothing to pay for. */
function Free({ limit, supportEmail }: { limit: number; supportEmail: string }) {
  return (
    <>
      <Top title="Free for buyers and sellers.">
        Nobody can pay online here at the moment. The buyer pays the seller at the booth.
      </Top>
      <PlanList>
        <Plan name="Buyers" per="free">
          <li>Look at all cards, shows and booths</li>
          <li>Write to sellers, and make offers at the show</li>
          <li>Follow cards and sellers, and keep a want list</li>
        </Plan>
        <Plan name="Sellers" per="free">
          <li>
            {limit} published cards{' '}
            <small>
              When one is sold, there is room for the next. Add as many more as you like
            </small>
          </li>
          <li>No fee on what you sell</li>
          <li>Scan slabs, type cards in, or add a list</li>
          <li>A page with your cards, and a QR code for your table</li>
        </Plan>
      </PlanList>
      <section className="part close">
        <div className="in">
          <p className="text">
            Do you want to show more than {limit} cards? Write to{' '}
            <MailLink address={supportEmail} />.
          </p>
        </div>
      </section>
    </>
  );
}

/** For the examples. */
const PRICE = 10_000;
const LOW_PRICE = 1_000;

/** Two examples, from the same rule that the API takes its fees with. `children`: what comes after them. */
function Sums({
  plans: { free, seller, team },
  processing,
  children,
}: {
  plans: Plans;
  processing: Processing;
  children?: ReactNode;
}) {
  const feeOf = (priceCents: number, { appFeeBps }: Plans['free']) => {
    const fees = feesOf({ priceCents, shippingCents: 0 }, { processing, appFeeBps });
    const isOnlyProcessing = fees.appFeeCents === 0;
    return {
      cents: fees.processingCents + fees.appFeeCents,
      isOnlyProcessing,
      words: isOnlyProcessing ? 'Card processing only' : `${percent(appFeeBps)} of the price`,
    };
  };
  const online = [
    { name: 'Free', ...feeOf(PRICE, free) },
    ...(seller.appFeeBps === team.appFeeBps
      ? [{ name: `${seller.price} and ${team.price}`, ...feeOf(PRICE, seller) }]
      : [seller, team].map((plan) => ({ name: plan.price, ...feeOf(PRICE, plan) }))),
  ];
  const low = feeOf(LOW_PRICE, free);
  const isLowMore = low.isOnlyProcessing && low.cents * 10_000 > LOW_PRICE * free.appFeeBps;
  return (
    <section className="part">
      <div className="in fees">
        <h2>What it costs to sell a {money(PRICE)} card.</h2>
        <dl className="sums">
          <div>
            <dt>
              At your booth<span>The buyer pays you directly, on every plan</span>
            </dt>
            <dd>
              No fee<span>you get {exact(PRICE)}</span>
            </dd>
          </div>
          {online.map(({ name, cents, words }) => (
            <div key={name}>
              <dt>
                Online, {name} plan<span>{words}</span>
              </dt>
              <dd>
                {exact(cents)}
                <span>you get {exact(PRICE - cents)}</span>
              </dd>
            </div>
          ))}
        </dl>
        <div className="words">
          <p className="text">
            Card processing is the cost of a credit or debit card payment:{' '}
            {percent(processing.rateBps)} of what the buyer pays, plus{' '}
            {small(processing.fixedCents)}.
            {isLowMore &&
              ` On a ${money(LOW_PRICE)} card that is ${small(low.cents)}. It is more than ${percent(free.appFeeBps)}, so on the Free plan you also pay ${small(low.cents)}.`}
          </p>
          <p className="text muted">
            In these examples the buyer pays nothing extra for shipping.{children}
          </p>
        </div>
      </div>
    </section>
  );
}
