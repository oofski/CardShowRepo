import { type ReactNode, useState } from 'react';

import { ApiError } from '../../src/api/call.ts';
import type { Asked, AskedList } from '../../src/api/use-answer.ts';
import { ask, choose } from '../../src/parts/ask.tsx';
import { Badge } from '../../src/parts/Badge.tsx';
import { Button, IconButton } from '../../src/parts/Button.tsx';
import { CardFields, EMPTY_CARD } from '../../src/parts/CardFields.tsx';
import { CardRow } from '../../src/parts/CardRow.tsx';
import { CardSearch } from '../../src/parts/CardSearch.tsx';
import { Chips } from '../../src/parts/Chips.tsx';
import { Choice, Switch, Tick } from '../../src/parts/Choice.tsx';
import { Empty } from '../../src/parts/Empty.tsx';
import { Field, MoneyField, Select } from '../../src/parts/Field.tsx';
import { Form } from '../../src/parts/Form.tsx';
import { Frame } from '../../src/parts/Frame.tsx';
import { Icon, type IconName } from '../../src/parts/icons.tsx';
import { Loaded, Loading } from '../../src/parts/Loaded.tsx';
import { More } from '../../src/parts/More.tsx';
import { Note } from '../../src/parts/Note.tsx';
import { PersonLine } from '../../src/parts/PersonLine.tsx';
import { Photos } from '../../src/parts/Photos.tsx';
import { askingPrice, Price } from '../../src/parts/Price.tsx';
import { Refused } from '../../src/parts/Refused.tsx';
import { Sheet } from '../../src/parts/Sheet.tsx';
import { Steps } from '../../src/parts/Steps.tsx';
import { TimeLeft } from '../../src/parts/TimeLeft.tsx';
import { toast } from '../../src/parts/toast.tsx';
import { WorkingFor } from '../../src/parts/WorkingFor.tsx';
import { listings } from './examples.ts';

const LONG =
  'Alexandros Papadopoulos-Montgomery of the Northern Lakes Sports Card and Memorabilia Company';
const ICONS: IconName[] = [
  ...([
    'back',
    'bell',
    'booth',
    'box',
    'camera',
    'chart',
    'check',
    'clock',
    'close',
    'copy',
  ] as const),
  ...(['deals', 'flag', 'grid', 'heart', 'info', 'light', 'lock', 'message', 'more'] as const),
  ...(['next', 'out', 'person', 'pin', 'plus', 'print', 'scan', 'search', 'share'] as const),
  ...(['sliders', 'star', 'trash', 'turn', 'warning'] as const),
];
const NOW = Date.now();
const route = 'GET /v1/listings';
const asked = <T,>(more: Partial<Asked<T>>): Asked<T> => ({
  route,
  data: undefined,
  error: null,
  isOld: false,
  loadedAt: NOW - 3_600_000,
  isLoading: false,
  reload: () => toast('Loads again'),
  ...more,
});
const refusal = (code: string, status = 409) =>
  new ApiError(route, status, { code, message: 'From the API', requestId: 'req-42' });

function Part({ name, children }: { name: string; children: ReactNode }) {
  return (
    <section className="stack tight" data-part={name}>
      <h2>{name}</h2>
      {children}
    </section>
  );
}

function Buttons() {
  return (
    <Part name="Button and IconButton">
      <Button kind="main">Send offer: $380</Button>
      <Button kind="main" isBusy>
        Send offer: $380
      </Button>
      <Button kind="main" isDisabled>
        Send offer
      </Button>
      <Button kind="second">Save</Button>
      <Button icon="camera">Photos (2)</Button>
      <Button href="/cards">All cards</Button>
      <Button kind="main" needsConnection>
        Show these cards to everybody
      </Button>
      <Button kind="second">{LONG}</Button>
      <div className="line">
        <IconButton icon="bell" label="News, 3 new" count={3} onTap={() => {}} />
        <IconButton icon="bell" label="News, more than 100 new" count="100+" onTap={() => {}} />
        <IconButton icon="light" label="Light" isOn onTap={() => {}} />
        <IconButton icon="more" label="More" onTap={() => {}} />
      </div>
    </Part>
  );
}

