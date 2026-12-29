'use client';
import { useState } from 'react';

import { useAnswer } from '../../api/use-answer.ts';
import { useSend } from '../../api/use-send.ts';
import type { Auth, Contact } from '../../auth/session.ts';
import { useOwn } from '../../kept.ts';
import { Button } from '../../parts/Button.tsx';
import { Loaded } from '../../parts/Loaded.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import type { Me } from '../../person.tsx';
import { useServices } from '../../services.tsx';
import { ByCode, type CodeStep } from './ByCode.tsx';
import type { ContactKind } from './contact.ts';
import { SignOut } from './SignOut.tsx';

interface NeedSheetProps {
  isOpen: boolean;
  onClose: () => void;
  /** The API knows it by now. What the person wanted to do goes on. */
  onDone: () => void;
}

/** Confirms the second contact of somebody: a phone number, or an email address when they came with a phone number. */
export function ConfirmSheet({ isOpen, onClose, onDone }: NeedSheetProps) {
  return (
    <Sheet title="Confirm it is you" isOpen={isOpen} onClose={onClose}>
      <Missing onDone={onDone} />
    </Sheet>
  );
}

/** What the phone keeps about the person does not say which of the two is there, so the API has to. */
function Missing({ onDone }: { onDone: () => void }) {
  const me = useAnswer('GET /v1/me', {});
  return <Loaded by={me}>{(data) => <Confirm me={data} onDone={onDone} />}</Loaded>;
}

interface AuthUser {
  email?: string;
  email_confirmed_at?: string | null;
  phone?: string;
  phone_confirmed_at?: string | null;
}

/**
 * Whether it is theirs already. The answer to the right code can get lost, and then the code is used up and the server
 * sends no other one.
 */
async function wasConfirmed(auth: Auth, to: Contact): Promise<boolean> {
  const user = (await auth.ask('GET', '/user', { token: await auth.token() })) as AuthUser;
  const isTheirs =
    'email' in to
      ? Boolean(user.email_confirmed_at) && user.email === to.email.toLowerCase()
      : Boolean(user.phone_confirmed_at) && `+${user.phone}` === to.phone;
  // The API believes the token, and the one from before does not say it.
  if (isTheirs) await auth.token(auth.read()?.accessToken);
  return isTheirs;
}

/** As long as a code is worth looking for. */
const KEPT_MS = 30 * 60_000;

function Confirm({ me, onDone }: { me: Me; onDone: () => void }) {
  const { app, auth } = useServices();
  const [missing] = useState<ContactKind | undefined>(
    me.phone === null ? 'phone' : me.email === null ? 'email' : undefined,
  );
  const [kept, keep] = useOwn<CodeStep>('confirming', {});
  const [openedAt] = useState(Date.now);
  const [isConfirmed, setConfirmed] = useState(missing === undefined);
  // The API asks the sign-in server only then, and the level of the person rises.
  const tell = useSend('GET /v1/me', { refresh: ['GET /v1/me'] });

  const goOn = async () => {
    const { error } = await tell.send({});
    if (error === undefined) onDone();
  };
  if (missing === undefined || isConfirmed) {
    return (
      <>
        <p>This is confirmed.</p>
        <Refused by={tell} onAgain={goOn} />
        <Button kind="main" isBusy={tell.isSending} onTap={goOn}>
          Go on
        </Button>
      </>
    );
  }
  if (missing === 'email' && !app.hasMailCodes) return <NoMails supportEmail={app.supportEmail} />;
  const isOld = kept.sentAt !== undefined && openedAt - kept.sentAt > KEPT_MS;
  return (
    <>
      <p>
        To make offers, write messages and sell, confirm{' '}
        {missing === 'phone' ? 'your phone number' : 'an email address'} too. It keeps out fake
        offers and shops. Other buyers and sellers do not see it.
      </p>
      <ByCode
        isAdding
        kind={missing}
        step={isOld ? {} : kept}
        onStep={keep}
        send={async (to) => {
          if (kept.to !== undefined && (await wasConfirmed(auth, to))) return 'known';
          await auth.addContact(to);
          return 'sent';
        }}
        confirm={async (to, code) => {
          try {
            await auth.confirmContact(to, code);
          } catch (error) {
            if (!(await wasConfirmed(auth, to))) throw error;
          }
        }}
        onDone={async () => {
          keep(undefined);
          setConfirmed(true);
          await goOn();
        }}
      />
    </>
  );
}

/** In a test version nobody can confirm an address. The accounts that are made for the test numbers have one. */
function NoMails({ supportEmail }: { supportEmail: string }) {
  return (
    <>
      <p>
        To make offers, write messages and sell, an account needs a confirmed email address too.
        This test version sends no mails, so you cannot confirm one here.
      </p>
      <p>
        Sign out and in again, because it can have one by now. If not, take another test number, or
        write to <a href={`mailto:${supportEmail}`}>{supportEmail}</a>.
      </p>
      <SignOut kind="second" />
    </>
  );
}
