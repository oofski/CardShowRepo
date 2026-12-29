'use client';
import type { Answer } from '../../api/call.ts';
import { useAnswer } from '../../api/use-answer.ts';
import { useSend } from '../../api/use-send.ts';
import { ask } from '../../parts/ask.tsx';
import { Badge } from '../../parts/Badge.tsx';
import { Button, IconButton } from '../../parts/Button.tsx';
import { Loaded } from '../../parts/Loaded.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { toast } from '../../parts/toast.tsx';
import { Link } from '../../router.tsx';
import { useServices } from '../../services.tsx';
import { dayText } from '../../text/times.ts';
import { peopleText, Table } from './PeopleTable.tsx';

type Member = Answer<'GET /v1/admin/team'>['team'][number];

const ABOUT_IT = { refresh: ['GET /v1/admin/team'] } as const;

/** Everybody who can open this dashboard, and those who could before. */
export function Team() {
  const { hasMicrosoft } = useServices().app;
  const list = useAnswer('GET /v1/admin/team', {});
  const removal = useSend('DELETE /v1/admin/team/{handle}', ABOUT_IT);
  const letIn = useSend('POST /v1/admin/team/{handle}', ABOUT_IT);
  const all = list.data?.team ?? [];
  const members = all.filter(({ takenOffAt }) => takenOffAt === null);
  const former = all.filter(({ takenOffAt }) => takenOffAt !== null);

  const takeOff = async ({ handle, displayName }: Member) => {
    const isSure = await ask({
      title: `Take ${displayName} off the team?`,
      text: 'They cannot open the dashboard any more, also when they sign in again. You can let them in again later.',
      yes: 'Take them off',
      no: 'Keep them',
      careful: true,
    });
    if (!isSure) return;
    const { answer } = await removal.send({ path: { handle } });
    if (answer !== undefined) toast(`${displayName} is off the team.`);
  };
  const letInAgain = async ({ handle, displayName }: Member) => {
    const isSure = await ask({
      title: `Let ${displayName} in again?`,
      text: 'They can open the dashboard again, with the email and phone number of everybody.',
      yes: 'Let them in',
      no: 'Not now',
    });
    if (!isSure) return;
    const { answer } = await letIn.send({ path: { handle } });
    if (answer !== undefined) toast(`${displayName} is on the team again.`);
  };

  return (
    <section className="stack tight" aria-labelledby="your-team">
      <div className="line start">
        <h3 id="your-team">Your team</h3>
        {list.data && <span className="muted">{peopleText(members.length)}</span>}
      </div>
      <p className="muted">
        They can open this dashboard.
        {hasMicrosoft && ' Whoever signs in at /portal with a work email joins by themselves.'}
      </p>
      <Loaded by={list}>
        {() => (
          <>
            <Table
              label="Your team"
              kind="team"
              columns={['Name', 'Email', 'Since', 'Second step', 'Take them off']}
            >
              {members.map((member) => (
                <Row key={member.handle} member={member} onTakeOff={() => takeOff(member)} />
              ))}
            </Table>
            <Refused by={removal} />
            {former.length > 0 && (
              <>
                <h4 className="team-gone">Taken off</h4>
                <ul className="rows">
                  {former.map((member) => (
                    <li key={member.handle} className="row team-former">
                      <span className="row-text">
                        <b>{member.displayName}</b>
                        <span className="muted">
                          {member.email ?? `@${member.handle}`}
                          {member.takenOffAt && ` · ${dayText(member.takenOffAt)}`}
                        </span>
                      </span>
                      <Button needsConnection onTap={() => letInAgain(member)}>
                        Let them in again<span className="sr">: {member.displayName}</span>
                      </Button>
                    </li>
                  ))}
                </ul>
                <Refused by={letIn} />
              </>
            )}
          </>
        )}
      </Loaded>
    </section>
  );
}

function Row({ member, onTakeOff }: { member: Member; onTakeOff: () => unknown }) {
  const { handle, displayName, email, status, since, hasSecondStep, isYou } = member;
  return (
    <tr>
      <th scope="row">
        <Link href={`/admin/people/${handle}`}>{displayName}</Link> {isYou && <Badge>You</Badge>}{' '}
        {status === 'suspended' && <Badge kind="bad">Locked</Badge>}{' '}
        <span className="muted">@{handle}</span>
      </th>
      <td className="people-email">{email}</td>
      <td className="people-when">
        {since && (
          <>
            <span className="team-long">Since </span>
            {dayText(since)}
          </>
        )}
      </td>
      <td className="team-step">
        <Badge kind={hasSecondStep ? 'plain' : 'warn'}>
          {/* Without the names of the columns it has to say what is meant. */}
          <span className="team-long">
            {hasSecondStep ? 'Second step is set up' : 'Second step is missing'}
          </span>
          <span className="team-short">{hasSecondStep ? 'Set up' : 'Missing'}</span>
        </Badge>
      </td>
      <td className="people-off">
        {!isYou && (
          <IconButton icon="trash" label={`Take ${displayName} off the team`} onTap={onTakeOff} />
        )}
      </td>
    </tr>
  );
}
