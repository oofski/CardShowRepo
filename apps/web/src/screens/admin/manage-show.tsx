'use client';
import { useState } from 'react';

import type { Answer } from '../../api/call.ts';
import { useAnswer } from '../../api/use-answer.ts';
import { useSend } from '../../api/use-send.ts';
import { ask } from '../../parts/ask.tsx';
import { Button } from '../../parts/Button.tsx';
import { Empty } from '../../parts/Empty.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Loaded } from '../../parts/Loaded.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { NotHere } from '../../parts/NotHere.tsx';
import { toast } from '../../parts/toast.tsx';
import { useMe } from '../../person.tsx';
import { showDay, showHours } from '../../text/times.ts';
import { ChangeShow } from './ChangeShow.tsx';
import { ABOUT_SHOW, InviteSeller, OneBooth, ROSTER } from './Roster.tsx';

/** For us and for whoever runs this one show. They see nothing else of what is for admins. */
export default function ManageShow({ id }: { id: string }) {
  const isAdmin = useMe()?.isAdmin === true;
  // Without the code of the second step an admin is like everybody else here, and the show would seem not to be there.
  // Every route for admins asks for that code.
  const rights = useAnswer('GET /v1/admin/overview', isAdmin ? {} : 'skip');
  const mayAsk = !isAdmin || rights.data !== undefined;
  const roster = useAnswer(ROSTER, mayAsk ? { path: { showId: id } } : 'skip');
  if (roster.error?.status === 404 || roster.error?.status === 400) {
    return (
      <Frame title="This is not here." back="/shows">
        <NotHere text="The address is wrong, or it is only for others.">
          <Button kind="second" href="/shows">
            All shows
          </Button>
        </NotHere>
      </Frame>
    );
  }
  return (
    <Frame
      title={roster.data?.show.name ?? 'Run a show'}
      back={isAdmin ? '/admin' : `/shows/${id}`}
    >
      <div className="narrow stack">
        {!mayAsk && <Loaded by={rights}>{() => null}</Loaded>}
        {mayAsk && (
          <Loaded by={roster} shapes="page">
            {(data) => <Run roster={data} isAdmin={isAdmin} />}
          </Loaded>
        )}
      </div>
    </Frame>
  );
}

function Run({
  roster: { show, booths },
  isAdmin,
}: {
  roster: Answer<typeof ROSTER>;
  isAdmin: boolean;
}) {
  const [open, setOpen] = useState<'show' | 'invite'>();
  const isOpen = !show.isOver && !show.isCancelled;
  const cancel = useSend('PATCH /v1/shows/{showId}', { refresh: ABOUT_SHOW });
  const close = () => setOpen(undefined);

  async function callOff() {
    const isSure = await ask({
      title: `Cancel ${show.name}?`,
      text: 'Everyone reads that it is cancelled, and the sellers are told. It cannot be taken back.',
      yes: 'Cancel the show',
      no: 'Keep it',
      careful: true,
    });
    if (!isSure) return;
    const { error } = await cancel.send({
      path: { showId: show.id },
      body: { version: show.version, isCancelled: true },
    });
    if (error === undefined || error.code === 'show_cancelled') toast('The show is cancelled.');
  }
  return (
    <>
      <section className="panel stack tight">
        {/* The title of the page says it already. */}
        <h2 className="sr">{show.name}</h2>
        <p>
          {show.venue}, {show.city}, {show.region}
        </p>
        <ul>
          {show.days.map((day) => (
            <li key={day.date}>
              {showDay(day.date)}, {showHours(day)}
            </li>
          ))}
        </ul>
        {show.organizer && (
          <p className="muted">
            Run by {show.organizer.displayName} @{show.organizer.handle}
          </p>
        )}
        {show.isCancelled && <p>This show is cancelled.</p>}
        {show.isOver && <p>This show is over.</p>}
        {isOpen && (
          <div className="two">
            <Button kind="second" needsConnection onTap={() => setOpen('show')}>
              Change it
            </Button>
            <Button needsConnection isBusy={cancel.isSending} onTap={callOff}>
              Cancel it
            </Button>
          </div>
        )}
        {cancel.error?.code !== 'show_cancelled' && <Refused by={cancel} />}
        <Button href={`/shows/${show.id}`}>See it as everyone does</Button>
      </section>

      <section className="stack tight">
        <h2>Booths</h2>
        {isOpen && (
          <Button kind="second" icon="plus" needsConnection onTap={() => setOpen('invite')}>
            Invite a seller
          </Button>
        )}
        {booths.length === 0 && <Empty text="No seller has added a booth yet." />}
        <ul className="stack tight">
          {booths.map((booth) => (
            <OneBooth key={booth.id} showId={show.id} booth={booth} isOpen={isOpen} />
          ))}
        </ul>
      </section>

      <Sheet title="Change the show" isOpen={open === 'show'} onClose={close}>
        <ChangeShow show={show} isAdmin={isAdmin} onDone={close} />
      </Sheet>
      <Sheet title="Invite a seller" isOpen={open === 'invite'} onClose={close}>
        <InviteSeller showId={show.id} onDone={close} />
      </Sheet>
    </>
  );
}
