import { type SQL, sql } from 'drizzle-orm';

/**
 * Whether everybody sees an item in the collection of its owner. The one rule for it: the public page, what an admin
 * sees, and our own check for copied photos all use this. `item`: how the query calls the table of the items.
 *
 * It says nothing about whether the item is for sale, see app.is_listed(). A slab that nobody has named yet and what is
 * sold or taken down are not in there, though the owner can still have them in their list.
 */
export const isInShownCollection = (item: SQL = sql`app.items`): SQL<boolean> => sql<boolean>`(
  ${item}.in_collection_since is not null and ${item}.removed_at is null and ${item}.sale_state in ('available', 'reserved')
  and num_nonnulls(${item}.card_id, ${item}.sealed_product_id) = 1
  and exists (select from app.seller_accounts collector
    join app.users collecting on collecting.id = collector.owner_user_id
    where collector.id = ${item}.seller_id and collecting.collection_shown_at is not null
      and collecting.status = 'active'))`;
