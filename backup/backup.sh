#!/usr/bin/env bash
# Copies the database, the sign-ins and the photos to a place outside of Supabase.
. "$(dirname "$0")/settings.sh"
now=$(date -u +%Y-%m-%dT%H%M%SZ)
days=${KEEP_DAYS:-30}
[[ $days =~ ^[1-9][0-9]{0,3}$ ]] || fail 'KEEP_DAYS: must be a number of days, from 1 to 9999'

# People use the app while this runs. psql holds one moment of the database open, so that the numbers and the dump are
# both of that moment.
coproc moment { run -At; }
echo 'begin isolation level repeatable read, read only;
  set local idle_in_transaction_session_timeout = 0;
  select pg_export_snapshot();' >&"${moment[1]}"
read -r snapshot <&"${moment[0]}" || fail 'The database does not answer.'
# A backup of an empty project would be the newest one, and a restore would take it.
[ "$(run -Atc "select to_regclass('app.users') is not null")" = t ] ||
  fail 'This project has none of our tables. Nothing was saved.'

run -At -c 'set statement_timeout = 0' -c 'begin isolation level repeatable read, read only' \
  -c "set transaction snapshot '$snapshot'" -f counts.sql -c commit > "$work/counts.txt"
# Without the rows about who is signed in at the moment: after a restore everybody signs in again.
pg_dump "$DATABASE_URL" --snapshot="$snapshot" --format=custom --no-owner --no-privileges \
  -n app -n drizzle -n pgboss -n auth \
  --exclude-table-data='auth.*sessions' --exclude-table-data='auth.*tokens' --exclude-table-data='auth.*challenges' \
  --exclude-table-data=auth.flow_state --exclude-table-data=auth.mfa_amr_claims \
  --exclude-table-data=auth.schema_migrations -f "$work/db.dump"
echo '\q' >&"${moment[1]}" # the photos can take hours, and Postgres cannot clean up while that moment is open
rclone copyto "$work/counts.txt" "safe:db/$now.txt"
rclone copyto "$work/db.dump" "safe:db/$now.dump"

# After the database, so that every photo it names is there. A photo that somebody deletes moves to "deleted", and stays
# as long as the databases that name it. In "incoming" are uploads that nobody has looked at yet.
rclone sync photos:photos safe:photos --exclude '/incoming/**' --backup-dir "safe:deleted/${now%%T*}" "${photo_options[@]}"

rclone delete safe:db --min-age "${days}d"
# One day more, because the databases of a day go one by one, each at its hour, and a folder goes at once.
oldest=$(date -u -d "-$((days + 1)) days" +%F)
rclone mkdir safe:deleted
rclone lsf --dirs-only safe:deleted | while read -r day; do
  [[ ${day%/} > $oldest ]] || rclone purge "safe:deleted/${day%/}"
done
step "backup $now: $(stat -c %s "$work/db.dump") bytes, $(wc -l < "$work/counts.txt") tables"
# Tells the monitor that a backup is there. It wakes a person when it hears nothing for a day.
if [ -n "${BACKUP_PING_URL-}" ]; then rclone copyurl --stdout "$BACKUP_PING_URL" > "$work/answer"; fi
