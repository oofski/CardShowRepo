'use client';
import { useAnswer } from '../../api/use-answer.ts';
import { useSend } from '../../api/use-send.ts';
import { Button } from '../../parts/Button.tsx';
import { Empty } from '../../parts/Empty.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Loaded } from '../../parts/Loaded.tsx';
import { PersonLine } from '../../parts/PersonLine.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { toast } from '../../parts/toast.tsx';

export default function Blocked() {
  const list = useAnswer('GET /v1/blocks', {});
  const unblock = useSend('DELETE /v1/blocks/{blockId}', { refresh: ['GET /v1/blocks'] });
  const end = async (blockId: string, handle: string) => {
    const { error } = await unblock.send({ path: { blockId } });
    // Somebody was faster on another phone.
    if (error === undefined || error.code === 'not_found') toast(`@${handle} is not blocked now.`);
  };
  return (
    <Frame title="Blocked people" back="/account">
      <div className="narrow stack">
        <p>Blocked people cannot write to you or make you offers, and you cannot write to them.</p>
        {unblock.error?.code !== 'not_found' && <Refused by={unblock} />}
        <Loaded by={list}>
          {({ blocks }) =>
            blocks.length === 0 ? (
              <Empty text="You have not blocked anybody." />
            ) : (
              <ul className="stack tight">
                {blocks.map(({ id, person }) => (
                  <li key={id} className="panel">
                    <PersonLine person={person}>
                      <Button needsConnection onTap={() => end(id, person.handle)}>
                        Unblock<span className="sr"> {person.displayName}</span>
                      </Button>
                    </PersonLine>
                  </li>
                ))}
              </ul>
            )
          }
        </Loaded>
      </div>
    </Frame>
  );
}
