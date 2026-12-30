'use client';
import { useState } from 'react';

import { problemsOf } from '../../api/refusals.ts';
import type { SellerMember, StaffInvite } from '../../api/schema.ts';
import { useAnswer } from '../../api/use-answer.ts';
import { useSend } from '../../api/use-send.ts';
import { ask } from '../../parts/ask.tsx';
import { Button } from '../../parts/Button.tsx';
import { Field } from '../../parts/Field.tsx';
import { Form } from '../../parts/Form.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Loaded } from '../../parts/Loaded.tsx';
import { Note } from '../../parts/Note.tsx';
import { PersonLine } from '../../parts/PersonLine.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { useSettings } from '../../person.tsx';
import { dayText } from '../../text/times.ts';
import { testing } from '../../world.ts';
import { useOwnShop } from './own.ts';

const MEMBERS = 'GET /v1/seller/members';
const INVITES = 'GET /v1/seller/invites';

/** Who works for the shop. Only its owner sees this. */
export default function Team() {
  const plan = useOwnShop()?.plan;
  const plans = useSettings()?.plans;
  const mayInvite = plans?.find((one) => one.plan === plan)?.staffLogins ?? true; // or the API says it
  const members = useAnswer(MEMBERS, {});
  const invites = useAnswer(INVITES, {});
  return (
    <Frame title="Team" back="/account">
      <div className="narrow stack">
        <Loaded by={members}>
          {({ members: all }) => (
            <ul className="stack tight">
              {all.map((member) => (
                <Member key={member.userId} member={member} />
              ))}
            </ul>
          )}
        </Loaded>
        <Loaded by={invites}>
          {({ invites: all }) =>
            all.length > 0 && (
              <section className="stack tight">
                <h2>Invited</h2>
                <ul className="stack tight">
                  {all.map((invite) => (
                    <Invite key={invite.id} invite={invite} />
                  ))}
                </ul>
              </section>
            )
          }
        </Loaded>
        <Roles />
        <section className="panel stack">
          <h2>Add somebody</h2>
          {mayInvite ? (
            <InviteForm />
          ) : (
            <Note
              kind="info"
              text="Adding people to your team is part of a larger plan."
              action={{ label: 'See the plan', href: '/seller/plan' }}
            />
          )}
        </section>
      </div>
    </Frame>
  );
}

/** What the API lets each of them do: the routes with seller_owner are only for the owner. */
function Roles() {
  return (
    <section className="panel stack tight">
      <h2>Roles</h2>
      <ul className="stack tight">
        <li>
          <b>Owner:</b> everything, including the plan, the team, costs and profit.
        </li>
        <li>
          <b>Staff:</b> add cards, set prices, answer offers and messages, and sell. They never see
          what a card cost, your profit or this page.
        </li>
      </ul>
    </section>
  );
}

function Member({ member }: { member: SellerMember }) {
  const { userId, displayName, role, since } = member;
  const remove = useSend('DELETE /v1/seller/members/{userId}', { refresh: [MEMBERS] });
  async function takeOut() {
    const isSure = await ask({
      title: `Remove ${displayName}?`,
      text: `${displayName} cannot open your shop any more.`,
      yes: 'Remove',
      no: 'Cancel',
    });
    if (isSure) await remove.send({ path: { userId } });
  }
  return (
    <li className="panel stack tight">
      <PersonLine person={member}>
        {role === 'owner' ? (
          <span className="muted">Owner</span>
        ) : (
          <Button needsConnection isBusy={remove.isSending} onTap={takeOut}>
            Remove<span className="sr"> {displayName}</span>
          </Button>
        )}
      </PersonLine>
      {role === 'staff' && <p className="muted">On your team since {dayText(since)}</p>}
      {remove.error?.code !== 'not_found' && <Refused by={remove} />}
    </li>
  );
}

function Invite({ invite: { id, email, expiresAt } }: { invite: StaffInvite }) {
  const revoke = useSend('DELETE /v1/seller/invites/{inviteId}', { refresh: [INVITES, MEMBERS] });
  return (
    <li className="panel stack tight">
      <div className="person">
        <div>
          <b>{email}</b>
          <p className="muted">Until {dayText(expiresAt)}</p>
        </div>
        <Button
          needsConnection
          isBusy={revoke.isSending}
          onTap={() => revoke.send({ path: { inviteId: id } })}
        >
          Take it back<span className="sr"> (the invite for {email})</span>
        </Button>
      </div>
      {revoke.error?.code !== 'not_found' && <Refused by={revoke} />}
    </li>
  );
}

function InviteForm() {
  const [email, setEmail] = useState('');
  const [invited, setInvited] = useState<string>();
  const invite = useSend('POST /v1/seller/invites', { refresh: [INVITES] });
  const now = testing();
  async function send() {
    const { answer } = await invite.send({ body: { email: email.trim() } });
    if (answer === undefined) return;
    setInvited(answer.email);
    setEmail('');
  }
  return (
    <>
      <Form onSend={send} error={invite.error}>
        <Field
          label="Their email address"
          type="email"
          inputMode="email"
          autoCapitalize="none"
          isRequired
          value={email}
          onValue={setEmail}
          problem={problemsOf(invite.error)('/email')}
          {...(now && { hint: `Your test buyer has ${now.buyerEmail}` })}
        />
        <Refused by={invite} onAgain={send} />
        <Button
          kind="main"
          isSubmit
          needsConnection
          isBusy={invite.isSending}
          isDisabled={email.trim() === ''}
        >
          Invite
        </Button>
      </Form>
      {invited !== undefined && (
        <Note
          kind="good"
          text={`Tell them to sign up with ${invited}. The invite shows under Sell. We send no mail.`}
        />
      )}
    </>
  );
}
