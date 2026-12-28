'use client';
import { useState } from 'react';

import { useSend } from '../../api/use-send.ts';
import { legalDay } from '../../legal.ts';
import { Button } from '../../parts/Button.tsx';
import { Empty } from '../../parts/Empty.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Note } from '../../parts/Note.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { useMe } from '../../person.tsx';
import { useServices } from '../../services.tsx';
import { LegalLink, useLegal } from './Legal.tsx';

/** New terms, for somebody who has an account already. */
export default function Terms() {
  const { terms, privacy } = useLegal();
  return (
    <Frame title="Terms" back="/account">
      <div className="narrow stack">
        {terms === undefined ? (
          <Empty text="We have no terms yet." />
        ) : (
          <>
            <p>In force since {legalDay(terms)}.</p>
            <div className="line start">
              <LegalLink to={`/terms/${terms}`}>Read the terms</LegalLink>
              {privacy && <LegalLink to="/privacy">What we do with your data</LegalLink>}
            </div>
            <Answer terms={terms} />
          </>
        )}
      </div>
    </Frame>
  );
}

/** `terms`: the version whose link stands above, so it is the one that they say yes to. */
function Answer({ terms }: { terms: string }) {
  const { supportEmail } = useServices().app;
  const me = useMe();
  /** What the API has kept, also when the connection was gone right after that. */
  const [kept, setKept] = useState<string | null>();
  const agreed = kept ?? me?.termsAgreed;
  const agree = useSend('POST /v1/me/terms', { refresh: ['GET /v1/me'] });
  if (agreed === undefined) return null; // an API that cannot keep an answer yet
  if (agreed !== null && agreed >= terms) {
    return <Note kind="good" text="You have agreed to them." />;
  }
  const send = async () => {
    const { answer } = await agree.send({ body: { version: terms } });
    if (answer) setKept(answer.termsAgreed);
  };
  return (
    <>
      {agreed !== null && <p>You agreed to those of {legalDay(agreed)}.</p>}
      <Refused by={agree} onAgain={send} />
      <Button kind="main" isBusy={agree.isSending} onTap={send}>
        I agree
      </Button>
      <p className="muted">
        You do not agree? Write to <a href={`mailto:${supportEmail}`}>{supportEmail}</a>.
      </p>
    </>
  );
}
