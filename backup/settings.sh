# What backup.sh and restore.sh share. docs/RUNBOOK.md, "Settings", says where each value comes from.
set -euo pipefail
: "${DATABASE_URL:?}" "${STORAGE_S3_URL:?}" "${STORAGE_S3_KEY_ID:?}" "${STORAGE_S3_SECRET:?}" "${BACKUP_TO:?}" "${BACKUP_PASSWORD:?}"

fail() { echo "$*" >&2; exit 1; }
step() { echo "$(date -u +%T) $*"; }

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# The same rules as in packages/config/src/env.ts: always TLS with a checked certificate, and never port 6543.
case $DATABASE_URL in
  *'?'* | *:6543/*) fail 'DATABASE_URL: must have port 5432 and nothing after a "?"' ;;
  *@127.0.0.1:* | *@localhost:*) ;;
  *)
    export PGSSLMODE=verify-full PGSSLROOTCERT=/etc/ssl/certs/ca-certificates.crt
    if [ -n "${DATABASE_CA_CERT-}" ]; then
      PGSSLROOTCERT=$work/ca.pem
      printf '%b\n' "$DATABASE_CA_CERT" > "$PGSSLROOTCERT" # it can be one line with \n in it
    fi
    ;;
esac
run() { psql "$DATABASE_URL" -X -q -v ON_ERROR_STOP=1 "$@"; }

# rclone reads its settings from here, so no key is ever in a file. "photos" is the storage of Supabase.
export RCLONE_CONFIG=/dev/null RCLONE_CONFIG_PHOTOS_TYPE=s3 RCLONE_CONFIG_PHOTOS_PROVIDER=Other \
  RCLONE_CONFIG_PHOTOS_ENDPOINT="$STORAGE_S3_URL" RCLONE_CONFIG_PHOTOS_REGION="${STORAGE_S3_REGION:-us-east-1}" \
  RCLONE_CONFIG_PHOTOS_ACCESS_KEY_ID="$STORAGE_S3_KEY_ID" \
  RCLONE_CONFIG_PHOTOS_SECRET_ACCESS_KEY="$STORAGE_S3_SECRET"
# It makes no bucket: the one for the photos has limits of ours, and a good key for the backups may only use its own.
export RCLONE_S3_NO_CHECK_BUCKET=true
# "safe" is the place for the backups. Names and contents are encrypted before they leave this machine.
export RCLONE_CONFIG_SAFE_TYPE=crypt RCLONE_CONFIG_SAFE_REMOTE="$BACKUP_TO"
RCLONE_CONFIG_SAFE_PASSWORD=$(rclone obscure - <<< "$BACKUP_PASSWORD")
export RCLONE_CONFIG_SAFE_PASSWORD
# Photos never change under the same name. Their type and how long they may be kept come along.
photo_options=(--size-only --metadata --checkers 16 --transfers 8)

# When the bucket for the photos was made. A restore does not bring this along, so it is another time in each project.
bucket_time() {
  local at
  at=$(run -Atc "select to_char(created_at at time zone 'utc', 'YYYY-MM-DD HH24:MI:SS')
    from storage.buckets where id = 'photos'")
  [ -n "$at" ] || fail 'This project has no bucket for the photos. Run storage:prepare first.'
  echo "$at"
}
# With a file that was changed only halfway, the database is that of one project and the photos are those of another.
same_project() {
  local here there
  here=$(bucket_time)
  there=$(rclone lsf photos: --dirs-only --format t --include /photos/) || fail 'The storage does not answer.'
  [ "$here" = "$there" ] || fail 'DATABASE_URL and STORAGE_S3_URL are of two different projects. Nothing was changed.'
}
