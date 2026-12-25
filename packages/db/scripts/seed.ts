// Fills the local database with made-up data, for people who want to look at something.
import { loadConfig } from '@app/config';
import { Client } from 'pg';

import { addSampleData } from '../src/testing.ts';

const SIZE = {
  sellers: 200,
  cards: 6_000,
  boxes: 100,
  listings: 5_000,
  privateItems: 1_000,
  shows: 20,
  boothsPerShow: 40,
};

async function hasItems(url: string): Promise<boolean> {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    return (await client.query('select from app.items limit 1')).rows.length > 0;
  } finally {
    await client.end();
  }
}

/** Why nothing is added, or undefined when it was. */
async function seed(): Promise<string | undefined> {
  const { isLocal, database } = loadConfig(process.env);
  // tls is only false for an address of this computer. A tunnel to a real database has one too.
  if (!isLocal || database.tls !== false)
    return 'This only works with a database on this computer.';
  if (await hasItems(database.url)) return 'There are items already, so nothing was added.';
  process.stdout.write(`Adding made-up data to ${new URL(database.url).pathname.slice(1)}...\n`);
  await addSampleData(database, SIZE);
  return undefined;
}

const refusal = await seed();
if (refusal === undefined) {
  const { sellers, cards, listings, privateItems, shows } = SIZE;
  process.stdout.write(
    `Added ${sellers} sellers, ${cards} cards, ${listings} published and ${privateItems} private items, and ${shows} shows.\n` +
      'Nothing has a photo, and nobody can sign in as one of these sellers.\n',
  );
} else {
  process.stderr.write(`${refusal}\n`);
  process.exitCode = 1;
}
