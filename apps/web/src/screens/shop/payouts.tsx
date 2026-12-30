'use client';
import type { Payouts } from '../../api/schema.ts';
import { useAnswer } from '../../api/use-answer.ts';
import { useSend } from '../../api/use-send.ts';
import { Button } from '../../parts/Button.tsx';
import { Empty } from '../../parts/Empty.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Loaded } from '../../parts/Loaded.tsx';
import { Note } from '../../parts/Note.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { usePayments } from '../../person.tsx';
import { useServices } from '../../services.tsx';
import { NotOpened, SAYS, useCameBack, useGoToStripe } from './stripe-pages.tsx';

const ROUTE = 'GET /v1/seller/onboarding';

/** How a shop gets the money from its online sales. Stripe sends people back to this address. */
export default function PayoutsPage() {
  const payments = usePayments();
  const settings = useAnswer('GET /v1/settings', {});
  const { says, refresh, ask } = useCameBack();
  const payouts = useAnswer(ROUTE, {});
  const { data } = payouts;
  const hasBegun = data !== undefined && (data.enabled || data.need !== null);
  // Whoever has begun can always go on, and see what they were paid.
  if (!payments && !hasBegun) {
    const missing = data === undefined ? payouts : settings.data === undefined ? settings : null;
    return missing ? (
      <Frame title="Your shop" back="/account">
        <Loaded<unknown> by={missing}>{() => null}</Loaded>
      </Frame>
    ) : (
      <Frame title="Not at the moment" back="/account">
        <Empty text="Nobody can pay online at the moment. You can still meet at the booth.">
          <Button kind="second" href="/inventory">
            Open my inventory
          </Button>
        </Empty>
      </Frame>
    );
  }
  return (
    <Frame title="Payouts" back="/account">
      <div className="narrow stack">
        {says === SAYS.expired && (
          <Note
            kind="info"
            text="That page was open for too long. Go on here, and it opens again."
          />
        )}
        {refresh.isSending && !refresh.error && (
          <Note kind="info" text="One moment. We ask Stripe." />
        )}
        {refresh.error?.code !== 'payments_off' && <Refused by={refresh} onAgain={ask} />}
        <Loaded by={payouts} shapes="page">
          {(state) => <Present payouts={state} />}
        </Loaded>
      </div>
    </Frame>
  );
}

const WORDS: Record<'new' | 'ready' | NonNullable<Payouts['need']>, [text: string, tap: string]> = {
  new: [
    'To sell online, Stripe first checks who you are and where your money goes. We never see your ID or your bank account.',
    'Start the check',
  ],
  ready: [
    'All is set up. When a sale is complete, Stripe sends the money to your bank.',
    'See my payouts',
  ],
  details: ['Stripe needs something more from you.', 'Go on with the check'],
  review: [
    'Stripe looks at what you have sent. That can take a while, and there is nothing for you to do.',
    'See what I have sent',
  ],
  support: ['We cannot pay you at the moment. Please write to us.', ''],
};

function Present({ payouts: { enabled, need } }: { payouts: Payouts }) {
  const { supportEmail } = useServices().app;
  const goToStripe = useGoToStripe();
  const open = useSend('POST /v1/seller/onboarding', { refresh: [ROUTE] });
  const go = async () => {
    const { answer } = await open.send({});
    if (answer) goToStripe(answer.url);
  };
  const [text, tap] = WORDS[need ?? (enabled ? 'ready' : 'new')];
  return (
    <section className="panel stack">
      <p>{text}</p>
      {enabled && need !== null && <p>You can still sell online for now.</p>}
      <NotOpened by={open} onAgain={go} />
      {need === 'support' ? (
        <p>
          <a href={`mailto:${supportEmail}`}>{supportEmail}</a>
        </p>
      ) : (
        <Button
          kind={enabled || need === 'review' ? 'second' : 'main'}
          needsConnection
          isBusy={open.isSending}
          onTap={go}
        >
          {tap}
        </Button>
      )}
    </section>
  );
}
