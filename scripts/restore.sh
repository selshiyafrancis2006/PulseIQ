#!/usr/bin/env bash
# REPLACES the database of a Docker installation with a backup.
#   scripts/restore.sh --yes <dump file> [secrets file]
set -euo pipefail
[ "${1:-}" = "--yes" ] || {
    echo "This replaces the current database. Run: $0 --yes <dump> [secrets]" >&2
    exit 1
}
dump="$(realpath "${2:?Give the .dump file to restore}")"
secrets="${3:+$(realpath "$3")}"
cd "$(dirname "$0")/.."
read -r -a compose <<< "${COMPOSE:-docker compose}"

services=(frontend backend)
if "${compose[@]}" config --services | grep -qx backend2; then services+=(backend2); fi

"${compose[@]}" up -d --wait db
"${compose[@]}" stop "${services[@]}"

"${compose[@]}" exec -T db dropdb -U postgres --if-exists --force pulseiq
"${compose[@]}" exec -T db createdb -U postgres pulseiq
# Roles are not part of a dump, and the backup grants rights to this one.
"${compose[@]}" exec -T db psql -U postgres -d pulseiq -v ON_ERROR_STOP=1 -q -c \
    "DO \$\$ BEGIN CREATE ROLE pulseiq_tenant NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END \$\$"
"${compose[@]}" exec -T db pg_restore -U postgres -d pulseiq --exit-on-error < "$dump"

if [ -n "$secrets" ]; then
    "${compose[@]}" run --rm --no-deps -T --entrypoint sh backend \
        -c 'umask 077 && cat > /data/secrets.json' < "$secrets"
fi

"${compose[@]}" up -d --wait
echo "Restore complete. Sign in and check your hosts and monitors."