function Fields() {
  const [text, setText] = useState('');
  const [cents, setCents] = useState<number | null | undefined>(null);
  const [wrong, setWrong] = useState<number | null | undefined>(125_000);
  const [sport, setSport] = useState<'baseball' | 'golf' | ''>('');
  const [isOn, setOn] = useState(true);
  return (
    <Part name="Form with every field">
      <Form onSend={() => toast(`Sent ${cents}`)}>
        <Field label="Your name" hint="Everyone sees it." value={text} onValue={setText} />
        <Field
          label="Short name"
          value="Card Support"
          onValue={() => {}}
          problem="This name looks like one of ours. Choose another one."
        />
        <Field label="What is wrong?" isLong value={LONG} onValue={() => {}} />
        <Field label="Email" value="sam@example.com" isDisabled onValue={() => {}} />
        <MoneyField label="Your offer" cents={cents} onCents={setCents} />
        <Button onTap={() => setCents(42_000)}>Offer the full $420</Button>
        <MoneyField label="Asking price" cents={wrong} onCents={setWrong} now="$1,400" />
        <Select
          label="Sport"
          empty="Choose a sport"
          value={sport}
          onValue={setSport}
          options={[
            { value: 'baseball', label: 'Baseball' },
            { value: 'golf', label: 'Golf' },
          ]}
        />
        <Choice
          legend="Who bought it?"
          value="jordan"
          onValue={() => {}}
          options={[
            { value: 'jordan', label: 'Jordan', hint: '@jordan_k, on hold for $380' },
            { value: 'other', label: 'Somebody else' },
          ]}
          problem="Choose one of these."
        />
        <Tick label="I am 18 or older" isOn={isOn} onChange={setOn} />
        <Switch
          label="Show my name on this sale"
          hint="Everybody can read it"
          isOn={isOn}
          onChange={setOn}
        />
        <Button kind="main" isSubmit>
          Send
        </Button>
      </Form>
    </Part>
  );
}

function Messages() {
  return (
    <Part name="Note, Refused, Empty">
      <Note kind="info" text="Offers start when the show opens: Sat, Jan 3." />
      <Note kind="good" text="Offer sent." />
      <Note
        kind="warn"
        text="Safari deletes what waits here when you do not use this page for 7 days."
        action={{ label: 'Put it on my home screen', href: '/account' }}
      />
      <Note kind="bad" text={LONG} />
      <Refused by={{ route, error: refusal('offline', 0) }} onAgain={() => toast('Again')} />
      <Refused
        by={{ route, error: new ApiError(route, 503, {}, 20_000), goesOnAt: NOW + 20_000 }}
      />
      <Refused by={{ route, error: refusal('internal_error', 500) }} onAgain={() => {}} />
      <Refused by={{ route, error: refusal('plan_limit') }} values={{ limit: 50 }} />
      <Refused by={{ route, error: refusal('nobody_knows_this_code') }} />
      <Empty text="Nothing here yet. Scan your first slab.">
        <Button kind="main">Scan a slab</Button>
      </Empty>
    </Part>
  );
}

function Answers() {
  const list: AskedList<never> = {
    ...asked<never[]>({ data: [] }),
    hasMore: true,
    isLoadingMore: false,
    isMoreMissing: true,
    loadMore: () => toast('Loads more'),
  };
  return (
    <Part name="Loaded, Loading, More">
      {[refusal('offline', 0), refusal('internal_error', 500)].map((error) => (
        <Loaded
          key={error.code}
          by={asked<string>({ data: 'What was loaded before', isOld: true, error })}
        >
          {(text) => <p>{text}</p>}
        </Loaded>
      ))}
      <Loaded by={asked<string>({ error: refusal('not_found', 404) })}>{() => null}</Loaded>
      <Loading shapes="rows" />
      <Loading shapes="tiles" />
      <More list={list} />
    </Part>
  );
}

