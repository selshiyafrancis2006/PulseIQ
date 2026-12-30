#!/usr/bin/env bash
# Backs up the database and the generated secrets of a Docker installation.
#   scripts/backup.sh [folder]        default folder: backups
# With docker-compose.ha.yml or https, set COMPOSE, for example
#   COMPOSE="docker compose -f docker-compose.yml -f docker-compose.ha.yml"
set -euo pipefail
cd "$(dirname "$0")/.."
read -r -a compose <<< "${COMPOSE:-docker compose}"

folder="${1:-backups}"
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
umask 077
mkdir -p "$folder"

dump="$folder/pulseiq-$stamp.dump"
# Written under a temporary name, so a failed dump never looks like a backup.
"${compose[@]}" exec -T db pg_dump -U postgres -d pulseiq -Fc > "$dump.part"
mv "$dump.part" "$dump"
echo "Database: $dump"

if "${compose[@]}" exec -T backend test -f /data/secrets.json; then
    "${compose[@]}" exec -T backend cat /data/secrets.json > "$folder/secrets-$stamp.json"
    echo "Secrets:  $folder/secrets-$stamp.json"
else
    echo "No generated secrets. Keep your .env files with the backup."
fi
