'use client';
import type { ReactNode } from 'react';

import { now } from '../../api/clock.ts';
import type { SaleDetail } from '../../api/schema.ts';
import { Note } from '../../parts/Note.tsx';
import { useSettings } from '../../person.tsx';
import { carrierName, receivedText } from '../../text/states.ts';
import { dayText } from '../../text/times.ts';
import { AddressLines } from './AddressForm.tsx';

type Parcel = NonNullable<SaleDetail['shipment']>;

/**
 * Where the card goes and which parcel it is in. Only what the API still shows to this person. The children stand below the
 * parcel that this person has sent.
 */
export function SaleParcels({ sale, children }: { sale: SaleDetail; children?: ReactNode }) {
  const { you, shipTo, returnTo, shipment, returnShipment } = sale;
  if ([shipTo, returnTo, shipment, returnShipment].every((one) => one === null)) return null;
  const isBuyer = you === 'buyer';
  return (
    <section className="panel stack">
      {returnTo !== null && (
        <section className="stack tight">
          <h2>Send it back to</h2>
          <AddressLines address={returnTo} />
        </section>
      )}
      {returnShipment !== null && (
        <OneParcel title="The way back" parcel={returnShipment}>
          {isBuyer && children}
        </OneParcel>
      )}
      {/* Not while it goes back, or the buyer reads two addresses and sends it to themselves. */}
      {shipTo !== null && returnTo === null && (
        <section className="stack tight">
          <h2>{isBuyer ? 'It goes to' : 'Send it to'}</h2>
          <AddressLines address={shipTo} />
        </section>
      )}
      {shipment !== null && (
        <OneParcel title="The parcel" parcel={shipment}>
          {isBuyer && sale.state === 'shipped' && <Missing shippedAt={shipment.shippedAt} />}
          {!isBuyer && children}
        </OneParcel>
      )}
    </section>
  );
}

/** From when a buyer can say that it never came. The API refuses it before. */
function Missing({ shippedAt }: { shippedAt: string }) {
  const minutes = useSettings()?.times.notReceivedAfterMinutes;
  const from = minutes === undefined ? 0 : Date.parse(shippedAt) + minutes * 60_000;
  if (from <= now()) return null;
  return <p className="muted">Does it not come? You can say so from {dayText(from, now())} on.</p>;
}

function OneParcel({
  title,
  parcel,
  children,
}: {
  title: string;
  parcel: Parcel;
  children?: ReactNode;
}) {
  const { carrier, trackingNumber, trackingUrl, shippedAt, deliveredBy, looksWrong } = parcel;
  return (
    <section className="stack tight">
      <h2>{title}</h2>
      <p>
        {carrierName(carrier)}{' '}
        {trackingNumber !== null &&
          (trackingUrl === null ? (
            trackingNumber
          ) : (
            <a href={trackingUrl} target="_blank" rel="noopener noreferrer">
              {trackingNumber}
            </a>
          ))}
      </p>
      <p className="muted">
        Sent {dayText(shippedAt, now())}. {deliveredBy !== null && receivedText(deliveredBy)}
      </p>
      {parcel.signatureRequired && (
        <p className="muted">Somebody has to sign for it at the door.</p>
      )}
      {looksWrong && <Note kind="warn" text="Look at this number again. It does not look right." />}
      {children}
    </section>
  );
}
