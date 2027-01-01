#!/usr/bin/env bash
# Brings a backup back into a new project. docs/RUNBOOK.md, "Restore", has the steps before and after it.
#   restore.sh                      the newest backup
#   restore.sh 2027-03-01T094700Z   another one
#   restore.sh photos               only the photos that are missing, when the first try was interrupted there
. "$(dirname "$0")/settings.sh"

restore_database() {
  local at=${1:-} used none='There is no such backup. Are BACKUP_TO and BACKUP_PASSWORD right?'
  [ -n "$at" ] || at=$(rclone lsf safe:db --include '*.dump' | sort | tail -1) || fail "$none"
  at=${at%.dump}
  [ -n "$at" ] || fail "$none"
  used=$(run -Atc "select concat_ws(' and ',
    (select 'accounts (' || nullif(count(*), 0) || ')' from auth.users),
    (select 'tables (' || string_agg(nspname, ', ' order by nspname) || ')' from pg_namespace
      where nspname in ('app', 'drizzle', 'pgboss')))")
  [ -z "$used" ] || fail "This project is not empty. It has $used. Nothing was changed."

  step "getting the database of $at"
  rclone copyto "safe:db/$at.dump" "$work/db.dump" || fail "$none"
  rclone copyto "safe:db/$at.txt" "$work/counts.txt" || fail "$none"
  # With S3, copying what is not there is no error.
  [ -f "$work/db.dump" ] && [ -f "$work/counts.txt" ] || fail "$none"
  # The tables of auth are there already and belong to Supabase, so only their rows come back. Users first, because the
  # others point to them.
  pg_restore -l "$work/db.dump" > "$work/all"
  for table in users identities mfa_factors mfa_recovery_code_sets mfa_recovery_codes audit_log_entries; do
    grep -E " TABLE DATA auth $table " "$work/all" || true
  done > "$work/list"
  grep -vE ' (SCHEMA - auth|[A-Z ]+ auth) ' "$work/all" >> "$work/list"
  pg_restore --no-owner --no-privileges -L "$work/list" -f "$work/db.sql" "$work/db.dump"

  step 'filling the database'
  # All or nothing. Time went on while everything was down, and some sellers have sent a card that this backup does not
  # know of. So no sale that waits for a person ends in the next three days.
  run -o "$work/answers" --single-transaction -f "$work/db.sql" \
    -c "update app.sales set due_at = greatest(due_at, now() + interval '3 days') where due_at is not null"
  run -At -f counts.sql > "$work/now.txt"
  diff "$work/counts.txt" "$work/now.txt" || fail 'The numbers are different (< backup, > now).'
  vacuumdb "$DATABASE_URL" --analyze-only --schema=app --schema=pgboss --quiet
}

restore_photos() {
  step 'copying the photos'
  run -At -f photos.sql | sort > "$work/needed.txt"
  rclone copy safe:photos photos:photos --files-from "$work/needed.txt" "${photo_options[@]}"
  # One that somebody has deleted since then is in "deleted". A small picture that was made again is there too, as it was
  # before (D82), and the newest one is the right one. So these only fill what is missing, the last day first.
  rclone lsf --dirs-only safe:deleted | sort -r > "$work/days.txt"
  for day in $(sed 's|/$||' "$work/days.txt"); do
    rclone copy "safe:deleted/$day" photos:photos --ignore-existing --files-from "$work/needed.txt" "${photo_options[@]}"
  done
  run -Atc "select name from storage.objects where bucket_id = 'photos'" | sort > "$work/there.txt"
  echo "photos that are missing: $(comm -23 "$work/needed.txt" "$work/there.txt" | wc -l) of $(wc -l < "$work/needed.txt")"
}

same_project
[ "${1-}" = photos ] || restore_database "$@"
restore_photos
run -f check.sql
step 'done. Now the migration, because the app has no rights yet, and then the password of app_service.'
