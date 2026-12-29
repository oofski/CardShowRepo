'use client';
import { useState } from 'react';

import { problemsOf } from '../../api/refusals.ts';
import { useSend } from '../../api/use-send.ts';
import { Button } from '../../parts/Button.tsx';
import { Field } from '../../parts/Field.tsx';
import { Form } from '../../parts/Form.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { toast } from '../../parts/toast.tsx';
import { type Me, useMe } from '../../person.tsx';
import { useServices } from '../../services.tsx';
import { phoneText } from './contact.ts';
import { Unconfirmed } from './Unconfirmed.tsx';
import './people.css';

export default function Profile() {
  const me = useMe();
  const { supportEmail } = useServices().app;
  if (me === undefined) return null; // the app lets nobody in without an account
  return (
    <Frame title="My name" back="/account">
      <div className="narrow stack">
        <Unconfirmed me={me} />
        <NameForm me={me} />
        <dl className="panel facts contacts">
          <div>
            <dt>Short name</dt>
            <dd>@{me.handle}</dd>
          </div>
          {me.email !== null && (
            <div>
              <dt>Email</dt>
              <dd>{me.email}</dd>
            </div>
          )}
          {me.phone !== null && (
            <div>
              <dt>Phone number</dt>
              <dd>{phoneText(me.phone)}</dd>
            </div>
          )}
        </dl>
        <p className="muted">
          Other buyers and sellers do not see your email and your phone number.
        </p>
        <p>
          To change your email or delete your account, write to{' '}
          <a href={`mailto:${supportEmail}`}>{supportEmail}</a>.
        </p>
      </div>
    </Frame>
  );
}

function NameForm({ me }: { me: Me }) {
  const [displayName, setDisplayName] = useState(me.displayName);
  const rename = useSend('PATCH /v1/me', { refresh: ['GET /v1/me'] });
  async function save() {
    const { error } = await rename.send({ body: { displayName } });
    if (error === undefined) toast('Saved.');
  }
  return (
    <Form onSend={save} error={rename.error}>
      <Field
        label="Your name or the name of your shop"
        hint="Everyone sees it."
        autoComplete="name"
        isRequired
        value={displayName}
        onValue={setDisplayName}
        problem={problemsOf(rename.error)('/displayName')}
      />
      <Refused by={rename} />
      <Button
        kind="main"
        isSubmit
        needsConnection
        isBusy={rename.isSending}
        isDisabled={displayName.trim() === '' || displayName === me.displayName}
      >
        Save
      </Button>
    </Form>
  );
}
