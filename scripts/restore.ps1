param(
    [Parameter(Mandatory=$true)][string]$Checkpoint,
    [string]$Destination,
    [switch]$Package,
    [switch]$Replace
)
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
if ($Replace) {
    throw 'PostgreSQL backups are never applied to the active database by this script. Restore only to an empty staging directory.'
}
if (-not $Destination) { throw 'Restore requires -Destination pointing to an empty staging directory.' }
if ($Package) {
    if (-not (Test-Path -LiteralPath $Checkpoint -PathType Leaf)) { throw "Backup package file not found: $Checkpoint" }
} elseif (-not (Test-Path -LiteralPath $Checkpoint -PathType Container)) {
    throw "Checkpoint directory not found: $Checkpoint"
}
$Checkpoint = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Checkpoint)
$Destination = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Destination)
$backend = Join-Path $repo 'apps\backend'
$python = Join-Path $backend '.venv-document\Scripts\python.exe'
if (-not (Test-Path -LiteralPath $python -PathType Leaf)) { throw 'Run scripts/setup.ps1 to prepare the backend environment.' }
$module = if ($Package) { 'app.services.backup' } else { 'app.db.checkpoint' }
Push-Location -LiteralPath $backend
try {
    & $python -m $module restore $Checkpoint --destination $Destination
    if ($LASTEXITCODE -ne 0) { throw 'Checkpoint restore failed.' }
} finally { Pop-Location }
