import './legal.css';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { connection } from 'next/server';
import { Fragment, type ReactNode } from 'react';

import { announced, inForce, legalDay } from '../legal.ts';
import { describe } from '../server/describe.ts';
import { type LegalKind, legalText } from '../server/legal.ts';
import { webConfig } from '../server/settings.ts';
import { known } from '../server/website.ts';
import { LegalText } from './LegalText.tsx';
import { Site } from './Site.tsx';

const TITLES = { terms: 'Terms', privacy: 'Privacy' };
const DESCRIPTIONS = {
  terms: 'The terms for this website and for the app.',
  privacy: 'What we do with your data.',
};

function versionsOf(kind: LegalKind) {
  const all = webConfig().settings[kind];
  const now = Date.now();
  return { all, present: inForce(all, now), next: announced(all, now) };
}

/** `version`: that of an address such as /terms/2027-03-01. */
export async function describeLegal(kind: LegalKind, version?: string): Promise<Metadata> {
  await connection();
  const { all, present } = versionsOf(kind);
  if (version !== undefined && !all.includes(version)) notFound();
  const holds = present !== undefined && (version ?? present) === present;
  return describe({
    // The text that holds has two addresses, and a search engine should know one of them.
    path: version === undefined || holds ? `/${kind}` : `/${kind}/${version}`,
    title: TITLES[kind] + (version === undefined ? '' : ` from ${legalDay(version)}`),
    description: DESCRIPTIONS[kind],
    isIndexed: holds,
  });
}

async function Page({ kind, children }: { kind: LegalKind; children: ReactNode }) {
  return (
    <Site known={await known()} here={`/${kind}`}>
      <article className="site-text legal-page">
        <h1>{TITLES[kind]}</h1>
        {children}
      </article>
    </Site>
  );
}

/** /terms and /privacy: what holds today, whatever day it is. */
export async function PresentText({ kind }: { kind: LegalKind }) {
  await connection();
  const { all, present, next } = versionsOf(kind);
  const older = all.filter((version) => present !== undefined && version < present);
  return (
    <Page kind={kind}>
      {next !== undefined && (
        <p>
          {`${present === undefined ? 'Our first text' : 'A new version'} takes effect on ${legalDay(next)}. `}
          <a href={`/${kind}/${next}`}>Read it</a>.
        </p>
      )}
      {present === undefined && next === undefined && <NothingYet kind={kind} />}
      {present !== undefined && (
        <>
          <p className="muted">In force since {legalDay(present)}.</p>
          <LegalText text={legalText(kind, present) ?? ''} />
        </>
      )}
      {older.length > 0 && (
        <p className="legal-older">
          Older versions:{' '}
          {older.toReversed().map((version, index) => (
            <Fragment key={version}>
              {index > 0 && ', '}
              <a href={`/${kind}/${version}`}>{legalDay(version)}</a>
            </Fragment>
          ))}
          .
        </p>
      )}
    </Page>
  );
}

function NothingYet({ kind }: { kind: LegalKind }) {
  if (kind === 'terms') {
    return <p>We have no terms yet. When we have some, they stand here, and the app tells you.</p>;
  }
  const { supportEmail } = webConfig().settings;
  return (
    <p>
      We have not written this page yet. When we have, it stands here. Do you have a question about
      your data? Write to <a href={`mailto:${supportEmail}`}>{supportEmail}</a>.
    </p>
  );
}

/** /terms/2027-03-01: exactly this text, for ever. People have agreed to it. */
export async function OneText({ kind, version }: { kind: LegalKind; version: string }) {
  await connection();
  const { all, present } = versionsOf(kind);
  const text = all.includes(version) ? legalText(kind, version) : undefined;
  if (text === undefined) notFound();
  const readPresent = present !== undefined && (
    <>
      {' '}
      <a href={`/${kind}`}>Read the present one</a>.
    </>
  );
  const nextDay = all[all.indexOf(version) + 1];
  let state: ReactNode = `In force since ${legalDay(version)}.`;
  if (present === undefined || version > present) {
    state = (
      <>
        This version is not in force yet. It takes effect on {legalDay(version)}.{readPresent}
      </>
    );
  } else if (version < present && nextDay !== undefined) {
    state = (
      <>
        {`This version is not in force any more. It was from ${legalDay(version)} to ${legalDay(nextDay)}.`}
        {readPresent}
      </>
    );
  }
  return (
    <Page kind={kind}>
      <p className={version === present ? 'muted' : undefined}>{state}</p>
      <LegalText text={text} />
    </Page>
  );
}
