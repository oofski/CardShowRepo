import type { BusinessConfig } from '@app/config';
import { cards, type Database, isInShownCollection, publicSales, sealedProducts } from '@app/db';
import { sql } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';

import { isRecent } from './comps.ts';
import { copiesInMarket } from './market.ts';
import { isPublic, isPublicBox } from './public-cards.ts';

type Reader = Pick<Database, 'select' | 'execute'>;
type Most = Pick<BusinessConfig['website'], 'sitemapCards' | 'sitemapBoxes' | 'sitemapCollections'>;
interface Sitemap extends Record<string, unknown> {
  cards: string[];
  boxes: string[];
  collections: string[];
}

/**
 * The cards and boxes whose page has something on it: a copy, or a sale that everybody can see. The rules are those of
 * GET /cards/{id}/market. Only ids, in their order, which is random: nothing here says who has listed what, or when.
 * And the names of those whose collection everybody can see, with a card in it.
 */
export async function loadSitemap(
  db: Reader,
  { sitemapCards, sitemapBoxes, sitemapCollections }: Most,
  log: Pick<FastifyBaseLogger, 'warn'>,
): Promise<Sitemap> {
  const copy = copiesInMarket(db);
  const { rows } = await db.execute<Sitemap>(sql`
    with market as (
      select ${copy.cardId} as card_id, ${copy.sealedProductId} as box_id from ${copy}
      union all
      select ${publicSales.cardId}, ${publicSales.sealedProductId} from ${publicSales} where ${isRecent}
    )
    select
      array(select ${cards.id} from ${cards}
        where ${cards.id} in (select card_id from market) and ${isPublic(db)}
        order by ${cards.id} limit ${sitemapCards + 1}) as cards,
      array(select ${sealedProducts.id} from ${sealedProducts}
        where ${sealedProducts.id} in (select box_id from market) and ${isPublicBox(db)}
        order by ${sealedProducts.id} limit ${sitemapBoxes + 1}) as boxes,
      array(select u.handle from app.users u
        where u.collection_shown_at is not null and exists (select from app.seller_accounts a
          join app.items i on i.seller_id = a.id and i.in_collection_since is not null
          where a.owner_user_id = u.id and ${isInShownCollection(sql`i`)})
        order by u.handle limit ${sitemapCollections + 1}) as collections`);
  const cut = (kind: 'cards' | 'boxes' | 'collections', most: number) => {
    const ids = rows[0]?.[kind] ?? [];
    if (ids.length > most) log.warn({ kind, most }, 'the sitemap is cut');
    return ids.slice(0, most);
  };
  return {
    cards: cut('cards', sitemapCards),
    boxes: cut('boxes', sitemapBoxes),
    collections: cut('collections', sitemapCollections),
  };
}
