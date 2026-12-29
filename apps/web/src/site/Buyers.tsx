import { spanText } from '../text/states.ts';
import {
  End,
  EndSoon,
  GoodToKnow,
  Hero,
  Loud,
  MailLink,
  MainLink,
  Pair,
  Steps,
  TwoThings,
} from './parts.tsx';
import { Picture, Screen } from './Picture.tsx';
import { type Known, Site } from './Site.tsx';

/** Our own cards, and never those of a seller. A computer shows all of them next to each other. */
const ROW = ['tile-1', 'tile-2', 'tile-3', 'tile-4', 'tile-5'] as const;
/** With the tick that the waitlist sets. */
const WAITLIST = '/waitlist#buying';

export function Buyers({ known }: { known: Known }) {
  const { appName, supportEmail, isOpen, hasMailCodes, payments, minimumAge, times } = known;
  const isSoldOnline = isOpen && payments === true;
  const inspection = spanText(times?.inspectionMinutes);
  const [offer, bid] = [spanText(times?.onlineOfferMinutes), spanText(times?.bidMinutes)];
  const answer =
    offer === bid
      ? `${offer} to answer`
      : `${offer} to answer an offer, and ${bid} to answer a bid`;
  const later = isOpen
    ? ''
    : ' Later you can also pay online, have cards sent to you, and bid on the card and the grade that you want.';
  const start = isOpen ? (
    <MainLink href="/cards">See all cards</MainLink>
  ) : (
    <MainLink href={WAITLIST}>Join the waitlist</MainLink>
  );
  return (
    <Site known={known} here="/for-buyers">
      <Hero picture={<Picture name="field" isFirst />}>
        <h1>Find the card before you walk the floor.</h1>
        <p className="lead">
          See which booth has it, and go straight there. Keep your want list and your deals in one
          place.
          {!isOpen && (
            <>
              {' '}
              <b>Coming soon.</b>
            </>
          )}
        </p>
        {start}
      </Hero>

      <Pair isTurned>
        <div className="words">
          <h2>The card tells you where it is.</h2>
          <p className="lead">
            Search for a player, a set or a number. The card shows its price and its booth, as soon
            as the seller has added them.
          </p>
          <p className="lead">Looking is free and needs no account.</p>
        </div>
        <Screen name="app-card" />
      </Pair>
      <section className="part full">
        <div className="in">
          <div className="words">
            <h2>Your want list keeps looking.</h2>
            <p className="lead">
              Write down the card that you look for, and the most that you want to pay. We tell you
              when a seller lists one for that or less.
            </p>
            <p className="text muted">
              Sellers do not see your list. At the show, you see what we found in the order of the
              tables.
            </p>
          </div>
        </div>
        {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- on a phone it scrolls, also for somebody without a mouse */}
        <div className="strip" tabIndex={0} role="group" aria-label="Five graded cards">
          <ul>
            {ROW.map((name) => (
              <li key={name}>
                <Picture name={name} sizes="min(68vw, 288px)" wide="min(22vw, 283px)" />
              </li>
            ))}
          </ul>
        </div>
      </section>
      <Loud lines={['Make an offer.', 'Then walk over.']}>
        <p className="lead">
          While the show is on, you send an offer in the app. When the seller accepts it, the card
          is held for you for {spanText(times?.boothHoldMinutes)}. You look at it and pay the seller
          at the booth.
        </p>
        <p className="text muted">
          For an offer you need a free account
          {hasMailCodes && ', with your email and a US phone number'}.
          {minimumAge !== undefined && ` You have to be ${minimumAge} or older.`}
        </p>
        <p className="text muted">
          The cards come from the sellers, not from us. So look at a card before you pay.
        </p>
      </Loud>
      {isSoldOnline && (
        <section className="part">
          <div className="in pair start">
            <div className="words">
              <h2>Buying online</h2>
              <p className="lead">Look for the word “Ships”.</p>
            </div>
            <Steps
              steps={[
                {
                  title: 'Make an offer, or bid',
                  text: `You can do this from home, also when there is no show. Bids are for a graded card in one exact grade. Sellers have ${answer}. Nothing is charged until the seller says yes.`,
                },
                {
                  title: 'Pay',
                  text: 'When the seller says yes, your payment card is charged at once.',
                },
                {
                  title: 'Get the card',
                  text: `The seller sends it with a tracking number, only to addresses in the United States. They get the money after you have had ${inspection} to look at the card.`,
                },
              ]}
            />
          </div>
        </section>
      )}

      <section className="part">
        <div className="in">
          <div className="words">
            <h2>Show your collection.</h2>
            <p className="lead">
              Take a picture of a card, graded or not, and it becomes a clean studio picture. Only
              you see it, until you show your collection to everyone.
            </p>
            <p className="lead">
              Then everyone can look at it: the pictures, what each card is, and its grade. Send the
              link to your friends. It shows no price. People can make you an offer, and you can
              switch that off.
            </p>
            <p className="text muted">
              You need a free account, and no shop. You can hide your collection again at any time.
            </p>
          </div>
        </div>
      </section>

      <TwoThings
        things={[
          {
            title: 'Start at home.',
            text: `Look through the cards before the show, and write to the seller.${later}`,
          },
          {
            title: 'Do you like what a seller has?',
            text: 'Follow the seller, and we tell you about new cards. Follow a card, and we tell you when its price drops.',
          },
        ]}
      />
      {isOpen ? (
        <>
          <GoodToKnow>
            {payments === false && (
              <li>Nobody can pay online here at the moment. You pay the seller at the booth.</li>
            )}
            <li>A card is held for you? You and the seller can both end that earlier.</li>
            <li>
              Others see the name that you choose. We do not show them your email address or your
              phone number.
              {isSoldOnline && ' When you buy online, the seller sees where to send the card.'}
            </li>
            {isSoldOnline && (
              <>
                <li>
                  No returns, unless the card is damaged, fake or the wrong one. Tell us within{' '}
                  {inspection} after it has arrived, with a photo. When you and the seller do not
                  agree, we decide.
                </li>
                <li>
                  The card never came? You can tell us from{' '}
                  {spanText(times?.notReceivedAfterMinutes)} after it was sent.
                </li>
              </>
            )}
            <li>
              Something is wrong with a card or a person? Report it in the app, and one of us reads
              it.
            </li>
            <li>
              Somebody uses your photo here? Write to <MailLink address={supportEmail} /> and send
              us the address of the page. You need no account for that.
            </li>
          </GoodToKnow>
          <End
            title="Look around first."
            text="It is free, and you need no account."
            picture="end-buyers"
          >
            {start}
          </End>
        </>
      ) : (
        <EndSoon appName={appName} href={WAITLIST} picture="end-buyers" />
      )}
    </Site>
  );
}
