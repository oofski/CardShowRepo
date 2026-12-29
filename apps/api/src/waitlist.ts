import { type Database, type Transaction, users, waitlist, writeAudit } from '@app/db';
import { and, desc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { z } from 'zod';

import { type contactSearchSchema, hasPart } from './admin-people.ts';
import { emailSchema, lineSchema } from './fields.ts';
import { comesAfter, cutPage, microsecondsOf } from './pages.ts';

export const waitlistInputSchema = z.strictObject({
  // Never one that begins with + or -, which a spreadsheet reads as a formula: in the file an email has to stay as it is.
  email: emailSchema.regex(/^\w/),
  phone: z
    .string()
    .regex(/^\+1[2-9]\d{9}$/)
    .optional()
    .describe('A number of the United States. Leave it out when they typed none'),
  sells: z.boolean().optional().describe('Sells cards'),
  buys: z.boolean().optional().describe('Buys cards'),
  runsShows: z.boolean().optional().describe('Runs card shows'),
  place: lineSchema(80).optional().describe('A city or a show. Leave it out when they typed none'),
});

/** A second time only adds what was missing, so nobody can change what somebody else has said. */
export async function joinWaitlist(
  db: Database,
  {
    email,
    phone,
    sells = false,
    buys = false,
    runsShows = false,
    place,
  }: z.output<typeof waitlistInputSchema>,
): Promise<void> {
  await db
    .insert(waitlist)
    .values({ email, phone, sells, buys, runsShows, place })
    .onConflictDoUpdate({
      target: waitlist.email,
      set: {
        phone: sql`coalesce(${waitlist.phone}, excluded.phone)`,
        sells: sql`${waitlist.sells} or excluded.sells`,
        buys: sql`${waitlist.buys} or excluded.buys`,
        runsShows: sql`${waitlist.runsShows} or excluded.runs_shows`,
        place: sql`coalesce(${waitlist.place}, excluded.place)`,
      },
    });
}

export const waitlistCountsSchema = z.object({
  all: z.int(),
  withPhone: z.int().describe('With a phone number'),
  sells: z.int(),
  buys: z.int(),
  runsShows: z.int(),
});

export async function countWaitlist(
  db: Pick<Database, 'select'>,
): Promise<z.output<typeof waitlistCountsSchema>> {
  const those = (
    column: typeof waitlist.sells | typeof waitlist.buys | typeof waitlist.runsShows,
  ) => sql<number>`(count(*) filter (where ${column}))::int`;
  const [counts] = await db
    .select({
      all: sql<number>`count(*)::int`,
      withPhone: sql<number>`count(${waitlist.phone})::int`,
      sells: those(waitlist.sells),
      buys: those(waitlist.buys),
      runsShows: those(waitlist.runsShows),
    })
    .from(waitlist);
  return counts ?? { all: 0, withPhone: 0, sells: 0, buys: 0, runsShows: 0 };
}

export const waitingPersonSchema = z
  .object({
    email: z.string().describe('Nobody has checked whose it is'),
    phone: z.string().nullable().describe('+12025550100'),
    sells: z.boolean().describe('The form asked for these three and for the place until 1.0.22'),
    buys: z.boolean(),
    runsShows: z.boolean(),
    place: z.string().nullable(),
    hasAccount: z.boolean().describe('Somebody with an account has confirmed this email'),
    createdAt: z.date().describe('When they joined'),
  })
  .meta({ id: 'WaitingPerson' });

/** Who is on it, the newest first. Only ever for admins (D70). */
export async function findWaiting(
  db: Pick<Database, 'select' | '$count'>,
  { q, after, limit }: z.output<typeof contactSearchSchema>,
) {
  const { createdAt, id, email, phone } = waitlist;
  const isWanted = hasPart(q, [email], phone);
  const found = await db
    .select({ row: waitlist, microseconds: microsecondsOf(createdAt) })
    .from(waitlist)
    .where(and(isWanted, comesAfter(createdAt, id, after)))
    .orderBy(desc(createdAt), desc(id))
    .limit(limit + 1);
  const { rows, next } = cutPage(found, limit, ({ row, microseconds }) => ({
    id: row.id,
    microseconds,
  }));
  const emails = rows.map(({ row }) => row.email);
  const known = await db
    .select({ email: users.email })
    .from(users)
    .where(and(inArray(users.email, emails), isNotNull(users.emailConfirmedAt)));
  const withAccount = new Set(known.map((one) => one.email));
  return {
    people: rows.map(({ row: { id: _id, updatedAt: _updatedAt, ...person } }) => ({
      ...person,
      hasAccount: withAccount.has(person.email),
    })),
    count: await db.$count(waitlist, isWanted),
    next,
  };
}

/**
 * A text for a spreadsheet. One that begins with = + - @, or with a sign that looks like them, could run as a formula,
 * so it gets a ' in front. In some countries a ; begins a new cell, and what stands behind it could be one too.
 */
export function csvCell(text: string): string {
  const plain = text.replaceAll(';', ',');
  // NFKD and not NFKC, which would make one sign of a = with a stroke behind it.
  const safe = /^\s*[=+\-@]/.test(plain.normalize('NFKD')) ? `'${plain}` : plain;
  return `"${safe.replaceAll('"', '""')}"`;
}

const HEAD = [
  'Email',
  'Phone',
  'Sells cards',
  'Buys cards',
  'Runs shows',
  'City or show',
  'Joined',
];
/** Without it Excel takes the text for an older kind, and José becomes JosÃ©. */
const UTF8_MARK = '\ufeff';
const yes = (is: boolean) => (is ? 'yes' : '');
/** +12025550100 -> (202) 555-0100. A text that begins with + could run as a formula. */
const phoneText = (phone: string) => phone.replace(/^\+1(\d{3})(\d{3})(\d{4})$/, '($1) $2-$3');

/** Everybody, for the mail that a person sends one day. The history says who took them, and how many they were. */
export async function takeWaitlist(
  tx: Transaction,
  adminId: string,
): Promise<{ people: number; csv: string }> {
  const people = await tx
    .select()
    .from(waitlist)
    .orderBy(desc(waitlist.createdAt), desc(waitlist.id));
  await writeAudit(tx, {
    actorId: adminId,
    action: 'waitlist.taken',
    entity: 'user', // a list has no id
    entityId: adminId,
    after: { people: people.length },
  });
  const lines = people.map(({ email, phone, sells, buys, runsShows, place, createdAt }) => [
    email,
    phoneText(phone ?? ''),
    yes(sells),
    yes(buys),
    yes(runsShows),
    place ?? '',
    createdAt.toISOString().slice(0, 10),
  ]);
  const text = [HEAD, ...lines].map((line) => `${line.map(csvCell).join(',')}\r\n`).join('');
  return { people: people.length, csv: UTF8_MARK + text };
}

/** @returns whether they were on it. The history gets the id of the row and not the email, because it stays for ever. */
export async function leaveWaitlist(
  tx: Transaction,
  adminId: string,
  email: string,
): Promise<boolean> {
  const [gone] = await tx
    .delete(waitlist)
    .where(eq(waitlist.email, email))
    .returning({ id: waitlist.id });
  if (gone === undefined) return false;
  await writeAudit(tx, {
    actorId: adminId,
    action: 'waitlist.removed',
    entity: 'waitlist',
    entityId: gone.id,
  });
  return true;
}
