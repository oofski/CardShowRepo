'use client';
import './deals.css';

import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import type { Address } from '../../api/schema.ts';
import { problemsOf } from '../../api/refusals.ts';
import { useAnswer } from '../../api/use-answer.ts';
import { useSend } from '../../api/use-send.ts';
import { Button } from '../../parts/Button.tsx';
import { Field, Select } from '../../parts/Field.tsx';
import { Form } from '../../parts/Form.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { useIsHere } from '../../here.ts';

const STATES =
  `AL Alabama, AK Alaska, AZ Arizona, AR Arkansas, CA California, CO Colorado, CT Connecticut, DE Delaware,
  DC District of Columbia, FL Florida, GA Georgia, HI Hawaii, ID Idaho, IL Illinois, IN Indiana, IA Iowa, KS Kansas,
  KY Kentucky, LA Louisiana, ME Maine, MD Maryland, MA Massachusetts, MI Michigan, MN Minnesota, MS Mississippi,
  MO Missouri, MT Montana, NE Nebraska, NV Nevada, NH New Hampshire, NJ New Jersey, NM New Mexico, NY New York,
  NC North Carolina, ND North Dakota, OH Ohio, OK Oklahoma, OR Oregon, PA Pennsylvania, PR Puerto Rico, RI Rhode Island,
  SC South Carolina, SD South Dakota, TN Tennessee, TX Texas, UT Utah, VT Vermont, VA Virginia, WA Washington,
  WV West Virginia, WI Wisconsin, WY Wyoming`
    .split(',')
    .map((text) => ({ value: text.trim().slice(0, 2), label: text.trim().slice(3) }));

const ADDRESS = 'GET /v1/me/address';

/**
 * The saved address. `isMissing` once the API has said that there is none, also while it is asked again: somebody who
 * looks for their ZIP code in another app must find what they have typed.
 */
export function useAddressOf(when: 'now' | 'skip') {
  const saved = useAnswer(ADDRESS, when === 'now' ? {} : 'skip');
  const [wasMissing, setMissing] = useState(false);
  if (!wasMissing && saved.error?.code === 'not_found') setMissing(true);
  return { saved, isMissing: wasMissing && saved.data === undefined };
}

interface AddressFormProps {
  /** What is saved now. */
  address: Address | undefined;
  onSaved: () => unknown;
}

export function AddressForm({ address, onSaved }: AddressFormProps) {
  const [typed, setTyped] = useState({
    name: address?.name ?? '',
    line1: address?.line1 ?? '',
    line2: address?.line2 ?? '',
    city: address?.city ?? '',
    region: address?.region ?? '',
    postalCode: address?.postalCode ?? '',
  });
  const queries = useQueryClient();
  const save = useSend('PUT /v1/me/address');
  const problems = problemsOf(save.error);
  const isHere = useIsHere();
  /** The phone knows most of it, and fills it in. */
  const field = (name: keyof typeof typed, autoComplete: string) => ({
    value: typed[name],
    onValue: (value: string) => setTyped((before) => ({ ...before, [name]: value })),
    problem: problems(`/${name}`),
    autoComplete,
  });

  async function send() {
    const { answer } = await save.send({ body: typed });
    if (answer === undefined) return;
    queries.setQueryData([ADDRESS, {}], answer);
    if (isHere.current) onSaved();
  }
  return (
    <Form onSend={send} error={save.error}>
      <Field label="Name" isRequired autoCapitalize="words" {...field('name', 'name')} />
      <Field label="Street and number" isRequired {...field('line1', 'address-line1')} />
      <Field label="Apartment (when there is one)" {...field('line2', 'address-line2')} />
      <Field label="City" isRequired autoCapitalize="words" {...field('city', 'address-level2')} />
      <div className="two">
        <Select
          label="State"
          empty="Choose a state"
          value={typed.region}
          onValue={(region) => setTyped({ ...typed, region })}
          options={STATES}
          problem={problems('/region')}
        />
        <Field
          label="ZIP code"
          isRequired
          inputMode="numeric"
          {...field('postalCode', 'postal-code')}
        />
      </div>
      <Refused by={save} onAgain={send} />
      <Button kind="main" isSubmit isBusy={save.isSending} needsConnection>
        Save the address
      </Button>
    </Form>
  );
}

/** An address as it stands on a parcel. */
export function AddressLines({ address }: { address: Address }) {
  const { name, line1, line2, city, region, postalCode } = address;
  return (
    <address className="address">
      {[name, line1, line2, `${city}, ${region} ${postalCode}`].filter(Boolean).map((line) => (
        <span key={line}>{line}</span>
      ))}
    </address>
  );
}
