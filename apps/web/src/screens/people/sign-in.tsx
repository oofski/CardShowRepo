'use client';
import { useState } from 'react';

import { readSignIn, safePath, saveSignIn } from '../../auth/steps.ts';
import { peek } from '../../capture/passed-on.ts';
import { useInstall } from '../../offline/install.ts';
import { Button } from '../../parts/Button.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Note } from '../../parts/Note.tsx';
import { useAddress } from '../../router.tsx';
import { useServices } from '../../services.tsx';
import { ByCode, type CodeStep } from './ByCode.tsx';
import { type ContactKind, kindOf, typedOf } from './contact.ts';
import { HowToInstall } from './HowToInstall.tsx';
import { Legal } from './Legal.tsx';
import { wishFor, WishNote } from './WishNote.tsx';

/** The same for somebody new and for somebody we know, so it never says which of the two they are. */
export default function SignIn() {
  const { app, auth } = useServices();
  const { query } = useAddress();
  const next = safePath(query.get('next'));
  const [kept, setStep] = useState<CodeStep>(() => readSignIn() ?? {});
  // By phone from /portal, which has named the phone, and in a test version that sends no mails.
  const first = !app.hasMailCodes || query.get('by') === 'phone' ? 'phone' : 'email';
  // An email address from before is good for nothing in a test version that sends no mails.
  const isGood = app.hasMailCodes || kept.to === undefined || kindOf(kept.to) === 'phone';
  const step = isGood ? kept : {};
  const [kind, setKind] = useState<ContactKind>(step.to ? kindOf(step.to) : first);
  const [hasSwitched, setSwitched] = useState(false);

  const keep = ({ to, sentAt }: CodeStep) => {
    const wish = wishFor(next);
    // Nobody taps once more before a heart is set. With another address it can be the heart of somebody else.
    const isOther = kept.to && to && typedOf(kept.to) !== typedOf(to);
    const stays = wish && !(isOther && wish.what === 'follow');
    saveSignIn({ next, ...(stays && { wish }), ...(to && { to }), ...(sentAt && { sentAt }) });
    setStep({ ...(to && { to }), ...(sentAt && { sentAt }) });
  };
  const isFirst = step.sentAt === undefined;
  const switchKind = () => {
    setKind(kind === 'email' ? 'phone' : 'email');
    setSwitched(true);
  };
  return (
    <Frame title="Sign in or sign up" back="/cards">
      <div className="narrow stack">
        <WishNote next={next} />
        {isFirst && app.hasMailCodes && <p>We send you a code. There is no password.</p>}
        <ByCode
          key={kind}
          kind={kind}
          isNext={hasSwitched}
          step={step}
          onStep={keep}
          send={async (to, proof) => {
            await auth.sendCode(to, proof);
            return 'sent';
          }}
          confirm={async (to, code) => {
            await auth.confirmCode(to, code); // the app goes on by itself
            peek(); // a slab that they have looked up is theirs now, also when they never open the scanner
          }}
        >
          {app.hasMailCodes && (
            <Button onTap={switchKind}>
              {kind === 'email' ? 'Use my phone number' : 'Use my email'}
            </Button>
          )}
          <Legal />
        </ByCode>
        {isFirst && (
          <p className="muted">
            New here? <a href="/">See what {app.appName} is</a>.
          </p>
        )}
        {isFirst && <InstallFirst />}
      </div>
    </Frame>
  );
}

/** The app on the home screen of an iPhone knows nothing of what somebody did in Safari. */
function InstallFirst() {
  const install = useInstall();
  const [isOpen, setOpen] = useState(false);
  if (install.state === 'elsewhere') {
    const browser = install.phone === 'iphone' ? 'Safari' : 'Chrome';
    return <Note kind="info" text={`Open this page in ${browser} first.`} />;
  }
  if (install.state !== 'by_hand' || install.phone !== 'iphone') return null;
  return (
    <>
      <Note
        kind="info"
        text="Put the app on your home screen first. It has a sign-in of its own, and you would have to do it twice."
        action={{ label: 'Show me how', onTap: () => setOpen(true) }}
      />
      <HowToInstall isOpen={isOpen} onClose={() => setOpen(false)} />
    </>
  );
}
