[CmdletBinding()]
param([switch] $Check, [switch] $Restart)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$runtime = Join-Path $repo '.runtime'
if (-not $env:MINERU_HOME) { $env:MINERU_HOME = Join-Path $runtime 'mineru' }
$backendDir = Join-Path $repo 'apps\backend'
$frontendDir = Join-Path $repo 'apps\web'
$gatewayDir = Join-Path $repo 'apps\gateway'
$backendPort = 18000
$backendUrl = "http://localhost:$backendPort"
$gatewayUrl = 'http://127.0.0.1:8080'
$frontendUrl = 'http://localhost:5173'
$startupTimeoutSeconds = 45
$backendReloadArgs = @()
if ([Environment]::GetEnvironmentVariable('NOTEBOOK_RELOAD') -eq '1') {
    $backendReloadArgs = @('--reload')
}
$startupTimeoutRaw = [Environment]::GetEnvironmentVariable('NOTEBOOK_STARTUP_TIMEOUT_SECONDS')
if ($startupTimeoutRaw) {
    $configuredTimeout = 0
    if (-not [int]::TryParse($startupTimeoutRaw, [ref] $configuredTimeout) -or $configuredTimeout -lt 1) {
        throw 'NOTEBOOK_STARTUP_TIMEOUT_SECONDS must be a positive integer.'
    }
    $startupTimeoutSeconds = $configuredTimeout
}
$backendPython = Join-Path $backendDir '.venv-document\Scripts\python.exe'
if (-not (Test-Path -LiteralPath $backendPython)) {
    $backendPython = Join-Path $backendDir '.venv\Scripts\python.exe'
}
if (-not (Test-Path -LiteralPath $backendPython)) {
    throw 'Backend Python environment is missing. Run scripts/setup.ps1 before starting NoteBuddy.'
}
$node = Join-Path $runtime 'node\node.exe'
if (-not (Test-Path -LiteralPath $node)) {
    $installedNode = Get-Command node.exe -ErrorAction SilentlyContinue
    if (-not $installedNode) { throw 'Node.js is missing. Run scripts/setup.ps1 first.' }
    $node = $installedNode.Source
}
$nodeDir = Split-Path -Parent $node
$npmCli = Join-Path $nodeDir 'node_modules\npm\bin\npm-cli.js'
if (-not (Test-Path -LiteralPath $npmCli)) { throw 'npm is missing from the selected Node installation. Run scripts/setup.ps1 first.' }
$env:Path = "$nodeDir;$env:Path"
$env:npm_config_cache = Join-Path $runtime 'cache\npm'
$env:ELECTRON_CACHE = Join-Path $runtime 'cache\electron'
$env:ELECTRON_BUILDER_CACHE = Join-Path $runtime 'cache\electron-builder'
$nodeVersion = & $node --version
if ($LASTEXITCODE -ne 0 -or [version] ([string] $nodeVersion).Trim().TrimStart('v') -lt [version] '22.22.2') { throw 'Node.js 22.22.2 or newer is required. Run scripts/setup.ps1 with a supported Node installation.' }
Write-Host "Using backend Python: $backendPython"
Write-Host "Using Node.js: $node"
Push-Location $backendDir
try {
    & $backendPython -c 'import fastapi, uvicorn, sqlalchemy, psycopg, pymupdf, fontTools, rapidocr_onnxruntime'
    if ($LASTEXITCODE -ne 0) { throw 'Backend PostgreSQL/document/OCR dependencies are incomplete. Run scripts/setup.ps1 first.' }
} finally { Pop-Location }
if (-not (Test-Path -LiteralPath (Join-Path $frontendDir 'node_modules\vite\bin\vite.js'))) { throw 'Web dependencies are missing. Run scripts/setup.ps1 first.' }
if (-not (Test-Path -LiteralPath (Join-Path $gatewayDir 'node_modules\better-auth'))) { throw 'Gateway dependencies are missing. Run scripts/setup.ps1 first.' }
if ($Check) { Write-Host 'Development dependencies are ready; no ports were opened and no database migrations were run.'; exit 0 }

