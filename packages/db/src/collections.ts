import { type SQL, sql } from 'drizzle-orm';

/**
 * Whether everybody sees an item in the collection of its owner. The one rule for it: the public page, what an admin
 * sees, and our own check for copied photos all use this. `item`: how the query calls the table of the items.
 *
 * It says nothing about whether the item is for sale, see app.is_listed(). A slab that nobody has named yet and what is
 * sold or taken down are not in there, though the owner can still have them in their list. Nor is another item with the
 * certificate of one that we have taken down, as it is now or as it was then: findRemovedSlabs() in the API says the same
 * before somebody publishes one or puts it into their collection.
 */
export const isInShownCollection = (item: SQL = sql`app.items`): SQL<boolean> => sql<boolean>`(
  ${item}.in_collection_since is not null and ${item}.removed_at is null and ${item}.sale_state in ('available', 'reserved')
  and num_nonnulls(${item}.card_id, ${item}.sealed_product_id) = 1
  and exists (select from app.seller_accounts collector
    join app.users collecting on collecting.id = collector.owner_user_id
    where collector.id = ${item}.seller_id and collecting.collection_shown_at is not null
      and collecting.status = 'active')
  and (${item}.cert_number is null or not exists (select from app.seller_accounts holder
    join app.notices notice on notice.user_id = holder.owner_user_id and notice.kind = 'item_removed'
      and notice.status <> 'withdrawn'
    join app.items down on down.id = notice.item_id
    join app.audit_log removal on removal.entity = 'item' and removal.entity_id = down.id
      and removal.action = 'item.removed'
    where holder.id = ${item}.seller_id and (${item}.grader, ${item}.cert_number) in (
      (down.grader, down.cert_number), (removal.after ->> 'grader', removal.after ->> 'certNumber')))))`;

/**
 * Whether people can make an offer for an item that is only shown in a collection (D57). The one rule for it: the public
 * page, a new offer, an answer, and which open offers end. What is for sale, or coming soon, goes its own way.
 *
 * Whether somebody has it on hold comes on top, see saleStateNow.
 */
export const allowsOffers = (item: SQL = sql`app.items`): SQL<boolean> => sql<boolean>`(
  ${item}.visibility = 'private' and ${item}.collection_offers_off_at is null
  and not exists (select from app.seller_accounts kept join app.users keeper on keeper.id = kept.owner_user_id
    where kept.id = ${item}.seller_id and keeper.collection_offers_off_at is not null)
  and ${isInShownCollection(item)})`;
