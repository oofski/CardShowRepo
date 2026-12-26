-- Each of these should be 0.
select 'accounts that nobody can sign in to' as what, count(*) as wrong
from app.users u where u.email is not null and not exists (select from auth.users a where a.id = u.id)
union all select 'listings without an item', count(*)
from app.listings l where not exists (select from app.items i where i.id = l.item_id)
union all select 'items that should be listed', count(*)
from app.items i where app.is_listed(i.visibility, i.sale_state)
  and not exists (select from app.listings l where l.item_id = i.id);

select max(created_at) as "the last entry of the history" from app.audit_log;
select state, payment_state, count(*) as "sales that still run"
from app.sales where due_at is not null group by 1, 2 order by 1, 2;