function Assert-PortFree([int] $port) {
    $probe = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, $port)
    try {
        $probe.Start()
    } catch [System.Net.Sockets.SocketException] {
        $listeners = @(Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue)
        $owners = @($listeners | Select-Object -ExpandProperty OwningProcess -Unique | Where-Object { $_ -gt 0 })
        $ownerText = if ($owners.Count) { $owners -join ', ' } else { 'unknown process' }
        throw "Port $port is already in use ($ownerText). Stop the owning service before starting NoteBuddy."
    } finally {
        $probe.Stop()
    }
}

function Stop-ProcessTree([int] $processId) {
    $children = @(Get-CimInstance Win32_Process -Filter "ParentProcessId = $processId" -ErrorAction SilentlyContinue)
    foreach ($child in $children) {
        Stop-ProcessTree ([int] $child.ProcessId)
    }
    Stop-Process -Id $processId -Force -ErrorAction SilentlyContinue
}

if ($Restart) {
    & (Join-Path $PSScriptRoot 'stop-dev.ps1')
    if ($LASTEXITCODE -ne 0) { throw 'Could not stop the existing NoteBuddy services.' }
}

Assert-PortFree $backendPort
Assert-PortFree 8080
Assert-PortFree 5173

# Local services use the explicitly configured PostgreSQL databases and secrets.
# Never create roles, alter an existing cluster, or substitute a SQLite database.
$envFile = Join-Path $repo '.env'
if (-not (Test-Path -LiteralPath $envFile)) { throw 'Create .env from .env.example and configure PostgreSQL before starting NoteBuddy.' }
$envLines = Get-Content -LiteralPath $envFile
function Read-RequiredEnv([string] $key) {
    $entries = @($envLines | Where-Object { $_ -match ('^' + [regex]::Escape($key) + '=') })
    if ($entries.Count -ne 1) { throw ".env must contain exactly one $key entry." }
    $value = $entries[0].Substring($key.Length + 1).Trim()
    if (-not $value -or $value -match 'CHANGE_ME') { throw ".env must contain a real value for $key." }
    return $value
}
$env:DATABASE_URL = Read-RequiredEnv 'DATABASE_URL'
$env:GATEWAY_AUTH_DATABASE_URL = Read-RequiredEnv 'GATEWAY_AUTH_DATABASE_URL'
$env:GATEWAY_INTERNAL_SECRET = Read-RequiredEnv 'GATEWAY_INTERNAL_SECRET'
$env:GATEWAY_AUTH_SECRET = Read-RequiredEnv 'GATEWAY_AUTH_SECRET'
if ($env:GATEWAY_INTERNAL_SECRET.Length -lt 16) { throw 'GATEWAY_INTERNAL_SECRET must contain at least 16 characters.' }
if ($env:GATEWAY_AUTH_SECRET.Length -lt 32) { throw 'GATEWAY_AUTH_SECRET must contain at least 32 characters.' }
if ($env:DATABASE_URL -notmatch '^postgres(?:ql)?(?:\+psycopg)?://' -or $env:GATEWAY_AUTH_DATABASE_URL -notmatch '^postgres(?:ql)?://') {
    throw 'Both DATABASE_URL and GATEWAY_AUTH_DATABASE_URL must point to PostgreSQL.'
}
function Get-NormalizedPostgresTarget([string] $dsn) {
    $normalized = $dsn -replace '^postgres(?:ql)?(?:\+psycopg)?://', 'postgresql://'
    $uri = [System.Uri]::new($normalized)
    $hostName = $uri.Host.ToLowerInvariant()
    if ($hostName -eq 'localhost' -or $hostName -eq '::1') { $hostName = '127.0.0.1' }
    $port = if ($uri.Port -gt 0) { $uri.Port } else { 5432 }
    $dbName = $uri.AbsolutePath.TrimStart('/').ToLowerInvariant()
    return "$hostName`:$port/$dbName"
}
if ((Get-NormalizedPostgresTarget $env:DATABASE_URL) -eq (Get-NormalizedPostgresTarget $env:GATEWAY_AUTH_DATABASE_URL)) {
    throw 'Business and authentication databases must be separate.'
}
$env:NOTEBOOK_DEPLOYMENT_MODE = 'local'
$env:NOTEBOOK_REQUIRE_IDENTITY = 'true'
$gatewayRepoMarker = '--notebuddy-repo=' + [Convert]::ToHexString([Text.Encoding]::UTF8.GetBytes($repo))
if (-not $env:GATEWAY_DEPLOYMENT_MODE) { $env:GATEWAY_DEPLOYMENT_MODE = 'local' }
$env:NOTEBOOK_BACKEND_URL = "http://127.0.0.1:$backendPort"

