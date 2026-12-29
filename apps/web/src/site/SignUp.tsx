import { type Known, Site } from './Site.tsx';

export function SignUp({ known }: { known: Known }) {
  const { minimumAge } = known;
  return (
    <Site known={known} here="/sign-up">
      <section className="case site-text">
        <h1>Sign up</h1>
        <p className="lead">
          You type your email address, and we send you a code. There is no password.
        </p>
        <div className="both">
          <a className="button main" href="/sign-in">
            Sign up to buy
          </a>
          <a className="button second" href="/sign-in?next=%2Fsell">
            Sign up to sell
          </a>
        </div>
        <p>It is one account for both. If you have one already, the same buttons sign you in.</p>
        <h2>What you need</h2>
        <ul className="site-list">
          <li>An email address.</li>
          <li>
            A US phone number, before you write to a seller, make an offer or open a shop. We send a
            code there too.
          </li>
          {minimumAge !== undefined && <li>You have to be {minimumAge} or older.</li>}
        </ul>
        <h2>What others see</h2>
        <ul className="site-list">
          <li>
            The names that you choose: a short one, which you cannot change later, and your own name
            or that of your shop.
          </li>
          <li>Not your email address, and not your phone number.</li>
        </ul>
        <h2>The app on your phone</h2>
        <p>
          It runs in the browser, so there is nothing to download. On your home screen it opens like
          every other app.
        </p>
        <ul className="site-list">
          <li>
            <b>iPhone:</b> open this site in Safari, tap Share (it can be behind the three dots),
            and then “Add to Home Screen”. Do it before you sign in, because the app there has a
            sign-in of its own.
          </li>
          <li>
            <b>Android:</b> open this site in Chrome, open the menu, and tap “Install app” or “Add
            to Home screen”.
          </li>
        </ul>
        <p>
          You only want to look around? <a href="/cards">See all cards</a>. That needs no account.
        </p>
      </section>
    </Site>
  );
}
