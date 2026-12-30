-- contract: the kinds of news only get one more, which no version before writes.
ALTER TABLE "app"."notifications" DROP CONSTRAINT "notifications_kind_check";--> statement-breakpoint
ALTER TABLE "app"."users" ADD COLUMN "admin_revoked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "app"."notifications" ADD CONSTRAINT "notifications_kind_check" CHECK ("app"."notifications"."kind" in ('offer_received', 'offer_countered', 'offer_accepted', 'offer_declined', 'offer_ended', 'hold_ended', 'bid_received', 'bid_accepted', 'bid_ended', 'sale_paid', 'payment_failed', 'sale_cancelled', 'sale_shipped', 'sale_delivered', 'sale_completed', 'sale_refunded', 'dispute', 'message_received', 'want_offered', 'item_cheaper', 'item_for_sale', 'seller_listed', 'show_changed', 'booth_changed', 'staff_invited', 'notice', 'team_joined'));--> statement-breakpoint
-- Written by hand: whoever was taken off before must not come back by signing in with Microsoft.
UPDATE "app"."users" SET "admin_revoked_at" = gone.at FROM (
  SELECT entity_id, max(created_at) AS at FROM "app"."audit_log" WHERE action = 'user.admin_revoked' GROUP BY entity_id
) gone WHERE gone.entity_id = "users"."id" AND NOT "users"."is_admin";--> statement-breakpoint
-- Written by hand: two questions to the tables of Supabase Auth, which the app may not read (see src/grants.ts). It learns
-- a yes or a no. Where these tables are missing, as in most of our tests, or Supabase has changed them, the answer is no: then
-- nobody new gets the rights, and somebody can still be taken off the team.
CREATE FUNCTION app.is_named_by_microsoft(person uuid, address text) RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
begin
  return exists (select from auth.identities i where i.user_id = person and i.provider = 'azure'
    and pg_catalog.lower(i.identity_data ->> 'email') = pg_catalog.lower(address)
    -- Microsoft says that the domain of the address belongs to the directory. Without that Supabase believes every address.
    and i.identity_data -> 'custom_claims' ->> 'xms_edov' in ('true', '1'));
exception when undefined_table or undefined_column then return false;
end $$;--> statement-breakpoint
CREATE FUNCTION app.has_second_step(person uuid) RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
begin
  return exists (select from auth.mfa_factors f
    where f.user_id = person and f.factor_type = 'totp' and f.status = 'verified');
exception when undefined_table or undefined_column then return false;
end $$;--> statement-breakpoint
-- Written by hand: until now only a person at the database made an admin. Now the app may too, for somebody whom Supabase
-- Auth itself knows from Microsoft by the same address, and for somebody who was one before. Whoever has
-- the keys of the app can still make no admin out of any other account.
CREATE OR REPLACE FUNCTION app.refuse_new_admin() RETURNS trigger LANGUAGE plpgsql AS $$
begin
  if current_user <> 'app_service' then return new; end if;
  if tg_op = 'UPDATE' then
    if old.is_admin then return new; end if;
    if new.status = 'active' and (old.admin_revoked_at is not null or app.is_named_by_microsoft(new.id, new.email)) then
      return new;
    end if;
  end if;
  raise exception 'the app may not make this person an admin' using errcode = '42501';
end $$;--> statement-breakpoint
-- Written by hand: so that nobody forgets it who takes the rights away, also not a person at the database.
CREATE FUNCTION app.keep_admin_end() RETURNS trigger LANGUAGE plpgsql AS $$
begin
  if new.is_admin then
    new.admin_revoked_at := null;
  elsif old.is_admin then -- all of "old" is null for somebody new
    new.admin_revoked_at := now();
  elsif current_user = 'app_service' and new.admin_revoked_at is distinct from old.admin_revoked_at then
    raise exception 'only the end of the rights is written here' using errcode = '42501';
  end if;
  return new;
end $$;--> statement-breakpoint
CREATE TRIGGER users_keep_admin_end BEFORE INSERT OR UPDATE OF is_admin, admin_revoked_at ON "app"."users"
  FOR EACH ROW EXECUTE FUNCTION app.keep_admin_end();