'use client';
import type { Answer } from '../../api/call.ts';
import { useAnswer } from '../../api/use-answer.ts';
import { useSend } from '../../api/use-send.ts';
import { Button } from '../../parts/Button.tsx';
import { Empty } from '../../parts/Empty.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Loaded } from '../../parts/Loaded.tsx';
import { PersonLine } from '../../parts/PersonLine.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { toast } from '../../parts/toast.tsx';

type Block = Answer<'GET /v1/blocks'>['blocks'][number];

export default function Blocked() {
  const list = useAnswer('GET /v1/blocks', {});
  return (
    <Frame title="Blocked people" back="/account">
      <div className="narrow stack">
        <p>Blocked people cannot write to you or make you offers, and you cannot write to them.</p>
        <Loaded by={list}>
          {({ blocks }) =>
            blocks.length === 0 ? (
              <Empty text="You have not blocked anybody." />
            ) : (
              <ul className="stack tight">
                {blocks.map((block) => (
                  <BlockedPerson key={block.id} block={block} />
                ))}
              </ul>
            )
          }
        </Loaded>
      </div>
    </Frame>
  );
}

function BlockedPerson({ block: { id, person } }: { block: Block }) {
  const unblock = useSend('DELETE /v1/blocks/{blockId}', {
    refresh: ['GET /v1/blocks', 'GET /v1/threads', 'GET /v1/threads/{threadId}/messages'],
  });
  const end = async () => {
    const { error } = await unblock.send({ path: { blockId: id } });
    // Somebody was faster on another phone.
    if (error === undefined || error.code === 'not_found') {
      toast(`@${person.handle} is not blocked now.`);
    }
  };
  return (
    <li className="panel stack tight">
      <PersonLine person={person}>
        <Button needsConnection isBusy={unblock.isSending} onTap={end}>
          Unblock<span className="sr"> {person.displayName}</span>
        </Button>
      </PersonLine>
      {unblock.error?.code !== 'not_found' && <Refused by={unblock} />}
    </li>
  );
}
