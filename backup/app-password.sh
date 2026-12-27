#!/usr/bin/env bash
# Gives app_service, the user of the API and the worker, the password that is in their DATABASE_URL.
# Supabase writes each change of a user into its log. "alter role ... password" in the SQL editor would leave the
# password there, and \password of psql only sends a hash of it.
app=${DATABASE_URL:?}
DATABASE_URL=${MIGRATE_DATABASE_URL:?}
. "$(dirname "$0")/database.sh"
[[ $app =~ ://app_service(\.[a-z]+)?:([^@]+)(@.+)$ ]] || fail 'DATABASE_URL: must be that of the API and the worker'
password=$(printf '%b' "${BASH_REMATCH[2]//%/\\x}") # in an address %23 stands for a #
# Else this would change the password in one project, and the app is in another.
[[ $DATABASE_URL == *"://postgres${BASH_REMATCH[1]}:"*"${BASH_REMATCH[3]}" ]] ||
  fail 'MIGRATE_DATABASE_URL: must be the same address as DATABASE_URL, with the user postgres'

run -c 'alter role app_service login' -c '\password app_service' <<< "$password"$'\n'"$password" 2> "$work/questions" ||
  { cat "$work/questions" >&2; exit 1; }
# Postgres asks for a password only when a connection begins, so whoever came in with an old one has to go.
run -o "$work/answers" -c "select pg_terminate_backend(pid) from pg_stat_activity where usename = 'app_service'"
DATABASE_URL=$app run -o "$work/answers" -c 'select 1' || fail 'app_service cannot sign in at the address in DATABASE_URL.'
step 'done. app_service has the password of DATABASE_URL, and nobody is connected with another one.'
