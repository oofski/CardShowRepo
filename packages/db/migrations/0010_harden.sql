-- Written by hand: two handles with the same key look the same. A handle never changes (D13), so this has to be there
-- before the first people come.
CREATE FUNCTION app.handle_key(handle text) RETURNS text
  LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
  RETURN replace(replace(translate(handle, '1i0_', 'llo'), 'rn', 'm'), 'vv', 'w');--> statement-breakpoint
-- Written by hand: the app and the worker sign in as app_service (see src/grants.ts), and only a person at the database
-- makes an admin.
CREATE FUNCTION app.refuse_new_admin() RETURNS trigger LANGUAGE plpgsql AS $$
begin
  if current_user = 'app_service' and (tg_op = 'INSERT' or not old.is_admin) then
    raise exception 'only a person makes an admin' using errcode = '42501';
  end if;
  return new;
end $$;--> statement-breakpoint
CREATE TRIGGER users_refuse_new_admin BEFORE INSERT OR UPDATE OF is_admin ON "app"."users"
  FOR EACH ROW WHEN (new.is_admin) EXECUTE FUNCTION app.refuse_new_admin();--> statement-breakpoint
CREATE INDEX "item_photos_open_index" ON "app"."item_photos" USING btree ("item_id") WHERE "app"."item_photos"."status" in ('waiting', 'processing');--> statement-breakpoint
CREATE INDEX "notices_rating_index" ON "app"."notices" USING btree ("rating_id") WHERE "app"."notices"."rating_id" is not null;--> statement-breakpoint
CREATE INDEX "reports_notice_index" ON "app"."reports" USING btree ("notice_id") WHERE "app"."reports"."notice_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "users_handle_key_index" ON "app"."users" USING btree (app.handle_key("handle"));