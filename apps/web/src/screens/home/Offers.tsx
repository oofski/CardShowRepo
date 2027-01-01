'use client';
import type { Offer } from '../../api/schema.ts';
import { useAnswer } from '../../api/use-answer.ts';
import type { Item } from '../../offline/copy.ts';
import { ask } from '../../parts/ask.tsx';
import { Button } from '../../parts/Button.tsx';
import { Picture } from '../../parts/Picture.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { TimeLeft } from '../../parts/TimeLeft.tsx';
import { toast } from '../../parts/toast.tsx';
import { Link } from '../../router.tsx';
import { cardName, copyName, numberOf } from '../../text/card-name.ts';
import { money } from '../../text/money.ts';
import { JUST_OVER, useAnswers, usePutAnswer } from '../deals/answers.ts';
import type { CardLook } from '../deals/CardLine.tsx';
import { photoOf } from '../stock/stock.ts';
import { aboutText } from './moves.ts';
import { Title } from './Title.tsx';
import { useHasColumns } from './Waits.tsx';
import { shortTitle } from './waits.ts';

/** What ends first. All of it stands in Deals. */
const IN_VIEW = 3;

interface OffersProps {
  /** What ends first at the top. */
  offers: readonly Offer[];
  items: readonly Item[];
  onEnd: () => void;
  onOpen: (what: 'yes' | 'counter', offer: Offer, card: CardLook) => void;
}

/** What waits for an answer of this shop. A yes and another price open a sheet, and a no asks first too. */
export function Offers({ offers, items, onEnd, onOpen }: OffersProps) {
  const count = offers.length;
  return (
    <section className={count === 1 ? 'desk-wide desk-offers one' : 'desk-wide desk-offers'}>
      <Title
        className="desk-title"
        isFirst
        end={count > IN_VIEW && <Link href="/deals">See all</Link>}
      >
        {count} {count === 1 ? 'offer' : 'offers'} waiting
      </Title>
      <ol>
        {offers.slice(0, IN_VIEW).map((offer) => (
          <OneOffer
            key={offer.id}
            offer={offer}
            item={items.find(({ id }) => id === offer.itemId)}
            onEnd={onEnd}
            onOpen={onOpen}
          />
        ))}
      </ol>
    </section>
  );
}

/** What a card is called. The phone knows its own cards, and for any other one there is the text of the offer. */
export function lookOf(
  { title, photo, photoCut }: Offer,
  item: Item | undefined,
): CardLook & { kind: string } {
  if (item === undefined) {
    return {
      name: shortTitle(title),
      kind: /, ([^,]+)$/.exec(title)?.[1] ?? '',
      photo,
      cut: photoCut,
      number: numberOf(title),
    };
  }
  const own = photoOf(item);
  return {
    name: cardName(item).line1,
    kind: copyName(item),
    about: aboutText(item),
    photo: photo ?? own.photo,
    cut: photo === null ? own.cut : photoCut,
    number: numberOf(item),
  };
}

function OneOffer({
  offer,
  item,
  onEnd,
  onOpen,
}: Pick<OffersProps, 'onEnd' | 'onOpen'> & { offer: Offer; item: Item | undefined }) {
  const { id, other, amountCents, askingPriceCents, inCollection, itemId } = offer;
  const card = lookOf(offer, item);
  // On a computer it stands large, and there is time for the large photo. Until then the small one is there.
  const hasColumns = useHasColumns();
  const whole = useAnswer(
    'GET /v1/items/{itemId}',
    hasColumns && itemId !== null && card.photo !== null ? { path: { itemId } } : 'skip',
  ).data;
  const front = whole?.photos.find(({ kind }) => kind === 'front');
  const large = front?.links?.large;
  const { decline } = useAnswers();
  const putAnswer = usePutAnswer();
  const amount = money(amountCents);

  async function sayNo() {
    const isSure = await ask({
      title: `Decline ${amount}?`,
      text: `${other.displayName} hears that you said no.`,
      yes: 'Decline',
      no: 'Not now',
    });
    if (!isSure) return;
    const { answer, error } = await decline.send({ path: { offerId: id } });
    if (answer !== undefined) {
      putAnswer(id, answer);
      toast('You said no.');
    } else if (JUST_OVER.has(error.code)) toast('This offer has changed.');
  }
  const about = <span className="sr">, {card.name}</span>;
  return (
    <li className="desk-offer">
      <Link className="home-card desk-card" href={`/deals/offers/${id}`}>
        <span className="sr">{card.about ?? card.name}</span>
        <Picture
          className="desk-stand"
          src={large ?? card.photo}
          cut={large ? front?.cut : card.cut}
          number={card.number}
          isNumberSaid={card.about !== undefined}
        />
      </Link>
      <div className="desk-words">
        <div className="desk-name">
          <p className="desk-left">
            <TimeLeft until={offer.expiresAt} onEnd={onEnd} />
          </p>
          <b className="home-name">{card.name}</b>
          <p className="muted">{card.kind}</p>
        </div>
        <dl className="desk-nums">
          <div className="desk-bid">
            <dt>Offer</dt>
            <dd>{amount}</dd>
          </div>
          <div className="desk-asks">
            <dt>You ask</dt>
            <dd>
              {inCollection
                ? 'Not for sale'
                : askingPriceCents === null
                  ? 'Ask me'
                  : money(askingPriceCents)}
            </dd>
          </div>
          <div className="desk-from">
            <dt>From</dt>
            <dd>{other.displayName}</dd>
          </div>
        </dl>
        {/* Yes at the left, no at the far right and in grey, and room between them: one thumb in a loud hall. */}
        <div className="desk-answer">
          <Button
            kind="second"
            isDisabled={decline.isSending}
            onTap={() => onOpen('yes', offer, card)}
          >
            Accept {amount}
            {about}
          </Button>
          <Button isDisabled={decline.isSending} onTap={() => onOpen('counter', offer, card)}>
            Counter{about}
          </Button>
          <Button isBusy={decline.isSending} onTap={sayNo} needsConnection>
            Decline{about}
          </Button>
          {!JUST_OVER.has(decline.error?.code ?? '') && <Refused by={decline} />}
        </div>
      </div>
    </li>
  );
}
