'use client';
import { useEffect, useRef, useState } from 'react';

import { Button } from '../parts/Button.tsx';
import { Loading } from '../parts/Loaded.tsx';
import { Note } from '../parts/Note.tsx';
import { useServices } from '../services.tsx';
import { useUnsavedChoice } from '../unsaved.ts';
import { loadStripe, type Stripe, type StripeForm, type StripeProblem } from './stripe.ts';

interface CardFormProps {
  /** From POST /me/payment-methods or POST /sales/{saleId}/pay. Never keep it. */
  clientSecret: string;
  kind: 'save' | 'pay';
  /** What is on the button, such as "Pay $385". */
  label?: string;
  /** Stripe has it. Ask the API what came of it: only that counts. */
  onDone: () => unknown;
}

/** The form of Stripe for a payment card. We never see its number. It is no <form>, so it can stand next to one. */
export function CardForm(props: CardFormProps) {
  const [tries, setTries] = useState(0);
  return <Fields key={tries} onAgain={() => setTries(tries + 1)} {...props} />;
}

function Fields({
  clientSecret,
  kind,
  label = 'Save this card',
  onDone,
  onAgain,
}: CardFormProps & { onAgain: () => void }) {
  const { app } = useServices();
  const place = useRef<HTMLDivElement>(null);
  const [form, setForm] = useState<{ stripe: Stripe; elements: StripeForm }>();
  const [isBroken, setBroken] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [isBusy, setBusy] = useState(false);
  useUnsavedChoice(form !== undefined); // nobody can see from here what is typed in it

  useEffect(() => {
    let isOver = false;
    let destroy = () => {};
    const breakDown = () => {
      if (!isOver) setBroken(true);
    };
    loadStripe(app.stripeKey ?? '').then((stripe) => {
      if (isOver || place.current === null) return;
      const elements = stripe.elements({ clientSecret, appearance: ourLook() });
      const wallets = { applePay: 'never', googlePay: 'never', link: 'never' }; // cards only, as on the server
      const element = elements.create('payment', { layout: 'tabs', wallets });
      destroy = () => element.destroy();
      element.on('ready', () => {
        if (!isOver) setForm({ stripe, elements });
      });
      element.on('loaderror', breakDown);
      element.mount(place.current);
    }, breakDown);
    return () => {
      isOver = true;
      destroy();
    };
  }, [app.stripeKey, clientSecret]);

  async function send() {
    if (form === undefined) return;
    const { stripe, elements } = form;
    setBusy(true);
    setProblem(undefined);
    try {
      const checked = await elements.submit();
      if (checked.error) {
        // What is wrong with a field stands in the form.
        if (checked.error.type !== 'validation_error') setProblem(wordsOf(checked.error));
        return;
      }
      const options = { elements, redirect: 'if_required' } as const;
      const { error } =
        kind === 'save' ? await stripe.confirmSetup(options) : await stripe.confirmPayment(options);
      if (error) setProblem(wordsOf(error));
      // Without a word about the card nobody knows what has arrived.
      if (!error || !isAboutCard(error)) await onDone();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      {isBroken ? (
        <Note
          kind="bad"
          text="The form for your card did not load."
          action={{ label: 'Try again', onTap: onAgain }}
        />
      ) : (
        form === undefined && <Loading onAgain={onAgain} />
      )}
      <div ref={place} />
      {problem !== undefined && <Note kind="bad" text={problem} />}
      {form !== undefined && (
        <>
          <Button kind="main" isBusy={isBusy} onTap={send}>
            {label}
          </Button>
          <p className="muted">Stripe takes care of your card. We never see its number.</p>
        </>
      )}
    </div>
  );
}

/** Stripe writes for people about their card, and for us about everything else. */
const isAboutCard = ({ type }: StripeProblem) =>
  type === 'card_error' || type === 'validation_error';
const wordsOf = (problem: StripeProblem): string =>
  (isAboutCard(problem) ? problem.message : undefined) ?? 'That did not work. Try again.';

/** Their form stands on a page of its own, which knows nothing of tokens.css. */
function ourLook() {
  const style = getComputedStyle(document.documentElement);
  const token = (name: string) => style.getPropertyValue(name).trim();
  return {
    labels: 'above',
    variables: {
      colorPrimary: token('--ink'),
      colorText: token('--ink'),
      colorDanger: token('--red-ink'),
      borderRadius: token('--r-field'),
      fontSizeBase: '16px', // less makes an iPhone zoom
    },
  };
}
