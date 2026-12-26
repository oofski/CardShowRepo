import type { Client } from 'pg';

/** What the API and the worker may do. It runs after each migration, so no new table is forgotten. */
export async function applyGrants(client: Client): Promise<void> {
  await client.query(`
    do $$ begin
      create role app_service nologin noinherit;
    exception when duplicate_object or unique_violation then null; end $$;
    grant usage on schema app, pgboss, drizzle to app_service;
    grant select, insert, update, delete on all tables in schema app, pgboss to app_service;
    grant usage on all sequences in schema app, pgboss to app_service;
    grant select on drizzle.__drizzle_migrations to app_service;
    revoke update, delete, truncate on app.audit_log from app_service;
    do $$ declare r text; begin
      foreach r in array array['anon', 'authenticated'] loop
        if exists (select from pg_roles where rolname = r) then
          execute format('revoke all on schema app, pgboss, drizzle from %I', r);
          execute format('revoke all on all tables in schema app, pgboss, drizzle from %I', r);
        end if;
      end loop;
    end $$;`);
}
