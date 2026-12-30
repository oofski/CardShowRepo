#!/usr/bin/env bash
# Copies the database, the sign-ins and the photos to a place outside of Supabase.
#   backup.sh               each day
#   backup.sh new-project   once after a restore, when the place of the backups still belongs to the project before
. "$(dirname "$0")/settings.sh"
now=$(date -u +%Y-%m-%dT%H%M%SZ)-$RANDOM # two can begin in the same second, and must not mix their files
days=${KEEP_DAYS:-30}
[[ $days =~ ^[1-9][0-9]{0,3}$ ]] || fail 'KEEP_DAYS: must be a number of days, from 1 to 9999'

# One place is for one project. With the settings of another one, such as that of a restore drill, the newest backup
# would be the wrong one, the photos of the right one would move away, and after KEEP_DAYS its last backup would be gone.
# So the place has a mark, whose name is the address of the storage and the time of its bucket. A new key, a new password
# or another way to the database change neither. The address is no secret: it is in each link to a photo.
project=${STORAGE_S3_URL#*://}
project="${project%%/*} $(bucket_time)"
# A backup of an empty project would be the newest one, and a restore would take it.
[ "$(run -Atc "select to_regclass('app.users') is not null")" = t ] ||
  fail 'This project has none of our tables. Nothing was saved.'
rclone mkdir safe:project || fail 'BACKUP_TO does not answer. Nothing was saved.'
owners() {
  rclone lsf safe:project --crypt-strict-names ||
    fail 'BACKUP_TO does not answer, or its mark cannot be read. Nothing was saved.'
}
owner=$(owners)
if [ -z "$owner" ] || [ "${1-}" = new-project ]; then
  # In a schedule it would switch all of this off, so it fails there from the second time on.
  [ "$owner" != "$project" ] || fail 'BACKUP_TO is for this project already. Run it without "new-project".'
  same_project
  before=${owner//$'\n'/ and }
  if [ -z "$owner" ]; then
    # A wrong password finds no mark either. Then there is something here that it cannot open.
    rclone lsf "$BACKUP_TO" > "$work/all"
    rclone lsf safe: > "$work/ours"
    [ "$(wc -l < "$work/all")" = "$(wc -l < "$work/ours")" ] ||
      fail 'BACKUP_TO holds something that BACKUP_PASSWORD cannot open. Nothing was saved.'
    before=nobody
    if grep -qx db/ "$work/ours"; then before='a project that it did not name'; fi
  fi
  step "BACKUP_TO is for $project from now on. Before: $before"
  rclone touch "safe:project/$project"
  if [ "${1-}" = new-project ]; then rclone delete safe:project --exclude "/$project"; fi
  owner=$(owners) # when two projects begin here at the same time, each sees both
fi
[ "$owner" = "$project" ] ||
  fail "BACKUP_TO is for ${owner//$'\n'/ and }, and these settings are of $project.
Nothing was saved, moved or deleted. docs/RUNBOOK.md says what to do: \"Backup\", \"Another project\"."

# People use the app while this runs. psql holds one moment of the database open, so that the numbers and the dump are
# both of that moment. Postgres cannot clean up meanwhile, so nothing in between waits for the place of the backups.
coproc moment { run -At; }
echo 'begin isolation level repeatable read, read only;
  set local idle_in_transaction_session_timeout = 0;
  select pg_export_snapshot();' >&"${moment[1]}"
read -r snapshot <&"${moment[0]}" || fail 'The database does not answer.'
run -At -c 'set statement_timeout = 0' -c 'begin isolation level repeatable read, read only' \
  -c "set transaction snapshot '$snapshot'" -f counts.sql -c commit > "$work/counts.txt"
# Without the rows about who is signed in at the moment: after a restore everybody signs in again.
pg_dump "$DATABASE_URL" --snapshot="$snapshot" --format=custom --no-owner --no-privileges \
  -n app -n drizzle -n pgboss -n auth \
  --exclude-table-data='auth.*sessions' --exclude-table-data='auth.*tokens' --exclude-table-data='auth.*challenges' \
  --exclude-table-data=auth.flow_state --exclude-table-data=auth.mfa_amr_claims \
  --exclude-table-data=auth.schema_migrations -f "$work/db.dump"
echo '\q' >&"${moment[1]}"
rclone copyto "$work/counts.txt" "safe:db/$now.txt"
rclone copyto "$work/db.dump" "safe:db/$now.dump"

# After the database, so that every photo it names is there. A photo that somebody deletes moves to "deleted", and stays
# as long as the databases that name it. In "incoming" are uploads that nobody has looked at yet, and in "white" copies
# that are gone after some hours. In "testing" is the test world, whose database is not in here either.
rclone sync photos:photos safe:photos --exclude '/incoming/**' --exclude '/white/**' --exclude '/testing/**' --backup-dir "safe:deleted/${now%%T*}" "${photo_options[@]}"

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
