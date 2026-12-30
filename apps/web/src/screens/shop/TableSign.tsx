'use client';
import { useEffect, useRef, useState } from 'react';

import type { PublicSeller } from '../../api/schema.ts';
import { Button } from '../../parts/Button.tsx';
import { Note } from '../../parts/Note.tsx';
import { QrCode } from '../../parts/QrCode.tsx';
import { useServices } from '../../services.tsx';
import { testing } from '../../world.ts';

/** A sign for the table. Whoever scans it sees the cards of this shop, at this show and at every other one. */
export function TableSign({ seller: { handle, displayName } }: { seller: PublicSeller }) {
  const [isOpen, setOpen] = useState(false);
  const { appEnv } = useServices().app;
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (!isOpen) return;
    heading.current?.focus();
    heading.current?.scrollIntoView(); // all of the code is in view, for somebody who scans it from this phone
  }, [isOpen]);
  if (!isOpen) return <Button onTap={() => setOpen(true)}>QR code for my booth</Button>;
  const address = `${location.origin}/sellers/${handle}`;
  return (
    <>
      {testing() ? (
        <Note kind="warn" text="Do not print this. The test shop is only in testing mode." />
      ) : (
        appEnv !== 'production' && (
          <Note
            kind="warn"
            text="Do not print this yet. The address of the app changes, and a printed code cannot."
          />
        )
      )}
      <section className="panel stack sign" aria-label="QR code for my booth">
        <h2 ref={heading} tabIndex={-1}>
          {displayName}
        </h2>
        <p>Scan it to see all my cards.</p>
        <QrCode
          text={address}
          label="QR code with the address below"
          className="sign-code"
          isForPaper
        />
        <p className="sign-address">{address.replace(/^https?:\/\//, '')}</p>
      </section>
      <Button kind="second" icon="print" onTap={() => print()}>
        Print it
      </Button>
    </>
  );
}
