/** All new bids show at the full hour, and the job for it comes every five minutes. So between the two nobody is told yet. */
const LAST_TOLD = `coalesce((select max(started_on) from pgboss.job where name = 'bids.tell' and state = 'completed'), now())`;

/**
 * What must be true whenever nobody is in the middle of a change. Each finds the rows that break it. For
 * milestone-6-races.test.ts, which makes everything collide on a few cards, and for the load test, where many come.
 */
export const RULES: Record<string, string> = {
  'a bid is accepted exactly when it has one sale, to whoever has made it': `
    select b.id from app.bids b left join app.offers o on o.bid_id = b.id
      left join app.sales s on s.offer_id = o.id and s.buyer_id = b.buyer_id and s.channel = 'online'
    where (b.status = 'accepted') <> (s.id is not null)`,
  'an accepted bid is for the item that was sold': `
    select b.id from app.bids b join app.offers o on o.bid_id = b.id join app.items i on i.id = o.item_id
    where (b.card_id, b.grader, b.grade) is distinct from (i.card_id, i.grader, i.grade)`,
  'an item is held exactly when it has one hold': `
    select i.id from app.items i where (i.sale_state = 'reserved') <>
      ((select count(*) from app.reservations r where r.item_id = i.id and r.released_at is null) = 1)`,
  'nobody has open bids with and without a name, or more than they may': `
    select buyer_id from app.bids where status = 'open' group by 1
    having bool_or(is_anonymous) and not bool_and(is_anonymous)
      or count(*) > 25 or sum(amount_cents) > 1000000`,
  'nobody who is suspended has an open bid': `
    select b.id from app.bids b join app.users u on u.id = b.buyer_id
    where b.status = 'open' and u.status = 'suspended'`,
  'someone is suspended exactly when they have one notice about it': `
    select u.id from app.users u where (u.status = 'suspended') <> ((select count(*) from app.notices n
      where n.user_id = u.id and n.kind = 'suspended' and n.status <> 'withdrawn') = 1)`,
  'an item is taken down exactly when it has one notice about it, and then nobody can see or buy it': `
    select i.id from app.items i where (i.removed_at is not null) <> ((select count(*) from app.notices n
      where n.item_id = i.id and n.kind = 'item_removed' and n.status <> 'withdrawn') = 1)
      or i.removed_at is not null and (i.visibility <> 'private' or exists (
        select from app.offers o where o.item_id = i.id and o.status = 'open'))`,
  'nobody can accept an offer for an item that is held, sold or not public': `
    select o.id from app.offers o join app.items i on i.id = o.item_id
    where o.status = 'open' and (i.sale_state <> 'available' or i.visibility in ('private', 'teaser'))`,
  'nothing uses a card that was joined to another one': `
    select j.id from app.card_joins j where exists (select from app.cards where id = j.id)
      or exists (select from app.items where card_id = j.id) or exists (select from app.bids where card_id = j.id)`,
  'nobody looks for a card under the name that it had before it was joined': `
    select w.id from app.want_items w join app.card_joins j on j.identity_key = w.product_key`,
  'the name of a joined card leads to the other one exactly when no other card has that name': `
    select l.entity_id from app.audit_log l left join app.card_joins j on j.id = l.entity_id
      and j.identity_key = l.before ->> 'identityKey'
    where l.action = 'card.joined' and (j.id is null) is distinct from (l.after -> 'oldNameExists')::boolean`,
  'whoever looks for a name that another card has too still does after a join': `
    select l.entity_id from app.audit_log l
    where l.action = 'card.joined' and (l.after -> 'oldNameExists')::boolean
      and not exists (select from app.want_items where product_key = l.before ->> 'identityKey')`,
  'the sellers were told of every open bid that shows': `
    select id from app.bids where status = 'open' and told_at is null and expires_at > now()
      and created_at <= date_bin('1 hour', ${LAST_TOLD}, 'epoch')`,
  'an item that was sold has one sale, which is as far as the item': `
    select i.id from app.items i
      left join app.sales s on s.item_id = i.id and s.state not in ('refunded', 'cancelled')
    group by i.id
    having count(s.id) > 1 or bool_or(s.state <> i.sale_state)
      or count(s.id) = 0 and i.sale_state not in ('available', 'reserved', 'refunded')`,
  'nobody has more open offers than they may': `
    select buyer_id from app.offers where status = 'open' and expires_at > now()
    group by 1 having count(*) > 25`,
};
