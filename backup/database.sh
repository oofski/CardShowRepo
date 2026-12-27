# How every script here reaches the database. docs/RUNBOOK.md, "Settings", says where each value comes from.
set -euo pipefail
: "${DATABASE_URL:?}"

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
