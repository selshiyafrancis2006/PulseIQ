# Disaster recovery

Decide beforehand how much data you can lose (the time between backups) and how long you can be down. With the nightly backup in [backup.md](backup.md), up to a day of data is lost.

## Keep away from the server

- Database dumps and `secrets-*.json`
- `.env` and `backend/.env`
- The PulseIQ version you run (`git rev-parse HEAD`)

## The server is lost

1. Prepare a new server with Docker and clone PulseIQ at the same version.
2. Copy back `.env`, `backend/.env`, the newest dump and secrets file.
3. Start and restore:

```bash
docker compose up -d --build --wait
scripts/restore.sh --yes backups/pulseiq-<time>.dump backups/secrets-<time>.json
```

4. Point DNS at the new server and start with HTTPS ([deployment.md](deployment.md)). Set `COMPOSE` for the script if you use extra files.
5. Sign in, check hosts and monitors, send a test notification. Agents resume by themselves; they keep only recent unsent samples.

## Other failures

| Failure | Action |
| --- | --- |
| Backend crashed | Docker restarts it. Check `logs backend`. With two instances the other one serves meanwhile. |
| Database will not start | `logs db`; check disk space first. If the data is damaged, restore. |
| Disk full | Free space, then check retention settings and `pulseiq_db_size_bytes`. |
| Data deleted by mistake | Verify a dump from before the mistake, then restore it. Everything newer is lost. |
| `secrets.json` lost or damaged | Restore it from backup. Without it, delete the file, sign in again and re-enter webhook addresses and API test secrets. |
| Key or password leaked | Change it, restart, and replace affected host API keys and webhook addresses. |

## Practise

Twice a year, restore onto a spare machine and time it. Running `scripts/verify-backup.sh` monthly checks the dump, not these steps.
