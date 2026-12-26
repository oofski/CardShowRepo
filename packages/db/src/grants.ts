import type { Client, Pool } from 'pg';

/** Who the API and the worker are. It cannot sign in until a person gives it a password. */
export const CREATE_SERVICE_ROLE = `
  do $$ begin
    create role app_service nologin noinherit;
  exception when duplicate_object or unique_violation then null; end $$;`;

/** What the API and the worker may do. It runs after each migration, so no new table is forgotten. */
export async function applyGrants(client: Client): Promise<void> {
  // One query without values is one transaction, so nobody ever sees the history without its protection.
  await client.query(`
    ${CREATE_SERVICE_ROLE}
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
          execute format('revoke all on all sequences in schema app, pgboss, drizzle from %I', r);
        end if;
      end loop;
    end $$;`);
}

const PROBLEMS = `
  select
    exists (select from pg_class
      where relnamespace = 'app'::regnamespace and pg_has_role(relowner, 'member'))
      as "the app owns its tables",
    has_table_privilege('app.audit_log', 'update, delete, truncate')
      as "the app can change its history",
    exists (select from pg_roles r, pg_class t
      where r.rolname in ('anon', 'authenticated') and t.relkind in ('r', 'p', 'v')
        and t.relnamespace in ('app'::regnamespace, 'pgboss'::regnamespace)
        and has_schema_privilege(r.oid, t.relnamespace, 'usage')
        and has_any_column_privilege(r.oid, t.oid, 'select, insert, update'))
      as "the public key can read our tables"`;

/** Rights that nobody should have. The app runs all the same, so a person has to hear of it. */
export async function findDatabaseProblems(pool: Pool): Promise<string[]> {
  const { rows } = await pool.query<Record<string, boolean>>(PROBLEMS);
  return Object.entries(rows[0] ?? {}).flatMap(([problem, isTrue]) => (isTrue ? problem : []));
}
