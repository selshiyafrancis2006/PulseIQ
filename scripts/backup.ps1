# Backs up the database and the generated secrets of a Docker installation.
#   .\scripts\backup.ps1 [-Folder backups]
param([string]$Folder = "backups")

Set-Location (Join-Path $PSScriptRoot "..")
$stamp = (Get-Date).ToUniversalTime().ToString("yyyyMMddTHHmmssZ")
New-Item -ItemType Directory -Force $Folder | Out-Null

# Copied out as a file: PowerShell redirection would corrupt a binary dump.
docker compose exec -T db pg_dump -U postgres -d pulseiq -Fc -f /tmp/pulseiq.dump
if ($LASTEXITCODE -ne 0) { throw "Database dump failed." }
docker compose cp db:/tmp/pulseiq.dump "$Folder/pulseiq-$stamp.dump"
if ($LASTEXITCODE -ne 0) { throw "Copying the database dump failed." }
docker compose exec -T db rm /tmp/pulseiq.dump
Write-Host "Database: $Folder/pulseiq-$stamp.dump"

docker compose exec -T backend test -f /data/secrets.json
if ($LASTEXITCODE -eq 0) {
    docker compose cp backend:/data/secrets.json "$Folder/secrets-$stamp.json"
    if ($LASTEXITCODE -ne 0) { throw "Copying secrets.json failed." }
    Write-Host "Secrets:  $Folder/secrets-$stamp.json"
} else {
    Write-Host "No generated secrets. Keep your .env files with the backup."
}
