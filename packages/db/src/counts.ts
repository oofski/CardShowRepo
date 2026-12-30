import { businessConfig } from '@app/config';
import { isSamePlayer } from '@app/domain';
import { eq, type SQL, sql, type SQLWrapper } from 'drizzle-orm';

import { saleStateNow } from './deals.ts';
import type { Transaction } from './pool.ts';
import { cards, items, itemWatchers, publicSales, wantedCards } from './schema/index.ts';

/**
 * Whom we count: people whose email address and phone are confirmed, so that nobody is a crowd alone. Nobody who is locked
 * out, and nobody of our own team, who only try things. `person`: how the query calls the table of the people.
 */
const isCounted = (person: SQL) => sql`(${person}.status = 'active' and not ${person}.is_admin
  and ${person}.email_confirmed_at is not null and ${person}.phone_confirmed_at is not null)`;

/** Midnight in UTC at the beginning of so many days, of which today is the last one. */
const firstOf = (days: number) =>
  sql`(date_trunc('day', now() at time zone 'UTC') - make_interval(days => ${days - 1})) at time zone 'UTC'`;

/**
 * What somebody has added since the app has said that we count. Not on that day itself: they can have done it an hour before
 * the new words. Nothing when the app has not said it yet.
 */
export const isCountedSince = (createdAt: SQLWrapper, since: string | null): SQL =>
  since === null
    ? sql`false`
    : sql`${createdAt} >= (${since}::date + 1)::timestamp at time zone 'UTC'`;

/**
 * Counts how many people want each card and how many watch each item (D76). A job does it at each full hour, and what shows
 * is what it has written. So all changes show at one moment, and nobody can put a person next to a number that has just
 * changed. Both processes of the API read the same.
 */
export async function countPeople(tx: Transaction): Promise<void> {
  await countWanted(tx, businessConfig.wanted);
  await countWatchers(tx, businessConfig.watchers); // last, because it holds up whoever changes what an item is
}

/**
 * Once a day, as it was at midnight in UTC. This number is exact, so with a new one each hour a shop would see one more, or one
 * less, right after somebody stood at its booth or got a message. A day has more people in it.
 *
 * Without the shop itself and those who work there. Whoever has blocked the shop still counts: otherwise the shop could see
 * from its number that somebody has just done that (D26).
 */
async function countWatchers(
  tx: Transaction,
  { since, from }: (typeof businessConfig)['watchers'],
): Promise<void> {
  const today = sql`(now() at time zone 'UTC')::date`;
  // Whoever makes an item something else at this moment waits, or was first: closeMistaken() takes its row away.
  await tx.execute(sql`lock table ${itemWatchers} in share row exclusive mode`);
  if (since === null) {
    await tx.delete(itemWatchers);
    return;
  }
  // The first run of the day has done it. When that one has failed, or nobody was there to run it, the next one does.
  if ((await tx.$count(itemWatchers, eq(itemWatchers.countedOn, today))) > 0) return;
  await tx.delete(itemWatchers);
  await tx.execute(sql`
    insert into ${itemWatchers} (item_id, people, counted_on)
    select f.item_id, count(distinct f.user_id), ${today}
    from app.follows f
    join app.listings l on l.item_id = f.item_id
    join app.users u on u.id = f.user_id and ${isCounted(sql`u`)}
    where not f.known_as_other and ${isCountedSince(sql`f.created_at`, since)} and f.created_at < ${firstOf(1)}
      and not exists (select from app.seller_members m where m.seller_id = l.seller_id and m.user_id = u.id)
    group by f.item_id having count(distinct f.user_id) >= ${from}`);
}

/**
 * One row for each card that enough people look for and that somebody can buy now, in the grade that most of them look for.
 * Somebody who looks for any copy counts for each grade. What they would pay plays no part and is in nothing here.
 */
