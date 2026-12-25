import type { TestDatabase } from '../testing.ts';

/**
 * What the table listings has to be, said once more and without the functions of the database. Both sides
 * are read in one statement, so this can be asked at any moment, also while others make changes.
 */
const WRONG_LISTINGS = `
  with expected as (
    select i.id as item_id, i.seller_id,
      coalesce(c.search_words, b.search_words) || array[
        case when c.is_autograph then 'is:auto' end,
        case when c.is_rookie then 'is:rookie' end,
        case when i.card_id is not null and i.grader is null then 'is:raw' end,
        case when i.grader is not null then 'is:graded' end,
        'g:' || lower(i.grader),
        case when i.serial is not null then 'is:numbered' end,
        's:' || i.serial,
        's:' || substring(i.serial from '/.*'),
        '=' || coalesce(c.sport, b.sport),
        '=' || i.visibility,
        '=s' || replace(i.seller_id::text, '-', ''),
        case when i.ships and i.visibility = 'live' then '=ships' end,
        case when i.price_cents is not null and i.visibility in ('live', 'next_show') then '=priced' end
      ] || array(select 'g:' || lower(part) from regexp_split_to_table(i.grade, ' ') part) as words,
      coalesce(c.extra_words, 0) as extra_words,
      substring(coalesce(c.year, b.year) from '^....')::int as year,
      case when i.visibility in ('live', 'next_show') then i.price_cents end as price_cents,
      i.first_listed_at as listed_at,
      i.first_listed_at + make_interval(days =>
        case i.visibility when 'live' then 14 when 'next_show' then 7 else 0 end
        + case when i.price_cents is not null and i.visibility in ('live', 'next_show') then 7 else 0 end
      ) as recommended_at
    from app.items i
    left join app.cards c on c.id = i.card_id
    left join app.sealed_products b on b.id = i.sealed_product_id
    where i.visibility in ('teaser', 'next_show', 'live') and i.sale_state in ('available', 'reserved')
  ),
  sorted as (
    select item_id, seller_id,
      array(select distinct word from unnest(words) word where word is not null order by word) as words,
      extra_words, year, price_cents, listed_at, recommended_at
    from expected
  ),
  present as (
    select item_id, seller_id, array(select word from unnest(tsvector_to_array(words)) word order by word),
      extra_words, year, price_cents, listed_at, recommended_at
    from app.listings
  )
  select 'missing' as problem, * from (table sorted except table present) one
  union all
  select 'should not be there', * from (table present except table sorted) other`;

/** The listings that are not as they have to be. */
export const findWrongListings = (database: TestDatabase) => database.query(WRONG_LISTINGS);
