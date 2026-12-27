import { useState } from 'react';

import { problemsOf } from '../../src/api/refusals.ts';
import { useAnswer, useList } from '../../src/api/use-answer.ts';
import { useSend } from '../../src/api/use-send.ts';
import { leave } from '../../src/leave.ts';
import { keep, useWaiting } from '../../src/offline/waiting.ts';
import { Button } from '../../src/parts/Button.tsx';
import { Field } from '../../src/parts/Field.tsx';
import { Form } from '../../src/parts/Form.tsx';
import { Frame } from '../../src/parts/Frame.tsx';
import { Heart } from '../../src/parts/Heart.tsx';
import { Loaded } from '../../src/parts/Loaded.tsx';
import { More } from '../../src/parts/More.tsx';
import { Picture } from '../../src/parts/Picture.tsx';
import { Refused } from '../../src/parts/Refused.tsx';
import { Sheet } from '../../src/parts/Sheet.tsx';
import { TimeLeft } from '../../src/parts/TimeLeft.tsx';
import { toast } from '../../src/parts/toast.tsx';
import { useAddressBar } from '../../src/router.tsx';
import { useServices } from '../../src/services.tsx';
import { money } from '../../src/text/money.ts';
import { photo, saleOf } from './examples.ts';

// Small pages for shell.spec.ts, with the real API behind them. The person is in the address, see main.tsx.

const priceOf = (cents: number | null) => (cents === null ? 'Ask me' : money(cents));
const LIST = 'Sport,Brand,Year,Set,Card #,Player,Price\nGolf,Upper Deck,2001,Golf,1,Ann Lee,55';

/** The own cards, and behind each of them a page that changes it. */
export function ItemsPage() {
  const itemId = useAddressBar().query.get('item');
  return itemId === null ? <Items /> : <Item itemId={itemId} />;
}

function Items() {
  const list = useList('GET /v1/items', {});
  const add = useSend('POST /v1/items/import', { refresh: ['GET /v1/items'] });
  return (
    <Frame title="My cards">
      <Loaded by={list}>
        {(pages) => (
          <ul>
            {pages.flatMap(({ items }) =>
              items.map(({ id, priceCents }) => (
                <li key={id}>
                  <Button href={`/?page=items&item=${id}`}>{priceOf(priceCents)}</Button>
                </li>
              )),
            )}
          </ul>
        )}
      </Loaded>
      <More list={list} />
      <Refused by={add} />
      <Button onTap={() => add.send({ body: LIST })}>Add a list</Button>
    </Frame>
  );
}

function Item({ itemId }: { itemId: string }) {
  const path = { itemId };
  const item = useAnswer('GET /v1/items/{itemId}', { path });
  const change = useSend('PATCH /v1/items/{itemId}', {
    refresh: ['GET /v1/items', 'GET /v1/items/{itemId}'],
  });
  return (
    <Frame title="One card" back="/?page=items">
      <Loaded by={item}>
        {({ priceCents, version }) => (
          <>
            <p>Price: {priceOf(priceCents)}</p>
            <Button
              isBusy={change.isSending}
              onTap={() => change.send({ path, body: { version, priceCents: 38_000 } })}
            >
              Lower to $380
            </Button>
          </>
        )}
      </Loaded>
    </Frame>
  );
}

/** Two hearts, and two rows that share one useSend(). */
export function RowsPage() {
  const itemIds = useAddressBar().query.getAll('item');
  const follow = useSend('POST /v1/follows', { refresh: ['GET /v1/follows/ids'] });
  const write = useSend('POST /v1/threads');
  const [answers, setAnswers] = useState<string[]>([]);
  async function add(itemId: string) {
    const { answer } = await follow.send({ body: { itemId } });
    setAnswers((before) => [...before, answer?.itemId ?? 'none']);
  }
  const say = (body: string) =>
    write.send({ body: { clientId: write.clientId, itemId: itemIds[0] ?? '', body } });
  return (
    <Frame title="Rows">
      {itemIds.map((itemId, index) => (
        <div key={itemId} className="line">
          <Heart target={{ itemId }} name={`card ${index}`} isInTop />
          <Button onTap={() => add(itemId)}>Follow row {index}</Button>
        </div>
      ))}
      <p role="status">{answers.join(' ')}</p>
      <Button onTap={() => say('Hello')}>Say hello</Button>
      <Button onTap={() => say('Is it still there?')}>Ask for it</Button>
    </Frame>
  );
}

/** A form in a sheet, as most of the app has it. */
export function WritePage() {
  const [isOpen, setOpen] = useState(false);
  return (
    <Frame title="Write">
      <Button onTap={() => setOpen(true)}>Message the seller</Button>
      <Sheet title="Message" isOpen={isOpen} onClose={() => setOpen(false)}>
        <WriteForm onDone={() => setOpen(false)} />
      </Sheet>
    </Frame>
  );
}

function WriteForm({ onDone }: { onDone: () => void }) {
  const itemId = useAddressBar().query.get('item') ?? '';
  const [text, setText] = useState('');
  const write = useSend('POST /v1/threads');
  async function send() {
    const { error } = await write.send({ body: { clientId: write.clientId, itemId, body: text } });
    if (error === undefined) onDone();
  }
  return (
    <Form onSend={send} error={write.error}>
      <Field
        label="Your message"
        isLong
        value={text}
        onValue={setText}
        problem={problemsOf(write.error)('/body')}
      />
      <Refused by={write} onAgain={send} />
      <Button kind="main" isSubmit isBusy={write.isSending}>
        Send
      </Button>
    </Form>
  );
}

/** A photo whose link does not work. Each new link is as bad, or the one of the example is there. */
export function PicturePage() {
  const [links, setLinks] = useState(1);
  const [src, setSrc] = useState('/missing-1.jpg');
  return (
    <Frame title="Picture">
      <Picture
        className="row-photo"
        src={src}
        alt="A card"
        onBroken={() => {
          setLinks(links + 1);
          setSrc(`/missing-${links + 1}.jpg`);
        }}
      />
      <p>Links: {links}</p>
      <Button onTap={() => setSrc(photo('#1e3a8a', '#60a5fa', 'MARCUS VALE'))}>Good link</Button>
      <Button onTap={() => setSrc('/away.jpg')}>Bad link</Button>
    </Frame>
  );
}

/** What waits on this phone, and the way out. */
export function LeavePage() {
  const services = useServices();
  const waiting = useWaiting();
  const { userId = '' } = services.auth.read() ?? {};
  return (
    <Frame title="Leave">
      <p>Kept: {waiting.length}</p>
      <Button onTap={() => Promise.all([1, 2, 3].map((one) => keep(saleOf(userId, one))))}>
        Sell three
      </Button>
      <Button onTap={() => leave(services)}>Sign out</Button>
      <Clock />
    </Frame>
  );
}

function Clock() {
  const [until] = useState(() => new Date(Date.now() + 60_000).toISOString());
  return <TimeLeft until={until} onEnd={() => toast('It is over')} />;
}
