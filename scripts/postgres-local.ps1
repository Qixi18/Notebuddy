[CmdletBinding()]
param([switch] $Check)
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$runtime = Join-Path $repo '.runtime\postgres'
$data = Join-Path $runtime 'data'
$bin = 'D:\postgresql\bin'
$initdb = Join-Path $bin 'initdb.exe'
$pgCtl = Join-Path $bin 'pg_ctl.exe'
$psql = Join-Path $bin 'psql.exe'
foreach ($tool in @($initdb, $pgCtl, $psql)) {
    if (-not (Test-Path -LiteralPath $tool)) { throw "PostgreSQL 16 executable is missing: $tool" }
}
$envFile = Join-Path $repo '.env'
if (-not (Test-Path -LiteralPath $envFile)) { throw 'Create the project .env from .env.example first.' }
$envBytes = [IO.File]::ReadAllBytes($envFile)
$preambleLength = 0
if ($envBytes.Length -ge 3 -and $envBytes[0] -eq 0xEF -and $envBytes[1] -eq 0xBB -and $envBytes[2] -eq 0xBF) {
    $envEncoding = [Text.UTF8Encoding]::new($true, $true)
    $preambleLength = 3
} elseif ($envBytes.Length -ge 2 -and $envBytes[0] -eq 0xFF -and $envBytes[1] -eq 0xFE) {
    $envEncoding = [Text.Encoding]::Unicode
    $preambleLength = 2
} elseif ($envBytes.Length -ge 2 -and $envBytes[0] -eq 0xFE -and $envBytes[1] -eq 0xFF) {
    $envEncoding = [Text.Encoding]::BigEndianUnicode
    $preambleLength = 2
} else {
    $envEncoding = [Text.UTF8Encoding]::new($false, $true)
}
$envText = $envEncoding.GetString($envBytes, $preambleLength, $envBytes.Length - $preambleLength)
function Read-Env([string] $key) {
    $matches = [regex]::Matches($script:envText, '(?m)^' + [regex]::Escape($key) + '=[^\r\n]*')
    if ($matches.Count -gt 1) { throw "The .env file contains duplicate $key entries." }
    if ($matches.Count -eq 1) {
        $value = $matches[0].Value.Substring($key.Length + 1).Trim()
        if ($value) { return $value }
    }
    return $null
}
function New-Secret {
    $bytes = New-Object byte[] 32
    $generator = [Security.Cryptography.RandomNumberGenerator]::Create()
    $generator.GetBytes($bytes)
    $generator.Dispose()
    return ([BitConverter]::ToString($bytes)).Replace('-', '')
}
function Assert-LocalDatabase([string] $user, [string] $password, [string] $database) {
    $previousPassword = $env:PGPASSWORD
    $previousTimeout = $env:PGCONNECT_TIMEOUT
    $env:PGPASSWORD = $password
    $env:PGCONNECT_TIMEOUT = '5'
    try {
        $identity = & $psql -X -w -tA -v ON_ERROR_STOP=1 -h 127.0.0.1 -p 5433 -U $user -d $database -c "SELECT current_database() || '|' || current_user;"
        if ($LASTEXITCODE -ne 0 -or ([string]$identity).Trim() -cne "$database|$user") {
            throw "Cannot connect to the expected local PostgreSQL database '$database' as role '$user'."
        }
    } finally {
        if ($null -eq $previousPassword) { Remove-Item Env:\PGPASSWORD -ErrorAction SilentlyContinue }
        else { $env:PGPASSWORD = $previousPassword }
        if ($null -eq $previousTimeout) { Remove-Item Env:\PGCONNECT_TIMEOUT -ErrorAction SilentlyContinue }
        else { $env:PGCONNECT_TIMEOUT = $previousTimeout }
    }
}
$adminPassword = Read-Env 'NOTEBUDDY_PG_ADMIN_PASSWORD'
$businessPassword = Read-Env 'NOTEBUDDY_PG_BUSINESS_PASSWORD'
$authPassword = Read-Env 'NOTEBUDDY_PG_AUTH_PASSWORD'
$gatewayInternalSecret = Read-Env 'GATEWAY_INTERNAL_SECRET'
$gatewayAuthSecret = Read-Env 'GATEWAY_AUTH_SECRET'

