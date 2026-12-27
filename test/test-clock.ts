import type { TestDatabase } from '@app/db/testing';

/**
 * now() of Postgres, and how far it is ahead of the real one. It is first in the search path, so everything that
 * asks for the time without a schema asks this one. A default keeps the function that it was made with, so each
 * one is made again.
 */
const CLOCK = `
  create schema clock;
  create table clock.ahead (by interval not null);
  insert into clock.ahead values ('0');
  create function clock.now() returns timestamptz stable
    return pg_catalog.now() + (select by from clock.ahead);
  create function clock.clock_timestamp() returns timestamptz volatile
    return pg_catalog.clock_timestamp() + (select by from clock.ahead);
  grant usage on schema clock to app_service;
  grant select on clock.ahead to app_service;
  do $$ declare c record; begin
    for c in select table_name, column_name, column_default from information_schema.columns
      where table_schema = 'app' and column_default in ('now()', 'clock_timestamp()')
    loop
      execute format('alter table app.%I alter %I set default clock.%s',
        c.table_name, c.column_name, c.column_default);
    end loop;
    execute format('alter database %I set search_path = clock, pg_catalog, public', current_database());
  end $$`;

export interface TestClock {
  /** So many minutes after the last full hour. 61 = just after the next one. */
  goTo: (minutes: number) => Promise<void>;
}

/** A clock that a test can move. Call it before the first query of the API: a connection keeps its search path. */
export async function startTestClock({ query }: TestDatabase): Promise<TestClock> {
  await query(CLOCK);
  return {
    goTo: async (minutes) => {
      await query(
        `update clock.ahead set by = date_bin('1 hour', now(), 'epoch') + make_interval(mins => $1)
           - pg_catalog.now()`,
        [minutes],
      );
    },
  };
}
