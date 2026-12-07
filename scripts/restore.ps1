param(
    [Parameter(Mandatory=$true)][string]$Checkpoint,
    [string]$Destination,
    [switch]$Package,
    [switch]$Replace
)
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
if (-not (Test-Path -LiteralPath $Checkpoint -PathType Leaf)) { throw "Backup package or checkpoint not found: $Checkpoint" }
$Checkpoint = (Resolve-Path -LiteralPath $Checkpoint).Path
if ($Replace) {
    throw 'PostgreSQL backups are never applied to the active database by this script. Restore only to an empty staging directory.'
}
if (-not $Destination) { throw '普通恢复需要 -Destination；若要替换当前数据请使用 -Package -Replace。' }
if ((Test-Path -LiteralPath $Destination) -and @(Get-ChildItem -LiteralPath $Destination -Force).Count -gt 0) {
    throw 'Destination must be an empty directory. This command never replaces live data.'
}
Push-Location (Join-Path $repo 'apps\backend')
try {
    if ($Package) {
        uv run python -m app.services.backup restore $Checkpoint --destination $Destination
    } else {
        uv run python -m app.db.checkpoint restore $Checkpoint --destination $Destination
    }
    if ($LASTEXITCODE -ne 0) { throw 'Checkpoint restore failed.' }
} finally { Pop-Location }
