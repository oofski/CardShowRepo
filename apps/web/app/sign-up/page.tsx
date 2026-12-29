import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { connection } from 'next/server';

import { describe } from '../../src/server/describe.ts';
import { webConfig } from '../../src/server/settings.ts';
import { known } from '../../src/server/website.ts';
import { SignUp } from '../../src/site/SignUp.tsx';

/** While the app is coming soon there is nothing to sign up for. */
async function needOpen(): Promise<void> {
  await connection();
  if (!webConfig().site.isOpen) notFound();
}

export async function generateMetadata(): Promise<Metadata> {
  await needOpen();
  return describe({
    path: '/sign-up',
    title: 'Sign up',
    description: 'Sign up with a code by email. One account to buy and to sell cards.',
    picture: '/site/preview.jpg',
    isIndexed: true,
  });
}

export default async function Page() {
  await needOpen();
  // In a test version everybody has a number already.
  if (!webConfig().settings.hasMailCodes) redirect('/sign-in');
  return <SignUp known={await known()} />;
}
