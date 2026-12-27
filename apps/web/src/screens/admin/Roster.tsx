'use client';
import { useState } from 'react';

import type { ReadRoute } from '../../api/call.ts';
import { problemsOf } from '../../api/refusals.ts';
import type { RosterBooth } from '../../api/schema.ts';
import { useSend } from '../../api/use-send.ts';
import { ask } from '../../parts/ask.tsx';
import { Badge } from '../../parts/Badge.tsx';
import { Button } from '../../parts/Button.tsx';
import { Field } from '../../parts/Field.tsx';
import { Form } from '../../parts/Form.tsx';
import { PersonLine } from '../../parts/PersonLine.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { toast } from '../../parts/toast.tsx';
import { useServices } from '../../services.tsx';
import { tableText } from '../../text/place.ts';
import { isSameTable, TableField } from '../shop/OneTable.tsx';
import { toHandle } from './handle.ts';

export const ROSTER = 'GET /v1/shows/{showId}/roster';
/** What shows a show, and who is there. */
export const ABOUT_SHOW = [
  ROSTER,
  'GET /v1/shows',
  'GET /v1/shows/{showId}',
  'GET /v1/shows/{showId}/booths',
] as const satisfies ReadRoute[];

const STATES: Record<RosterBooth['status'], string> = {
  invited: 'Invited. They have not said yes, so nobody else sees it.',
  claimed: 'They say that they are there. You have not confirmed it.',
  confirmed: 'Confirmed.',
  refused: 'You have not accepted them. Nobody else sees it.',
};

interface OneBoothProps {
  showId: string;
  booth: RosterBooth;
  /** Nothing about a show that is over or cancelled can change. */
  isOpen: boolean;
}

/** One seller at a show, for whoever runs it. */
export function OneBooth({ showId, booth, isOpen }: OneBoothProps) {
  const { id: boothId, status, tableNumber, seller, sharesTable } = booth;
  const [isChanging, setChanging] = useState(false);
  const decide = useSend('PATCH /v1/shows/{showId}/booths/{boothId}', { refresh: ABOUT_SHOW });
  const invite = useSend('POST /v1/shows/{showId}/invitations', { refresh: ABOUT_SHOW });
  const path = { showId, boothId };

  /** With the table that stands here, because the seller can change it at the same moment. */
  const confirm = () => decide.send({ path, body: { decision: 'confirm', tableNumber } });
  async function refuse() {
    const isSure = await ask({
      title: `Do you not accept ${seller.displayName}?`,
      text: 'Nobody sees them at this show any more, and they cannot add themselves again. You can invite them later.',
      yes: 'Do not accept them',
      no: 'Go back',
      careful: true,
    });
    if (isSure) await decide.send({ path, body: { decision: 'refuse' } });
  }
  return (
    <li className="panel stack tight">
      <PersonLine person={seller} href={`/sellers/${seller.handle}`}>
        <b>{tableNumber === null ? 'No table yet' : tableText(tableNumber)}</b>
      </PersonLine>
      {sharesTable && (
        <p>
          <Badge kind="warn">Another seller has this table too</Badge>
        </p>
      )}
      <p>{STATES[status]}</p>
      <Refused by={decide} />
      {/* After a lost answer the second try says that they are invited, and so does this row. */}
      {invite.error?.code !== 'not_accepted' && <Refused by={invite} />}
      {isOpen && status === 'refused' && (
        <Button
          needsConnection
          isBusy={invite.isSending}
          onTap={() => invite.send({ path: { showId }, body: { sellerHandle: seller.handle } })}
        >
          Invite them again
        </Button>
      )}
      {isOpen && status !== 'refused' && (
        <div className="two">
          {status === 'claimed' && (
            <Button kind="second" needsConnection isBusy={decide.isSending} onTap={confirm}>
              Confirm
            </Button>
          )}
          <Button needsConnection onTap={() => setChanging(true)}>
            Change table
          </Button>
          <Button needsConnection isBusy={decide.isSending} onTap={refuse}>
            Do not accept
          </Button>
        </div>
      )}
      <Sheet title="Change table" isOpen={isChanging} onClose={() => setChanging(false)}>
        <GiveTable showId={showId} booth={booth} onDone={() => setChanging(false)} />
      </Sheet>
    </li>
  );
}

interface GiveTableProps {
  showId: string;
  booth: RosterBooth;
  onDone: () => void;
}

function GiveTable({ showId, booth, onDone }: GiveTableProps) {
  const [text, setText] = useState(booth.tableNumber ?? '');
  const give = useSend('PATCH /v1/shows/{showId}/booths/{boothId}', { refresh: ABOUT_SHOW });
  async function save() {
    const { error } = await give.send({
      path: { showId, boothId: booth.id },
      body: { tableNumber: text.trim() || null },
    });
    if (error === undefined) onDone();
  }
  return (
    <Form onSend={save} error={give.error}>
      <TableField value={text} onValue={setText} problem={problemsOf(give.error)('/tableNumber')} />
      <Refused by={give} onAgain={save} />
      <Button kind="main" isSubmit needsConnection isBusy={give.isSending}>
        Save
      </Button>
    </Form>
  );
}

/** Names a seller for a show. They see it in the app, and we send them no mail. */
export function InviteSeller({ showId, onDone }: { showId: string; onDone: () => void }) {
  const { call } = useServices();
  const [name, setName] = useState('');
  const [table, setTable] = useState('');
  const invite = useSend('POST /v1/shows/{showId}/invitations', { refresh: ABOUT_SHOW });
  const problems = problemsOf(invite.error);
  const isNobody = invite.error?.status === 404;
  async function send() {
    const [path, handle] = [{ showId }, toHandle(name)];
    const { error } = await invite.send({
      path,
      body: { sellerHandle: handle, tableNumber: table.trim() || null },
    });
    if (error !== undefined) {
      if (error.code !== 'not_accepted') return;
      // Perhaps it was our own first try, whose answer got lost.
      const roster = await call(ROSTER, { path }).catch(() => undefined);
      const booth = roster?.booths.find(({ seller }) => seller.handle === handle);
      if (booth === undefined || !isSameTable(table, booth.tableNumber)) return;
    }
    toast('They see it in the app, under My tables.');
    onDone();
  }
  return (
    <Form onSend={send} error={invite.error}>
      <Field
        label="Which seller?"
        hint="Their short name with the @"
        autoCapitalize="none"
        isRequired
        value={name}
        onValue={setName}
        problem={isNobody ? 'We do not find a shop with this name.' : problems('/sellerHandle')}
      />
      <TableField value={table} onValue={setTable} problem={problems('/tableNumber')} />
      {!isNobody && <Refused by={invite} onAgain={send} />}
      <Button
        kind="main"
        isSubmit
        needsConnection
        isBusy={invite.isSending}
        isDisabled={toHandle(name) === ''}
      >
        Invite them
      </Button>
    </Form>
  );
}
