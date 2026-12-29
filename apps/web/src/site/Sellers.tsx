import { spanText } from '../text/states.ts';
import {
  End,
  EndSoon,
  Full,
  GoodToKnow,
  Loud,
  MailLink,
  MainLink,
  More,
  OpenAllTheTime,
  Pair,
  Steps,
  TwoThings,
} from './parts.tsx';
import { Picture, Screen } from './Picture.tsx';
import { plansOf } from './plans.ts';
import { type Known, Site } from './Site.tsx';

const NO_SIGNAL = {
  title: 'No signal in the hall?',
  text: 'Mark a card as sold anyway. Your phone keeps the sale and sends it when you are back online.',
};
/** With the tick that the waitlist sets. */
const WAITLIST = '/waitlist#selling';

export function Sellers({ known }: { known: Known }) {
  const { appName, supportEmail, isOpen, hasMailCodes, payments, times } = known;
  const plans = plansOf(known.plans);
  const isSoldOnline = isOpen && payments === true;
  // Without payments nobody can have a paid plan, so an open website says nothing of them.
  const planned = !isOpen || isSoldOnline ? plans : undefined;
  const start = isOpen ? (
    <MainLink href="/sell">Start selling</MainLink>
  ) : (
    <MainLink href={WAITLIST}>Join the waitlist</MainLink>
  );
  return (
    <Site known={known} here="/for-sellers">
      <section className="case above">
        <div className="in">
          <div className="words">
            <h1>Your booth never closes.</h1>
            <p className="lead">
              It stays open before, during and after the show, so your inventory never stalls.
              Buyers see what you have, and ask for the cards they want.
              {!isOpen && (
                <>
                  {' '}
                  <b>Coming soon.</b>
                </>
              )}
            </p>
            {start}
          </div>
        </div>
        <Picture name="table" isFirst wide="100vw" />
      </section>

      <OpenAllTheTime title="Open before, during and after.">
        <p className="lead">
          Between two shows your cards are not packed away. Buyers go on looking, and you hear from
          them.
        </p>
      </OpenAllTheTime>
      <Pair>
        <div className="words">
          <h2>Your inventory, on your phone.</h2>
          <p className="lead">
            Scan a slab, type a card in, or add a whole list from a spreadsheet.
          </p>
          <p className="text muted">
            The scan reads the number of a slab, and you add the rest. Only you see what a card cost
            you. A list has to be saved as CSV. The app also takes sealed boxes.
          </p>
        </div>
        <Picture name="scan" sizes="92vw" wide="46vw" />
      </Pair>
      <Pair isTurned>
        <div className="words">
          <h2>No buyer sees a card until you say so.</h2>
          <p className="lead">
            Then you choose: for sale now, at your next show, or “Coming soon” without a price. For
            one card, or for many at once.
          </p>
          <p className="text muted">
            Buyers who have the card on their want list hear from us when your price fits. You do
            not see these lists.
          </p>
        </div>
        <Screen name="app-who" isWhole />
      </Pair>
      <Full picture={<Picture name="sign" wide="100vw" />}>
        <h2>One code for your whole table.</h2>
        <p className="lead">
          Print your QR code and stand it next to your cards. Whoever scans it sees every card that
          you show online, also those that are not on the table.
        </p>
      </Full>
      <Pair>
        <div className="words">
          <h2>All your deals in one place.</h2>
          <p className="lead">
            Offers, messages and sales. Buyers write to you while you stand at your booth. You
            accept, name another price, or say no. When you accept, the card is held for{' '}
            {spanText(times?.boothHoldMinutes)}, and the buyer comes to you.
          </p>
        </div>
        <Screen name="app-offer" isWhole />
      </Pair>
      <Loud lines={['Get paid at your booth.', 'We take no fee.']}>
        <p className="lead">
          The buyer pays you directly.{planned && ' It is the same on every plan.'} You tap “Sold”,
          and the app keeps the price and the day.
        </p>
        <More href="/pricing">{isOpen ? 'See the prices' : 'See the planned prices'}</More>
      </Loud>
      {planned && (
        <Pair isTurned>
          <div className="words">
            <h2>Did the show pay off?</h2>
            <p className="lead">
              Type in what your cards and your table cost you. The {planned.seller.price} plan shows
              your profit. The {planned.team.price} plan also shows it for each show.
            </p>
          </div>
          <Screen name="app-money" isWhole />
        </Pair>
      )}
      {isSoldOnline && (
        <Pair>
          <div className="words">
            <h2>Sell online, too.</h2>
            <p className="lead">
              Switch on “Also sell it online” for a card. Buyers can then send you offers from home,
              also when there is no show, and bid on graded cards.
            </p>
          </div>
          <Steps
            steps={[
              {
                title: 'Show who you are',
                text: 'You give your ID and your bank account to Stripe, our payment service, and not to us.',
              },
              {
                title: 'Send the card',
                text: 'The buyer pays when you accept. You send the card with a tracking number.',
              },
              {
                title: 'Get your money',
                text: `It goes to your account at Stripe after the buyer has had ${spanText(times?.inspectionMinutes)} to look at the card, when they report no problem. From there it goes to your bank.`,
              },
            ]}
          />
        </Pair>
      )}

      {isOpen ? (
        <>
          <TwoThings
            things={[
              NO_SIGNAL,
              {
                title: 'Say where you stand.',
                text: 'Choose the show and type your table number. Buyers see it at once. Until the show confirms it, they read that only you say so.',
              },
            ]}
          />
          <GoodToKnow>
            <li>
              {hasMailCodes
                ? 'You sign up, confirm your email address and a US phone number,'
                : 'You sign in with a test number,'}{' '}
              and tap “Open my shop”.
            </li>
            <li>
              Your show is not in the list? Write to <MailLink address={supportEmail} />.
            </li>
            {isSoldOnline && (
              <li>
                The price of each card sold online is public. Your name does not stand next to it.
              </li>
            )}
          </GoodToKnow>
          <End
            title="Put your first card online."
            text={
              plans
                ? `Add as many cards as you like, and show ${plans.limit} of them for free.`
                : 'Add as many cards as you like.'
            }
            picture="end-sellers"
          >
            {start}
          </End>
        </>
      ) : (
        <>
          <TwoThings
            things={[
              NO_SIGNAL,
              {
                title: 'Selling online comes later.',
                text: 'Later you can also get offers and bids from home, and send the card.',
              },
            ]}
          />
          <EndSoon appName={appName} href={WAITLIST} picture="end-sellers" />
        </>
      )}
    </Site>
  );
}
