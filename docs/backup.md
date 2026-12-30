# Backup and restore

A Docker installation stores important data in the PostgreSQL database and in the backend secrets volume. Back up both when the secrets file exists.

Keep private copies of:
- the PostgreSQL database dump;
- `backend/.env` and any root `.env` used by Compose;
- `/data/secrets.json`, if it exists in the backend container.

The environment files may contain `JWT_SECRET` and `NOTIFICATION_ENCRYPTION_KEY`. Preserve the exact values: changing the JWT key invalidates existing sessions, and changing the encryption key can make previously encrypted notification credentials unreadable.

Run these commands from the PulseIQ project folder.

## Scripts

| Task | Linux, macOS | Windows PowerShell |
| --- | --- | --- |
| Back up | `scripts/backup.sh` | `.\scripts\backup.ps1` |
| Test that a backup restores | `scripts/verify-backup.sh <dump>` | `.\scripts\verify-backup.ps1 -Dump <dump>` |
| Restore (replaces data) | `scripts/restore.sh --yes <dump> [secrets]` | steps under [Restore](#restore) |

The test restores into a scratch database and drops it, so it is safe on a running installation. Do it after setting up backups and then monthly: an untested backup may not work.

With `docker-compose.ha.yml` or `docker-compose.https.yml`, tell the `.sh` scripts which files you use:

```bash
export COMPOSE="docker compose -f docker-compose.yml -f docker-compose.ha.yml"
```

A nightly backup at 02:00 with cron, keeping 14 days (copy the files to another machine too):

```cron
0 2 * * * cd /opt/PulseIQ && scripts/backup.sh /var/backups/pulseiq && find /var/backups/pulseiq -type f -mtime +14 -delete
```

The rest of this page is the same work by hand, in PowerShell.

## Back up

```powershell
New-Item -ItemType Directory -Force .\backups | Out-Null

docker compose exec -T db pg_dump -U postgres -d pulseiq -Fc -f /tmp/pulseiq.dump
if ($LASTEXITCODE -ne 0) { throw "Database dump failed." }

docker compose cp db:/tmp/pulseiq.dump .\backups\pulseiq.dump
if ($LASTEXITCODE -ne 0) { throw "Copying the database dump failed." }

docker compose exec -T backend sh -c "test -f /data/secrets.json"
if ($LASTEXITCODE -eq 0) {
    docker compose cp backend:/data/secrets.json .\backups\secrets.json
    if ($LASTEXITCODE -ne 0) { throw "Copying secrets.json failed." }
} else {
    Write-Host "No /data/secrets.json exists. Preserve the environment files containing configured secrets."
}
```

Copy `.env` and `backend/.env` to a secure location separately if they exist. Do not commit backup files or store them in a public location.

## Restore

**This replaces the current database.** Stop the application services and confirm that the backup belongs to the intended PulseIQ installation.

```powershell
docker compose up -d db
if ($LASTEXITCODE -ne 0) { throw "Starting the database failed." }

docker compose stop frontend backend
# With two instances, stop backend2 as well.

docker compose cp .\backups\pulseiq.dump db:/tmp/pulseiq.dump
if ($LASTEXITCODE -ne 0) { throw "Copying the database dump failed." }

docker compose exec -T db dropdb -U postgres --if-exists --force pulseiq
docker compose exec -T db createdb -U postgres pulseiq
docker compose exec -T db pg_restore -U postgres -d pulseiq --exit-on-error /tmp/pulseiq.dump
if ($LASTEXITCODE -ne 0) { throw "Database restore failed." }
```

If `backups\secrets.json` exists, restore it before starting the backend:

```powershell
if (Test-Path .\backups\secrets.json) {
    docker compose run --rm --no-deps -T `
        --volume "${PWD}/backups:/restore:ro" `
        --entrypoint sh backend `
        -c "cp /restore/secrets.json /data/secrets.json"
    if ($LASTEXITCODE -ne 0) { throw "Restoring secrets.json failed." }
}
```

Restore the same `.env` and `backend/.env` values used by the installation, then start the application:

```powershell
docker compose up -d
```

The backend startup process applies pending database migrations. Prefer restoring with the same PulseIQ version as the backup before upgrading.

## Verify

After restoring, sign in, confirm that hosts and monitoring data appear, and send a test notification through a configured channel. Periodically test restores in a separate environment.
