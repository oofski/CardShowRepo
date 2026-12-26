import { isDeepStrictEqual } from 'node:util';

import { cards, items, type Transaction, wantItems, wantMatches } from '@app/db';
import { type CardIdentity, cardIdentityKey, isSamePlayer } from '@app/domain';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';

type NamedCard = CardIdentity & { identityKey: string };

/** A card as a want keeps it: without its id, because it may not be in the catalog yet, or go again. */
export function identityOf(card: CardIdentity): CardIdentity {
  const { sport, brand, year, setName, insertName, cardNumber, variation, parallel, player } = card;
  return { sport, brand, year, setName, insertName, cardNumber, variation, parallel, player };
}

/** For several cards all at once: the job of a listing takes the wants of many cards in this order too. */
export const lockWants = (tx: Transaction, keys: readonly string[]) =>
  tx
    .select()
    .from(wantItems)
    .where(inArray(wantItems.productKey, [...keys]))
    .orderBy(asc(wantItems.id))
    .for('update');
type Want = Awaited<ReturnType<typeof lockWants>>[number];

/** Of these, a person can have one for each card. */
const slotOf = ({ userId, copy, grader, grade }: Want) => [userId, copy, grader, grade].join('|');

/**
 * Whoever looks for a card still looks for it when it gets another name or key, or becomes another card. A want with
 * another player under its number is about something else. In no log and no audit entry (D33).
 *
 * Only when nobody can mean another card by the old name: the number is still the same, an admin says that the name
 * was a mistake, or a checklist takes the number. Otherwise whoever looks for the base card would get the gold one, and
 * nobody could tell the two apart any more. And never when a seller corrects a card: a want keeps what the person said,
 * or every seller could write into the lists of others.
 *
 * The caller holds the card, and the catalog too when the key changes. So nobody can add a want for one of the two
 * meanwhile (see readCard() in wants.ts): Postgres would refuse the second one, and write it into its log.
 *
 * @returns whether somebody looks for another card now.
 */
export async function moveWants(
  tx: Transaction,
  old: NamedCard,
  into: NamedCard,
): Promise<boolean> {
  const card = identityOf(into);
  // Not even its time changes then: that says since when someone could know of an item.
  if (old.identityKey === into.identityKey && isDeepStrictEqual(identityOf(old), card))
    return false;
  const wants = await lockWants(tx, [old.identityKey, into.identityKey]);
  const isMoving = (want: Want) =>
    want.productKey === old.identityKey && isSamePlayer(want.card, old);
  const present = wants.filter((want) => want.productKey === into.identityKey && !isMoving(want));
  const presentIn = new Map(present.map((want) => [slotOf(want), want]));

  const moved: string[] = [];
  const doubles: Double[] = [];
  for (const want of wants.filter(isMoving)) {
    const other = presentIn.get(slotOf(want));
    // One for a player who is not on the card fits nothing, so it does not stand in the way.
    const isDouble = other !== undefined && isSamePlayer(other.card, into);
    if (!isDouble) moved.push(want.id);
    if (other === undefined) continue;
    doubles.push(isDouble ? { gone: want.id, kept: other.id } : { gone: other.id, kept: want.id });
  }
  if (doubles.length > 0) await removeDoubles(tx, doubles);
  if (moved.length === 0) return false;
  await tx.update(wantItems).set({ productKey: into.identityKey, card }).where(isOneOf(moved));
  return true;
}

/**
 * The other answer: there is a card with the old name too, so the wants for it stay as they are. But when a checklist
 * had taken the number of the old card, they have a key that no other card can get (see importCards). They get the
 * number itself, or nobody would tell them of the real card. Not where someone has an entry under that number too: it
 * can be for the player of the list, and nobody may lose it.
 *
 * The caller holds the old card and the catalog, as for moveWants().
 *
 * @returns the card that has this number by now, when people look for it who did not before.
 */
export async function leaveWants(tx: Transaction, old: NamedCard): Promise<string[]> {
  const productKey = cardIdentityKey(old);
  if (old.identityKey === productKey) return [];
  // Held too, so that nobody can add a want for this one meanwhile.
  const real = await tx
    .select({ id: cards.id })
    .from(cards)
    .where(and(eq(cards.identityKey, productKey), isNull(cards.sellerId)))
    .for('no key update');
  const wants = await lockWants(tx, [old.identityKey, productKey]);
  const isThere = (want: Want) => want.productKey === productKey;
  const taken = new Set(wants.filter(isThere).map(slotOf));
  const left = wants.filter((want) => !isThere(want) && !taken.has(slotOf(want)));
  if (left.length === 0) return [];
  const isLeft = isOneOf(left.map(({ id }) => id));
  await tx.update(wantItems).set({ productKey }).where(isLeft);
  return real.map(({ id }) => id);
}

/** As a list, because there can be more than Postgres takes as single values. */
const isOneOf = (ids: readonly string[]) => sql`${wantItems.id} = any(${sql.param(ids)}::uuid[])`;

interface Double {
  gone: string;
  kept: string;
}
/**
 * The one that stays remembers what the other one was told, so nobody is told again. But not what is too expensive for
 * it: that is news once it gets cheap enough. A teaser has no price yet (see offeredItems).
 */
async function removeDoubles(tx: Transaction, doubles: readonly Double[]): Promise<void> {
  const [gone, kept] = [doubles.map((double) => double.gone), doubles.map((double) => double.kept)];
  await tx.execute(sql`
    insert into ${wantMatches} (want_id, item_id, created_at)
    select double.kept, told.item_id, told.created_at
    from unnest(${sql.param(gone)}::uuid[], ${sql.param(kept)}::uuid[]) as double (gone, kept)
    join ${wantMatches} told on told.want_id = double.gone
    join ${wantItems} want on want.id = double.kept
    join ${items} item on item.id = told.item_id
    where want.max_price_cents is null
      or item.visibility <> 'teaser' and item.price_cents <= want.max_price_cents
    on conflict do nothing`);
  await tx.delete(wantItems).where(isOneOf(gone));
}
