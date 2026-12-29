import type { ReactNode } from 'react';

import { Picture, type PictureName } from './Picture.tsx';

/** The black button. Each page has one thing that it wants people to do. */
export function MainLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a className="button main" href={href}>
      {children}
    </a>
  );
}

export function More({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a className="more-link" href={href}>
      {children}
    </a>
  );
}

export function MailLink({ address }: { address: string }) {
  return <a href={`mailto:${address}`}>{address}</a>;
}

/** The first part of a page and the last one: a few words, and one picture next to them. */
export function Hero({ picture, children }: { picture: ReactNode; children: ReactNode }) {
  return (
    <section className="case beside">
      <div className="in">
        <div className="words">{children}</div>
        {picture}
      </div>
    </section>
  );
}

/** Two things next to each other, or one below the other on a phone. `isTurned`: the second one stands left. */
export function Pair({ isTurned = false, children }: { isTurned?: boolean; children: ReactNode }) {
  return (
    <section className="part">
      <div className={isTurned ? 'in pair turned' : 'in pair'}>{children}</div>
    </section>
  );
}

/** Words, and below them a picture as wide as the window. */
export function Full({ picture, children }: { picture: ReactNode; children: ReactNode }) {
  return (
    <section className="part full">
      <div className="in">
        <div className="words">{children}</div>
      </div>
      {picture}
    </section>
  );
}

/** One sentence that stands alone, in large letters and two lines. */
export function Loud({ lines, children }: { lines: [string, string]; children: ReactNode }) {
  return (
    <section className="part loud">
      <div className="in">
        <div className="words">
          <h2>
            <span>{lines[0]}</span> <span>{lines[1]}</span>
          </h2>
          {children}
        </div>
      </div>
    </section>
  );
}

interface Titled {
  title: string;
  text: string;
}

export function TwoThings({ things }: { things: [Titled, Titled] }) {
  return (
    <section className="part">
      <div className="in two-things">
        {things.map(({ title, text }) => (
          <div key={title}>
            <h2>{title}</h2>
            <p className="text">{text}</p>
          </div>
        ))}
      </div>
    </section>
  );
}

export function Steps({ steps }: { steps: Titled[] }) {
  return (
    <ol className="steps-large">
      {steps.map(({ title, text }) => (
        <li key={title}>
          <h3>{title}</h3>
          <p className="text">{text}</p>
        </li>
      ))}
    </ol>
  );
}

/** What the founder wants people to remember: a booth is open all the time. On the home page and on that for sellers. */
export function OpenAllTheTime({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <section className="part">
      <div className="in pair start">
        <div className="words">
          <h2>{title}</h2>
          {children}
        </div>
        <Steps
          steps={[
            {
              title: 'Before the show',
              text: 'Buyers look through your cards from home, and write to you about the ones they want. So you know what to bring.',
            },
            {
              title: 'During the show',
              text: 'They see which table is yours. They send offers while you stand at your booth, and you tap “Sold at booth”.',
            },
            {
              title: 'After the show',
              text: 'What you did not sell stays online. Buyers go on finding it, and write to you until the next show.',
            },
          ]}
        />
      </div>
    </section>
  );
}

/** As the steps, but without numbers: none of them comes first. */
export function FourThings({ things }: { things: [Titled, Titled, Titled, Titled] }) {
  return (
    <ul className="four">
      {things.map(({ title, text }) => (
        <li key={title}>
          <h3>{title}</h3>
          <p className="text">{text}</p>
        </li>
      ))}
    </ul>
  );
}

/** Short sentences below a heading. `children`: the points of the list. `after`: what stands below it. */
export function GoodToKnow({
  title = 'Good to know',
  after,
  children,
}: {
  title?: string;
  after?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="part know">
      <div className="in">
        <h2>{title}</h2>
        <ul className="site-list">{children}</ul>
        {after}
      </div>
    </section>
  );
}

/** The last part of a page. It asks for the same as the first one. */
export function End({
  title,
  text,
  picture,
  children,
}: {
  title: string;
  text: string;
  picture: PictureName;
  children: ReactNode;
}) {
  return (
    <Hero picture={<Picture name={picture} />}>
      <h2>{title}</h2>
      <p className="lead">{text}</p>
      {children}
    </Hero>
  );
}

/** The last part of every page while the app is coming soon. `href`: the waitlist, with what the reader of this page does. */
export function EndSoon({
  appName,
  href,
  picture,
}: {
  appName: string;
  href: string;
  picture: PictureName;
}) {
  return (
    <End
      title="Be there when it opens."
      text={`Leave your email, and we write to you when ${appName} opens.`}
      picture={picture}
    >
      <MainLink href={href}>Join the waitlist</MainLink>
    </End>
  );
}