if ($Check) {
    $requiredValues = @{
        NOTEBUDDY_PG_ADMIN_PASSWORD = $adminPassword
        NOTEBUDDY_PG_BUSINESS_PASSWORD = $businessPassword
        NOTEBUDDY_PG_AUTH_PASSWORD = $authPassword
        GATEWAY_INTERNAL_SECRET = $gatewayInternalSecret
        GATEWAY_AUTH_SECRET = $gatewayAuthSecret
        DATABASE_URL = (Read-Env 'DATABASE_URL')
        GATEWAY_AUTH_DATABASE_URL = (Read-Env 'GATEWAY_AUTH_DATABASE_URL')
        NOTEBOOK_TEST_DATABASE_URL = (Read-Env 'NOTEBOOK_TEST_DATABASE_URL')
        GATEWAY_AUTH_TEST_DATABASE_URL = (Read-Env 'GATEWAY_AUTH_TEST_DATABASE_URL')
        NOTEBUDDY_PG_ADMIN_URL = (Read-Env 'NOTEBUDDY_PG_ADMIN_URL')
    }
    $missing = @($requiredValues.GetEnumerator() | Where-Object { -not $_.Value } | ForEach-Object Key)
    if ($missing.Count) { throw "The .env file is missing required PostgreSQL values: $($missing -join ', '). Run scripts/postgres-local.ps1 to prepare them." }
    $expectedUrls = @{
        DATABASE_URL = "postgresql+psycopg://notebuddy_business:$([uri]::EscapeDataString($businessPassword))@127.0.0.1:5433/notebuddy_business"
        GATEWAY_AUTH_DATABASE_URL = "postgresql://notebuddy_auth:$([uri]::EscapeDataString($authPassword))@127.0.0.1:5433/notebuddy_auth"
        NOTEBOOK_TEST_DATABASE_URL = "postgresql+psycopg://notebuddy_business:$([uri]::EscapeDataString($businessPassword))@127.0.0.1:5433/notebuddy_business_test"
        GATEWAY_AUTH_TEST_DATABASE_URL = "postgresql://notebuddy_auth:$([uri]::EscapeDataString($authPassword))@127.0.0.1:5433/notebuddy_auth_test"
        NOTEBUDDY_PG_ADMIN_URL = "postgresql://notebuddy_admin:$([uri]::EscapeDataString($adminPassword))@127.0.0.1:5433/postgres"
    }
    foreach ($key in $expectedUrls.Keys) {
        if ((Read-Env $key) -cne $expectedUrls[$key]) {
            throw "The .env value for $key does not match the project PostgreSQL configuration; run scripts/postgres-local.ps1 to update it."
        }
    }
    if (-not (Test-Path -LiteralPath $data)) { throw 'The project PostgreSQL cluster is not initialized.' }
    & $pgCtl -D $data status *> $null
    if ($LASTEXITCODE -ne 0) { throw 'The project PostgreSQL cluster is not running.' }
    Assert-LocalDatabase 'notebuddy_admin' $adminPassword 'postgres'
    Assert-LocalDatabase 'notebuddy_business' $businessPassword 'notebuddy_business'
    Assert-LocalDatabase 'notebuddy_business' $businessPassword 'notebuddy_business_test'
    Assert-LocalDatabase 'notebuddy_auth' $authPassword 'notebuddy_auth'
    Assert-LocalDatabase 'notebuddy_auth' $authPassword 'notebuddy_auth_test'
    Write-Host 'Project PostgreSQL check passed; no files or databases were changed.'
    exit 0
}