async function countWanted(
  tx: Transaction,
  rules: (typeof businessConfig)['wanted'],
): Promise<void> {
  await tx.delete(wantedCards);
  if (rules.since === null) return;
  const { steps, days, fromSales, changeFromSellers } = rules;
  const [fewest = Infinity] = steps;
  const isNew = isCountedSince(sql`want.created_at`, rules.since);
  const names = await findNames(tx, isNew, fewest);
  if (names.length === 0) return;
  const teams = await findTeams(tx);
  await tx.execute(sql`
    with name as (
      select * from unnest(${sql.param(names.map((one) => one.card_id))}::uuid[],
        ${sql.param(names.map((one) => one.wanted))}::text[]) as name (card_id, player)
    ), team as (
      select * from unnest(${sql.param(teams.map(([userId]) => userId))}::uuid[],
        ${sql.param(teams.map(([, head]) => head))}::uuid[]) as team (user_id, head)
    ), wanting as materialized (
      select distinct card.id as card_id, coalesce(team.head, want.user_id) as person,
        want.copy, want.grader, want.grade
      from name join app.cards card on card.id = name.card_id
      join app.want_items want on want.product_key = card.identity_key and want.card ->> 'player' = name.player
      join app.users u on u.id = want.user_id and ${isCounted(sql`u`)}
      left join team on team.user_id = want.user_id
      -- Whoever sells the card must not make it look wanted.
      where ${isNew} and not exists (select from app.seller_members m
        join app.listings l on l.seller_id = m.seller_id join app.items i on i.id = l.item_id
        where m.user_id = want.user_id and i.card_id = card.id)
    ), copy as (
      select items.card_id, items.grader, items.grade, min(l.price_cents) as lowest
      from ${items} join app.listings l on l.item_id = items.id
      join app.seller_accounts a on a.id = items.seller_id
      join app.users o on o.id = a.owner_user_id and o.status = 'active'
      where items.card_id in (select card_id from name) and l.price_cents is not null
        and ${saleStateNow} = 'available' and (items.grader is null or items.grade is not null)
      group by items.card_id, items.grader, items.grade
    ), counted as (
      select copy.card_id, copy.grader, copy.grade, copy.lowest,
        (select max(step) from unnest(${sql.param(steps)}::int[]) step
          where step <= count(distinct wanting.person)) as people
      from copy join wanting on wanting.card_id = copy.card_id and (wanting.copy = 'any'
        or (wanting.copy = 'raw' and copy.grader is null)
        or (wanting.copy = 'slab' and copy.grader is not null
          and coalesce(wanting.grader, copy.grader) = copy.grader
          and coalesce(wanting.grade, copy.grade) = copy.grade))
      group by copy.card_id, copy.grader, copy.grade, copy.lowest
    ), best as (
      -- By what shows, and not by the number behind it: the choice would tell that somebody has come.
      select distinct on (card_id) card_id, grader, grade, people from counted where people is not null
      order by card_id, people desc, lowest, grader, grade
    ), recent as (
      select best.card_id, count(*)::int as sold
      from best join ${publicSales} sale on sale.card_id = best.card_id
        and (sale.grader, sale.grade) is not distinct from (best.grader, best.grade)
      where sale.sold_at >= ${firstOf(days)}
      group by best.card_id having count(*) >= ${fromSales}
    ), place as (
      select best.*, recent.sold, card.identity_key, card.player, row_number() over (
          partition by card.sport order by best.people desc, recent.sold desc nulls last, card.id) as place
      from best join app.cards card on card.id = best.card_id left join recent on recent.card_id = best.card_id
    ), chosen as (
      -- Some more than one page, because copies can be sold until the next hour.
      select * from place where place <= ${rules.cards * 2}
    ), newest as (
      -- The newest sale of each shop in each of the two spans, so that no shop can move the price alone.
      select distinct on (sale.card_id, sale.seller_id, span.is_now) sale.card_id, sale.total_cents, span.is_now
      from chosen join ${publicSales} sale on sale.card_id = chosen.card_id
        and sale.grader = chosen.grader and sale.grade = chosen.grade
      cross join lateral (select sale.sold_at >= ${firstOf(days)} as is_now) span
      where sale.sold_at >= ${firstOf(days * 2)}
      order by sale.card_id, sale.seller_id, span.is_now, sale.sold_at desc, sale.id desc
    ), moved as (
      select card_id,
        percentile_disc(0.5) within group (order by total_cents) filter (where is_now) as cents,
        percentile_disc(0.5) within group (order by total_cents) filter (where not is_now) as cents_before
      from newest group by card_id
      having count(*) filter (where is_now) >= ${changeFromSellers}
        and count(*) filter (where not is_now) >= ${changeFromSellers}
    )
    insert into ${wantedCards} (product_key, player, grader, grade, people, sold, change_bps)
    select identity_key, player, grader, grade, people, sold,
      round((cents - cents_before) * 10000.0 / nullif(cents_before, 0))
    from chosen left join moved using (card_id)`);
}

/**
 * The cards that enough people can look for, and each name of the player that they have written. Under one number there can
 * be another player, and whoever looks for that one wants another card: see isSamePlayer().
 */
async function findNames(tx: Transaction, isNew: SQL, fewest: number) {
  const { rows } = await tx.execute<{ card_id: string; player: string; wanted: string }>(sql`
    with wanting as (
      select want.product_key, want.user_id, want.card ->> 'player' as wanted
      from app.want_items want join app.users u on u.id = want.user_id and ${isCounted(sql`u`)}
      where ${isNew}
    )
    select distinct ${cards.id} as card_id, ${cards.player}, wanting.wanted
    from wanting join ${cards} on ${cards.identityKey} = wanting.product_key and ${cards.sellerId} is null
    where wanting.product_key in (
      select product_key from wanting group by product_key having count(distinct user_id) >= ${fewest})`);
  return rows.filter((row) => isSamePlayer(row, { player: row.wanted }));
}

/**
 * Everybody who works with somebody else, with one person who stands for all of them: two people behind one shop are
 * one. Also over several shops, when somebody works for both.
 */
async function findTeams(tx: Transaction): Promise<[userId: string, head: string][]> {
  const { rows } = await tx.execute<{ people: string[] }>(sql`
    select array_agg(user_id::text order by user_id) as people from app.seller_members
    group by seller_id having count(*) > 1`);
  const heads = new Map<string, string>();
  const headOf = (userId: string): string => {
    const head = heads.get(userId) ?? userId;
    return head === userId ? userId : headOf(head);
  };
  for (const { people } of rows) {
    const [head = '', ...others] = people.map(headOf);
    for (const other of others)
      if (headOf(other) !== headOf(head)) heads.set(headOf(other), headOf(head));
  }
  return [...new Set(rows.flatMap(({ people }) => people))].map((userId) => [
    userId,
    headOf(userId),
  ]);
}
