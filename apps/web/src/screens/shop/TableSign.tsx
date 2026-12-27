'use client';
import { useEffect, useRef, useState } from 'react';

import type { PublicSeller } from '../../api/schema.ts';
import { Button } from '../../parts/Button.tsx';
import { Note } from '../../parts/Note.tsx';
import { useServices } from '../../services.tsx';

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
  if (!isOpen) return <Button onTap={() => setOpen(true)}>QR code for my table</Button>;
  const address = `${location.origin}/sellers/${handle}`;
  return (
    <>
      {appEnv !== 'production' && (
        <Note
          kind="warn"
          text="Do not print this yet. The address of the app changes, and a printed code cannot."
        />
      )}
      <section className="panel stack sign" aria-label="QR code for my table">
        <h2 ref={heading} tabIndex={-1}>
          {displayName}
        </h2>
        <p>Scan it to see all my cards.</p>
        <QrCode text={address} />
        <p className="sign-address">{address.replace(/^https?:\/\//, '')}</p>
      </section>
      <Button kind="second" icon="print" onTap={() => print()}>
        Print it
      </Button>
    </>
  );
}

/** One line of squares, with the white edge that a phone needs to find it. */
function QrCode({ text }: { text: string }) {
  const [rows, setRows] = useState<boolean[][]>([]);
  useEffect(() => {
    let isOver = false;
    import('uqr').then(
      ({ encode }) => {
        // A quarter of it can be dirty or behind something.
        if (!isOver) setRows(encode(text, { ecc: 'Q', border: 4 }).data);
      },
      () => {}, // the address below says the same
    );
    return () => {
      isOver = true;
    };
  }, [text]);
  const squares = rows.flatMap((row, y) =>
    row.map((isDark, x) => (isDark ? `M${x} ${y}h1v1h-1z` : '')),
  );
  return (
    <svg
      className="sign-code"
      viewBox={`0 0 ${rows.length || 1} ${rows.length || 1}`}
      role="img"
      aria-label="QR code with the address below"
    >
      <path d={squares.join('')} />
    </svg>
  );
}
