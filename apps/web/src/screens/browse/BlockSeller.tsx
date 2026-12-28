'use client';
import { useAnswer } from '../../api/use-answer.ts';
import { useSend } from '../../api/use-send.ts';
import { ask } from '../../parts/ask.tsx';
import { Button } from '../../parts/Button.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { toast } from '../../parts/toast.tsx';
import { useMe } from '../../person.tsx';

/** A block is between two people who have written to each other, so without a conversation there is no button. */
export function BlockSeller({ itemId }: { itemId: string }) {
  const isIn = useMe() !== undefined;
  const { data } = useAnswer(
    'GET /v1/threads',
    isIn ? { query: { side: 'buying', itemId, limit: 1 } } : 'skip',
  );
  const block = useSend('POST /v1/blocks', {
    refresh: [
      'GET /v1/blocks',
      'GET /v1/deals',
      'GET /v1/offers/{offerId}',
      'GET /v1/threads',
      'GET /v1/threads/{threadId}/messages',
    ],
  });
  const thread = data?.threads[0];
  if (thread === undefined || thread.isBlockedByYou) return null;
  const tap = async () => {
    const isSure = await ask({
      title: `Block ${thread.other.displayName} @${thread.other.handle}?`,
      text: 'Neither of you can write or make offers any more. Open offers between you end. A hold stays. They are not told.',
      yes: 'Block',
      no: 'Cancel',
    });
    if (!isSure) return;
    const { answer } = await block.send({ body: { threadId: thread.id } });
    if (answer) toast(`${thread.other.displayName} is blocked.`);
  };
  return (
    <>
      <Button icon="close" needsConnection isBusy={block.isSending} onTap={tap}>
        Block this seller
      </Button>
      <Refused by={block} />
    </>
  );
}
