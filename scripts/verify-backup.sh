#!/usr/bin/env bash
# Proves that a backup restores, using a scratch database. Live data is not
# touched.   scripts/verify-backup.sh backups/pulseiq-<time>.dump
set -euo pipefail
dump="$(realpath "${1:?Give the .dump file to check}")"
cd "$(dirname "$0")/.."
read -r -a compose <<< "${COMPOSE:-docker compose}"

scratch="pulseiq_verify_$$"
db() { "${compose[@]}" exec -T db "$@"; }

db createdb -U postgres "$scratch"
trap 'db dropdb -U postgres --if-exists --force "$scratch"' EXIT

db pg_restore -U postgres -d "$scratch" --exit-on-error < "$dump"
db psql -U postgres -d "$scratch" -v ON_ERROR_STOP=1 -At -c "
    SELECT 'users: ' || COUNT(*) FROM users
    UNION ALL SELECT 'hosts: ' || COUNT(*) FROM hosts
    UNION ALL SELECT 'monitors: ' || COUNT(*) FROM monitors
    UNION ALL SELECT 'migrations: ' || COUNT(*) FROM schema_migrations"
echo "Backup restores correctly."
