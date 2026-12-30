'use client';
import { type ReactNode, useState } from 'react';

import { ApiError } from '../../api/call.ts';
import { leave } from '../../leave.ts';
import { useInstall } from '../../offline/install.ts';
import { useOthersWait } from '../../offline/waiting.ts';
import { Button } from '../../parts/Button.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Icon } from '../../parts/icons.tsx';
import { Note } from '../../parts/Note.tsx';
import { PersonLine } from '../../parts/PersonLine.tsx';
import { useMe, usePayments } from '../../person.tsx';
import { Link } from '../../router.tsx';
import { useServices } from '../../services.tsx';
import { VERSION } from '../../version.ts';
import { stopTesting, testing } from '../../world.ts';
import { HowToInstall } from './HowToInstall.tsx';
import { Legal, NewTerms } from './Legal.tsx';
import { PhoneNews } from './PhoneNews.tsx';
import { SideRow } from './SideRow.tsx';
import { SignOut } from './SignOut.tsx';
import { Unconfirmed } from './Unconfirmed.tsx';

export default function Account() {
  const me = useMe();
  const { appName, release, supportEmail } = useServices().app;
  const hasPayments = usePayments();
  const isOtherWaiting = useOthersWait();
  if (me === undefined) return null; // the app lets nobody in without an account
  const { sellers, isAdmin } = me;
  const own = sellers.find(({ role }) => role === 'owner');
  // Their sign-in, its email and its phone number are those of the admin, and so is the news on this phone.
  const isTesting = testing() !== undefined;
  return (
    <Frame title="Your account" back="/cards">
      <div className="narrow stack">
        <PersonLine person={me} />
        {!isTesting && <Unconfirmed me={me} />}
        <NewTerms />
        {isOtherWaiting && (
          <Note
            kind="info"
            text="Something of another person waits on this phone. It is sent when they sign in here."
          />
        )}
        <ul className="rows">
          <SideRow />
          <Row href="/account/profile">My name</Row>
          <Row href="/collection">My collection</Row>
          <Row href="/watching">Watching</Row>
          <Row href="/deals">Deals</Row>
          <Row href="/account/blocked">Blocked people</Row>
          <Row href="/account/notices">Messages from us</Row>
          {hasPayments && <Row href="/account/address">Address</Row>}
          {hasPayments && <Row href="/account/cards">Payment cards</Row>}
          {hasPayments && <Row href="/sold">Sold online</Row>}
        </ul>
        {sellers.length > 0 && (
          <section className="stack tight">
            <h2>Your shop</h2>
            <ul className="rows">
              <Row href="/seller/tables">My booths</Row>
              {own && <Row href="/seller/team">Team</Row>}
              {own && <Row href="/seller/money">Money</Row>}
              {own && <Row href="/seller/plan">Plan</Row>}
              {own && (hasPayments || own.payoutsEnabled) && (
                <Row href="/seller/payouts">Payouts</Row>
              )}
            </ul>
          </section>
        )}
        {isAdmin && (
          <section className="stack tight">
            <h2>For admins</h2>
            <ul className="rows">
              <Row href="/admin">Owner dashboard</Row>
              <Row href="/admin/code">Second step</Row>
            </ul>
          </section>
        )}
        <section className="stack tight">
          <h2>This phone</h2>
          {!isTesting && <PhoneNews />}
          <InstallRow />
        </section>
        <section className="stack tight">
          <h2>Help</h2>
          <p>
            Write to <a href={`mailto:${supportEmail}`}>{supportEmail}</a>.
          </p>
          {/* Pages of the website, and no screens. */}
          <div className="line start">
            <a className="out" href="/for-sellers">
              For sellers
            </a>
            <a className="out" href="/pricing">
              Prices
            </a>
          </div>
          <Legal />
        </section>
        <section className="stack tight">
          {isTesting ? (
            <Button onTap={() => stopTesting()}>Stop testing</Button>
          ) : (
            <>
              <SignOut />
              <SignOutEverywhere />
            </>
          )}
        </section>
        <p className="muted">
          {appName}, version {VERSION} ({release.slice(0, 7)}).{' '}
          <Link href="/whats-new">What's new</Link>
        </p>
      </div>
    </Frame>
  );
}

function Row({ href, children }: { href: string; children: ReactNode }) {
  return (
    <li className="row">
      <Link className="row-main" href={href}>
        <span className="row-text">{children}</span>
        <Icon name="next" />
      </Link>
    </li>
  );
}

function InstallRow() {
  const install = useInstall();
  const [isOpen, setOpen] = useState(false);
  if (install.state === 'installed') return <p>The app is on your home screen.</p>;
  const show = install.state === 'can_ask' ? install.ask : () => setOpen(true);
  return (
    <>
      <Button kind="second" onTap={show}>
        Put the app on your home screen
      </Button>
      <HowToInstall isOpen={isOpen} onClose={() => setOpen(false)} />
    </>
  );
}

function SignOutEverywhere() {
  const services = useServices();
  const [isBusy, setBusy] = useState(false);
  const [again, setAgain] = useState<string>();
  const end = async () => {
    setBusy(true);
    setAgain(undefined);
    try {
      await leave(services, 'global');
    } catch (error) {
      const isRefused = error instanceof ApiError && error.status > 0;
      setAgain(isRefused ? 'in a minute' : 'when you have a connection');
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Button isBusy={isBusy} onTap={end}>
        Sign out on all my phones
      </Button>
      {/* Whoever has lost a phone has to know that it can go on. Without an answer nobody knows more than that. */}
      {again && (
        <Note
          kind="bad"
          text={`That did not work, so your phones may still be signed in. Try again ${again}.`}
        />
      )}
    </>
  );
}
