# Proves that a backup restores, using a scratch database. Live data is not
# touched.   .\scripts\verify-backup.ps1 -Dump backups\pulseiq-<time>.dump
param([Parameter(Mandatory = $true)][string]$Dump)

$file = (Resolve-Path $Dump -ErrorAction Stop).Path
Set-Location (Join-Path $PSScriptRoot "..")
$scratch = "pulseiq_verify_$PID"

docker compose cp $file db:/tmp/verify.dump
if ($LASTEXITCODE -ne 0) { throw "Copying the dump failed." }
docker compose exec -T db createdb -U postgres $scratch
if ($LASTEXITCODE -ne 0) { throw "Creating the scratch database failed." }

try {
    docker compose exec -T db pg_restore -U postgres -d $scratch --exit-on-error /tmp/verify.dump
    if ($LASTEXITCODE -ne 0) { throw "The backup did not restore." }
    docker compose exec -T db psql -U postgres -d $scratch -v ON_ERROR_STOP=1 -At -c "SELECT 'users: ' || COUNT(*) FROM users UNION ALL SELECT 'hosts: ' || COUNT(*) FROM hosts UNION ALL SELECT 'migrations: ' || COUNT(*) FROM schema_migrations"
    if ($LASTEXITCODE -ne 0) { throw "The restored database is incomplete." }
    Write-Host "Backup restores correctly."
} finally {
    docker compose exec -T db dropdb -U postgres --if-exists --force $scratch
    docker compose exec -T db rm -f /tmp/verify.dump
}
