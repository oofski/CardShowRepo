#!/usr/bin/env bash
# Brings a backup back into a new project. docs/RUNBOOK.md, "Restore", has the steps before and after it.
#   restore.sh                      the newest backup
#   restore.sh 2027-03-01T094700Z   another one
#   restore.sh photos               only the photos that are missing, when the first try was interrupted there
. "$(dirname "$0")/settings.sh"

restore_database() {
  local at=${1:-} used
  [ -n "$at" ] || at=$(rclone lsf safe:db --include '*.dump' | sort | tail -1) ||
    fail 'There is no backup. Are BACKUP_TO and BACKUP_PASSWORD right?'
  at=${at%.dump}
  [ -n "$at" ] || fail 'There is no backup. Are BACKUP_TO and BACKUP_PASSWORD right?'
  used=$(run -Atc "select (select count(*) from auth.users)
    + (select count(*) from pg_namespace where nspname in ('app', 'drizzle', 'pgboss'))")
  [ "$used" = 0 ] || fail 'This project is not empty. Nothing was changed.'

  step "getting the database of $at"
  rclone copyto "safe:db/$at.dump" "$work/db.dump"
  rclone copyto "safe:db/$at.txt" "$work/counts.txt"
  # The tables of auth are there already and belong to Supabase, so only their rows come back. Users first, because the
  # others point to them.
  pg_restore -l "$work/db.dump" > "$work/all"
  for table in users identities mfa_factors mfa_recovery_code_sets mfa_recovery_codes audit_log_entries; do
    grep -E " TABLE DATA auth $table " "$work/all" || true
  done > "$work/list"
  grep -vE ' (SCHEMA - auth|[A-Z ]+ auth) ' "$work/all" >> "$work/list"
  pg_restore --no-owner --no-privileges -L "$work/list" -f "$work/db.sql" "$work/db.dump"

  step 'filling the database'
  # All or nothing. The clock was wrong while everything was down, and some sellers have sent a card that this backup
  # does not know of. So nothing that waits for a person ends in the next three days.
  run -o "$work/answers" --single-transaction -f "$work/db.sql" \
    -c "update app.sales set due_at = greatest(due_at, now() + interval '3 days') where due_at is not null"
  run -At -f counts.sql > "$work/now.txt"
  diff "$work/counts.txt" "$work/now.txt" || fail 'The numbers are different (< backup, > now).'
  vacuumdb "$DATABASE_URL" --analyze-only --schema=app --schema=pgboss --quiet
}

restore_photos() {
  step 'copying the photos'
  run -At -f photos.sql | sort > "$work/needed.txt"
  # One that somebody has deleted since then is in "deleted".
  rclone lsf --dirs-only safe:deleted > "$work/days.txt"
  for from in photos $(sed 's|/$||; s|^|deleted/|' "$work/days.txt"); do
    rclone copy "safe:$from" photos:photos/photos --files-from "$work/needed.txt" "${photo_options[@]}"
  done
  run -Atc "select substr(name, 8) from storage.objects where bucket_id = 'photos' and name like 'photos/%'" |
    sort > "$work/there.txt"
  echo "photos that are missing: $(comm -23 "$work/needed.txt" "$work/there.txt" | wc -l) of $(wc -l < "$work/needed.txt")"
}

rclone lsf photos:photos --max-depth 1 > "$work/answers" || fail 'The storage has no bucket. Run storage:prepare first.'
[ "${1-}" = photos ] || restore_database "$@"
restore_photos
run -f check.sql
step 'done. Now the migration, because the app has no rights yet, and then the password of app_service.'
