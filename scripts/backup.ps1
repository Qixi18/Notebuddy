param([string]$Destination, [switch]$Package)
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$backend = Join-Path $repo 'apps\backend'
$python = Join-Path $backend '.venv-document\Scripts\python.exe'
if (-not (Test-Path -LiteralPath $python -PathType Leaf)) { throw 'Run scripts/setup.ps1 to prepare the backend environment.' }
$module = if ($Package) { 'app.services.backup' } else { 'app.db.checkpoint' }
$commandArgs = @('-m', $module, 'create')
if ($Destination) { $commandArgs += $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Destination) }
Push-Location -LiteralPath $backend
try {
    & $python @commandArgs
    if ($LASTEXITCODE -ne 0) { throw 'Checkpoint creation failed.' }
} finally { Pop-Location }
