-- One line for each table that a restore has to bring back.
select format('select %L, count(*) from %I.%I', schemaname || '.' || tablename, schemaname, tablename)
from pg_tables
where schemaname in ('app', 'drizzle')
  or (schemaname = 'auth' and tablename in ('users', 'identities', 'mfa_factors'))
order by 1 \gexec