function Cards() {
  const [first, , raw, , long, box] = listings;
  if (!first || !raw || !long || !box) return null;
  return (
    <Part name="CardRow, Price, Badge, PersonLine, Steps, TimeLeft">
      <WorkingFor />
      <ul className="rows">
        <CardRow
          item={first}
          photo={first.photo?.thumbnail ?? null}
          hasBadges
          href="/items/1"
          end={<Button>Sold</Button>}
        >
          <Price price={askingPrice(42_000)} />
        </CardRow>
        <CardRow item={long} photo={null} hasBadges href="/items/2" end={<Button>Sold</Button>}>
          <Price price={askingPrice(null)} />
        </CardRow>
        <CardRow item={box} onTap={() => toast('Chosen')} />
        <CardRow item="2024-25 Panini Prizm #12 Marcus Vale (Silver) PSA 10" photo={null}>
          <span className="muted">
            Jordan @jordan_k, <TimeLeft until={new Date(NOW + 700_000).toISOString()} />
          </span>
        </CardRow>
        <CardRow item={{ slab: { grader: 'PSA', certNumber: '12345678' } }} hasBadges />
      </ul>
      <Price price={first.price} isLarge />
      <div className="badges">
        <Badge kind="grade">PSA 10</Badge>
        <Badge>RC</Badge>
        <Badge kind="good">Confirmed</Badge>
        <Badge kind="warn">On hold</Badge>
        <Badge kind="bad">Taken down by us</Badge>
      </div>
      <PersonLine
        person={{ handle: 'jordan_k', displayName: 'Jordan', rating: { average: 4.8, count: 12 } }}
      />
      <PersonLine person={{ handle: 'northern_lakes_cards', displayName: LONG }} href="/sellers/x">
        <Button>See all cards</Button>
      </PersonLine>
      <Steps steps={['Sent', 'Accepted', 'Sold at the booth']} done={2} />
      <TimeLeft until={new Date(NOW + 100_000).toISOString()} />
      <Photos photos={[]} name="Marcus Vale" />
      <CardSearch first="marcus" onPick={() => toast('Chosen')} onMissing={() => {}} />
    </Part>
  );
}

/** Inside of the sheet, so that it begins anew each time. */
function CardForm() {
  const [card, setCard] = useState(EMPTY_CARD);
  return (
    <CardFields
      value={card}
      onChange={setCard}
      problems={(name) => (name === 'year' ? 'Write the year as 2024 or 2024-25.' : undefined)}
    />
  );
}

function Sheets() {
  const [isOpen, setOpen] = useState(false);
  const [answer, setAnswer] = useState('');
  return (
    <Part name="Sheet, ask, choose, toast">
      <Button onTap={() => setOpen(true)}>Open a sheet</Button>
      <Sheet
        title="A new card"
        isOpen={isOpen}
        onClose={() => setOpen(false)}
        bar={
          <Button kind="main" onTap={() => setOpen(false)}>
            Save
          </Button>
        }
      >
        <CardForm />
      </Sheet>
      <Button
        onTap={async () => {
          const isSold = await ask({
            title: 'Sold for $380?',
            text: 'This cannot be taken back.',
            yes: 'Yes, sold for $380',
            no: 'No',
          });
          setAnswer(isSold ? 'yes' : 'no');
        }}
      >
        Ask
      </Button>
      <Button
        onTap={async () => {
          const isEnded = await ask({
            title: 'End the hold?',
            text: 'The card is free for everybody at once. Other offers do not come back.',
            yes: 'End the hold',
            no: 'Keep it',
            careful: true,
          });
          setAnswer(isEnded ? 'yes' : 'no');
        }}
      >
        Ask carefully
      </Button>
      <Button
        onTap={async () => {
          const chosen = await choose({
            title: 'Which show are you at?',
            options: [
              { value: 'dallas', label: 'Dallas Card Show' },
              { value: 'austin', label: 'Austin Card Fair' },
              { value: 'none', label: 'None of them' },
            ],
          });
          setAnswer(chosen ?? 'closed');
        }}
      >
        Choose
      </Button>
      <Button onTap={() => toast('Offer sent.')}>Toast</Button>
      <p role="status">Answer: {answer}</p>
    </Part>
  );
}

export function AllParts() {
  return (
    <Frame title="Parts">
      <div className="stack narrow">
        <Buttons />
        <Part name="Chips">
          <Chips
            label="Pages"
            chips={[
              { label: 'Pending', href: '/deals', isOn: true },
              { label: 'Purchases', href: '/deals?tab=purchases', isOn: false },
              { label: 'Sales', href: '/deals?tab=sales', isOn: false },
              { label: 'Messages', href: '/deals?tab=messages', isOn: false },
            ]}
          />
          <Chips
            label="Grade"
            isWrapped
            chips={['10', '9', '8.5', '8', 'Other'].map((label) => ({
              label,
              isOn: label === '9',
            }))}
          />
        </Part>
        <Fields />
        <Messages />
        <Answers />
        <Cards />
        <Sheets />
        <Part name="Icons">
          <div className="line">
            {ICONS.map((name) => (
              <Icon key={name} name={name} />
            ))}
          </div>
        </Part>
      </div>
    </Frame>
  );
}