if (-not $adminPassword) { $adminPassword = New-Secret }
if (-not $businessPassword) { $businessPassword = New-Secret }
if (-not $authPassword) { $authPassword = New-Secret }
if (-not $gatewayInternalSecret) { $gatewayInternalSecret = New-Secret }
if (-not $gatewayAuthSecret) { $gatewayAuthSecret = New-Secret }
$entries = [ordered]@{
    GATEWAY_INTERNAL_SECRET = $gatewayInternalSecret
    GATEWAY_AUTH_SECRET = $gatewayAuthSecret
    NOTEBUDDY_PG_ADMIN_PASSWORD = $adminPassword
    NOTEBUDDY_PG_BUSINESS_PASSWORD = $businessPassword
    NOTEBUDDY_PG_AUTH_PASSWORD = $authPassword
    DATABASE_URL = "postgresql+psycopg://notebuddy_business:$([uri]::EscapeDataString($businessPassword))@127.0.0.1:5433/notebuddy_business"
    GATEWAY_AUTH_DATABASE_URL = "postgresql://notebuddy_auth:$([uri]::EscapeDataString($authPassword))@127.0.0.1:5433/notebuddy_auth"
    NOTEBOOK_TEST_DATABASE_URL = "postgresql+psycopg://notebuddy_business:$([uri]::EscapeDataString($businessPassword))@127.0.0.1:5433/notebuddy_business_test"
    GATEWAY_AUTH_TEST_DATABASE_URL = "postgresql://notebuddy_auth:$([uri]::EscapeDataString($authPassword))@127.0.0.1:5433/notebuddy_auth_test"
    NOTEBUDDY_PG_ADMIN_URL = "postgresql://notebuddy_admin:$([uri]::EscapeDataString($adminPassword))@127.0.0.1:5433/postgres"
}
$updatedEnvText = $envText
$newlineMatch = [regex]::Match($envText, "\r\n|\n|\r")
$newline = if ($newlineMatch.Success) { $newlineMatch.Value } else { [Environment]::NewLine }
foreach ($key in $entries.Keys) {
    $line = "$key=$($entries[$key])"
    $matches = [regex]::Matches($updatedEnvText, '(?m)^' + [regex]::Escape($key) + '=[^\r\n]*')
    if ($matches.Count -gt 1) { throw "The .env file contains duplicate $key entries." }
    if ($matches.Count -eq 1) {
        $updatedEnvText = $updatedEnvText.Remove($matches[0].Index, $matches[0].Length).Insert($matches[0].Index, $line)
    } else {
        if ($updatedEnvText.Length -gt 0 -and $updatedEnvText -notmatch '(?:\r\n|\n|\r)$') { $updatedEnvText += $newline }
        $updatedEnvText += $line + $newline
    }
}
New-Item -ItemType Directory -Path $runtime -Force | Out-Null
if (-not (Test-Path -LiteralPath $data)) {
    $pwfile = Join-Path $runtime 'initdb-password.tmp'
    try {
        [IO.File]::WriteAllText($pwfile, $adminPassword, [Text.Encoding]::ASCII)
        & $initdb -D $data -U notebuddy_admin --auth=scram-sha-256 --pwfile=$pwfile --encoding=UTF8 --locale=C
        if ($LASTEXITCODE -ne 0) { throw 'Could not initialize the project PostgreSQL cluster.' }
    } finally { Remove-Item -LiteralPath $pwfile -Force -ErrorAction SilentlyContinue }
    Add-Content -LiteralPath (Join-Path $data 'postgresql.conf') -Value "`nlisten_addresses = '127.0.0.1'`nport = 5433`nmax_connections = 100`n"
}
& $pgCtl -D $data status 2>$null
if ($LASTEXITCODE -ne 0) {
    & $pgCtl -D $data -l (Join-Path $runtime 'postgres.log') -o '-h 127.0.0.1 -p 5433' -w start
    if ($LASTEXITCODE -ne 0) { throw 'Could not start the project PostgreSQL cluster.' }
}
$sql = @"
DO `$`$ BEGIN
  ALTER ROLE notebuddy_admin PASSWORD '$($adminPassword.Replace("'", "''"))';
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='notebuddy_business') THEN CREATE ROLE notebuddy_business LOGIN PASSWORD '$($businessPassword.Replace("'", "''"))'; ELSE ALTER ROLE notebuddy_business PASSWORD '$($businessPassword.Replace("'", "''"))'; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='notebuddy_auth') THEN CREATE ROLE notebuddy_auth LOGIN PASSWORD '$($authPassword.Replace("'", "''"))'; ELSE ALTER ROLE notebuddy_auth PASSWORD '$($authPassword.Replace("'", "''"))'; END IF;
END `$`$;
SELECT 'CREATE DATABASE notebuddy_business OWNER notebuddy_business' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname='notebuddy_business')\gexec
SELECT 'CREATE DATABASE notebuddy_business_test OWNER notebuddy_business' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname='notebuddy_business_test')\gexec
SELECT 'CREATE DATABASE notebuddy_auth OWNER notebuddy_auth' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname='notebuddy_auth')\gexec
SELECT 'CREATE DATABASE notebuddy_auth_test OWNER notebuddy_auth' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname='notebuddy_auth_test')\gexec
"@
$sqlPath = Join-Path $runtime 'provision.tmp.sql'
$previousPassword = $env:PGPASSWORD
$previousTimeout = $env:PGCONNECT_TIMEOUT
try {
    $env:PGPASSWORD = $adminPassword
    $env:PGCONNECT_TIMEOUT = '5'
    [IO.File]::WriteAllText($sqlPath, $sql, [Text.UTF8Encoding]::new($false))
    & $psql -X -w -v ON_ERROR_STOP=1 -h 127.0.0.1 -p 5433 -U notebuddy_admin -d postgres -f $sqlPath
    $psqlExit = $LASTEXITCODE
} finally {
    if ($null -eq $previousPassword) { Remove-Item Env:\PGPASSWORD -ErrorAction SilentlyContinue }
    else { $env:PGPASSWORD = $previousPassword }
    if ($null -eq $previousTimeout) { Remove-Item Env:\PGCONNECT_TIMEOUT -ErrorAction SilentlyContinue }
    else { $env:PGCONNECT_TIMEOUT = $previousTimeout }
    Remove-Item -LiteralPath $sqlPath -Force -ErrorAction SilentlyContinue
}
if ($psqlExit -ne 0) { throw 'Could not provision isolated NoteBuddy databases.' }
if ($updatedEnvText -cne $envText) {
    $outputBytes = $envEncoding.GetBytes($updatedEnvText)
    $output = [byte[]]::new($preambleLength + $outputBytes.Length)
    if ($preambleLength -gt 0) { [Array]::Copy($envBytes, 0, $output, 0, $preambleLength) }
    [Array]::Copy($outputBytes, 0, $output, $preambleLength, $outputBytes.Length)
    [IO.File]::WriteAllBytes($envFile, $output)
}
Write-Host 'Project PostgreSQL is ready on 127.0.0.1:5433; DSNs were written to the ignored .env file.'