Write-Host 'Found local .env configuration.'

$logDir = Join-Path $repo ('data\logs\dev-{0}-{1}' -f (Get-Date -Format 'yyyyMMdd-HHmmss'), $PID)
New-Item -ItemType Directory -Path $logDir -Force | Out-Null
$workerStdout = Join-Path $logDir 'material-worker.stdout.log'
$workerStderr = Join-Path $logDir 'material-worker.stderr.log'
$backendStdout = Join-Path $logDir 'backend.stdout.log'
$backendStderr = Join-Path $logDir 'backend.stderr.log'
$frontendStdout = Join-Path $logDir 'frontend.stdout.log'
$frontendStderr = Join-Path $logDir 'frontend.stderr.log'
$gatewayStdout = Join-Path $logDir 'gateway.stdout.log'
$gatewayStderr = Join-Path $logDir 'gateway.stderr.log'

function Get-LogTail([string] $path, [int] $count = 40) {
    if (Test-Path -LiteralPath $path) {
        return (Get-Content -LiteralPath $path -Tail $count -ErrorAction SilentlyContinue) -join [Environment]::NewLine
    }
    return '<no output captured>'
}

function Get-BackendDiagnostics {
    $stdout = Get-LogTail $backendStdout
    $stderr = Get-LogTail $backendStderr
    return "Backend stdout:`n$stdout`nBackend stderr:`n$stderr"
}

$backendProcess = $null
$workerProcess = $null
$frontendProcess = $null
$gatewayProcess = $null
$scriptExitCode = 0
try {
    Write-Host "Using backend Python: $backendPython"
    Write-Host 'Checking database migrations and starting material worker ...'
    Push-Location $backendDir
    try {
        & $backendPython -c 'from app.db.migrate import migrate_database; migrate_database()'
        if ($LASTEXITCODE -ne 0) { throw 'Database migration failed; services were not started.' }
    } finally {
        Pop-Location
    }
    $workerProcess = Start-Process `
        -FilePath $backendPython `
        -ArgumentList @('-u', '-m', 'app.workers.runner') `
        -WorkingDirectory $backendDir `
        -RedirectStandardOutput $workerStdout `
        -RedirectStandardError $workerStderr `
        -WindowStyle Hidden `
        -PassThru

    Write-Host "Starting NoteBuddy backend on $backendUrl ..."
    $backendProcess = Start-Process `
        -FilePath $backendPython `
        -ArgumentList (@('-u', '-m', 'uvicorn', 'app.main:app') + $backendReloadArgs + @('--host', '127.0.0.1', '--port', [string] $backendPort)) `
        -WorkingDirectory $backendDir `
        -RedirectStandardOutput $backendStdout `
        -RedirectStandardError $backendStderr `
        -WindowStyle Hidden `
        -PassThru

    $healthUrls = @(
        "$backendUrl/api/v1/health",
        "http://127.0.0.1:$backendPort/api/v1/health"
    )
    $healthTimeout = (Get-Date).AddSeconds($startupTimeoutSeconds)
    $healthy = $false
    while ((Get-Date) -lt $healthTimeout) {
        foreach ($healthUrl in $healthUrls) {
            $healthRequest = @{ Uri = $healthUrl; TimeoutSec = 2 }
            if ((Get-Command Invoke-RestMethod).Parameters.ContainsKey('NoProxy')) {
                $healthRequest.NoProxy = $true
            }
            try {
                $health = Invoke-RestMethod @healthRequest
                if ($health.status -eq 'ok') {
                    $healthy = $true
                    break
                }
            } catch {
                if ($backendProcess.HasExited) {
                    $diagnostics = Get-BackendDiagnostics
                    throw "Backend process exited with code $($backendProcess.ExitCode) before becoming healthy.`n$diagnostics"
                }
            }
        }
        if ($healthy) { break }
        if ($workerProcess.HasExited) {
            throw "Material worker exited with code $($workerProcess.ExitCode). Worker stderr:`n$(Get-LogTail $workerStderr)"
        }
        Start-Sleep -Milliseconds 500
    }
    if (-not $healthy) {
        $diagnostics = Get-BackendDiagnostics
        throw "Backend did not become healthy within $startupTimeoutSeconds seconds. Backend process exited: $($backendProcess.HasExited).`n$diagnostics"
    }

    Write-Host "Backend is healthy: $backendUrl/api/v1/health"
    Write-Host 'Applying Gateway auth migrations and starting the authenticated Gateway on 127.0.0.1:8080 ...'
    Push-Location $gatewayDir
    try {
        & $node $npmCli run db:migrate
        if ($LASTEXITCODE -ne 0) { throw 'Gateway auth migration/build failed; the Web client must not bypass authentication.' }
    } finally { Pop-Location }
    $gatewayProcess = Start-Process `
        -FilePath $node `
        -ArgumentList @('dist\main.js', $gatewayRepoMarker) `
        -WorkingDirectory $gatewayDir `
        -RedirectStandardOutput $gatewayStdout `
        -RedirectStandardError $gatewayStderr `
        -WindowStyle Hidden `
        -PassThru
    $gatewayTimeout = (Get-Date).AddSeconds($startupTimeoutSeconds)
    $gatewayHealthy = $false
    while ((Get-Date) -lt $gatewayTimeout) {
        try {
            $gatewayHealth = Invoke-RestMethod -Uri "$gatewayUrl/healthz" -TimeoutSec 2
            if ($gatewayHealth.status -eq 'ok') { $gatewayHealthy = $true; break }
        } catch {
            if ($gatewayProcess.HasExited) { throw "Gateway exited with code $($gatewayProcess.ExitCode). Gateway stderr:`n$(Get-LogTail $gatewayStderr)" }
        }
        Start-Sleep -Milliseconds 500
    }
    if (-not $gatewayHealthy) { throw "Gateway did not become healthy. Gateway stderr:`n$(Get-LogTail $gatewayStderr)" }
    Write-Host "Gateway is healthy: $gatewayUrl/healthz"
    Write-Host "Starting NoteBuddy frontend on $frontendUrl ..."
    $frontendProcess = Start-Process `
        -FilePath $node `
        -ArgumentList @(('"{0}"' -f $npmCli), 'run', 'dev', '--', '--host', '127.0.0.1', '--port', '5173', '--strictPort') `
        -WorkingDirectory $frontendDir `
        -RedirectStandardOutput $frontendStdout `
        -RedirectStandardError $frontendStderr `
        -WindowStyle Hidden `
        -PassThru
    Write-Host "Logs: $logDir"
    Write-Host 'Keep this script running. Press Ctrl+C to stop only the services started by this script.'
    while (-not $frontendProcess.HasExited) {
        if ($backendProcess.HasExited) { throw "Backend stopped unexpectedly.`n$(Get-BackendDiagnostics)" }
        if ($gatewayProcess.HasExited) { throw "Gateway stopped unexpectedly.`n$(Get-LogTail $gatewayStderr)" }
        if ($workerProcess -and $workerProcess.HasExited) { throw "Material worker stopped unexpectedly.`n$(Get-LogTail $workerStderr)" }
        Start-Sleep -Milliseconds 500
    }
    if ($frontendProcess.ExitCode -ne 0) { throw "Frontend failed (exit $($frontendProcess.ExitCode)). Run scripts/setup.ps1 if dependencies are missing.`n$(Get-LogTail $frontendStderr)" }
} catch {
    $scriptExitCode = 1
    Write-Error $_.Exception.Message -ErrorAction Continue
} finally {
    if ($frontendProcess -and -not $frontendProcess.HasExited) {
        Stop-ProcessTree $frontendProcess.Id
        Write-Host 'Frontend process stopped.'
    }
    if ($backendProcess -and -not $backendProcess.HasExited) {
        Stop-ProcessTree $backendProcess.Id
        Write-Host 'Backend process stopped.'
    }
    if ($gatewayProcess -and -not $gatewayProcess.HasExited) {
        Stop-ProcessTree $gatewayProcess.Id
        Write-Host 'Gateway process stopped.'
    }
    if ($workerProcess -and -not $workerProcess.HasExited) {
        Stop-ProcessTree $workerProcess.Id
        Write-Host 'Material worker stopped.'
    }
}
exit $scriptExitCode
