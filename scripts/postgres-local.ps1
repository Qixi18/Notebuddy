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
$envText = Get-Content -LiteralPath $envFile -Raw
function Read-Env([string] $key) {
    $match = [regex]::Match($script:envText, '(?m)^' + [regex]::Escape($key) + '=(.*)$')
    if ($match.Success -and $match.Groups[1].Value.Trim()) { return $match.Groups[1].Value.Trim() }
    return $null
}
function New-Secret {
    $bytes = New-Object byte[] 32
    $generator = [Security.Cryptography.RandomNumberGenerator]::Create()
    $generator.GetBytes($bytes)
    $generator.Dispose()
    return ([BitConverter]::ToString($bytes)).Replace('-', '')
}
$adminPassword = Read-Env 'NOTEBUDDY_PG_ADMIN_PASSWORD'
$businessPassword = Read-Env 'NOTEBUDDY_PG_BUSINESS_PASSWORD'
$authPassword = Read-Env 'NOTEBUDDY_PG_AUTH_PASSWORD'
$gatewayInternalSecret = Read-Env 'GATEWAY_INTERNAL_SECRET'
$gatewayAuthSecret = Read-Env 'GATEWAY_AUTH_SECRET'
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
    DATABASE_URL = "postgresql+psycopg://notebuddy_business:$businessPassword@127.0.0.1:5433/notebuddy_business"
    GATEWAY_AUTH_DATABASE_URL = "postgresql://notebuddy_auth:$authPassword@127.0.0.1:5433/notebuddy_auth"
    NOTEBOOK_TEST_DATABASE_URL = "postgresql+psycopg://notebuddy_business:$businessPassword@127.0.0.1:5433/notebuddy_business_test"
    GATEWAY_AUTH_TEST_DATABASE_URL = "postgresql://notebuddy_auth:$authPassword@127.0.0.1:5433/notebuddy_auth_test"
    NOTEBUDDY_PG_ADMIN_URL = "postgresql://notebuddy_admin:$adminPassword@127.0.0.1:5433/postgres"
}
$lines = [Collections.Generic.List[string]]::new()
$lines.AddRange([string[]](Get-Content -LiteralPath $envFile))
foreach ($key in $entries.Keys) {
    $line = "$key=$($entries[$key])"
    $index = $lines.FindIndex([Predicate[string]]{ param($existing) $existing.StartsWith("$key=") })
    if ($index -ge 0) { $lines[$index] = $line } else { $lines.Add($line) }
}
[IO.File]::WriteAllLines($envFile, $lines, [Text.UTF8Encoding]::new($false))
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
$serverStatus = & $pgCtl -D $data status 2>$null
if ($LASTEXITCODE -ne 0) {
    if ($Check) { throw 'The project PostgreSQL cluster is not running.' }
    & $pgCtl -D $data -l (Join-Path $runtime 'postgres.log') -o '-h 127.0.0.1 -p 5433' -w start
    if ($LASTEXITCODE -ne 0) { throw 'Could not start the project PostgreSQL cluster.' }
}
$env:PGPASSWORD = $adminPassword
$env:PGCONNECT_TIMEOUT = '5'
$sql = @"
DO `$`$ BEGIN
  ALTER ROLE notebuddy_admin PASSWORD '$adminPassword';
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='notebuddy_business') THEN CREATE ROLE notebuddy_business LOGIN PASSWORD '$businessPassword'; ELSE ALTER ROLE notebuddy_business PASSWORD '$businessPassword'; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='notebuddy_auth') THEN CREATE ROLE notebuddy_auth LOGIN PASSWORD '$authPassword'; ELSE ALTER ROLE notebuddy_auth PASSWORD '$authPassword'; END IF;
END `$`$;
SELECT 'CREATE DATABASE notebuddy_business OWNER notebuddy_business' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname='notebuddy_business')\gexec
SELECT 'CREATE DATABASE notebuddy_business_test OWNER notebuddy_business' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname='notebuddy_business_test')\gexec
SELECT 'CREATE DATABASE notebuddy_auth OWNER notebuddy_auth' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname='notebuddy_auth')\gexec
SELECT 'CREATE DATABASE notebuddy_auth_test OWNER notebuddy_auth' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname='notebuddy_auth_test')\gexec
"@
$sqlPath = Join-Path $runtime 'provision.tmp.sql'
[IO.File]::WriteAllText($sqlPath, $sql, [Text.UTF8Encoding]::new($false))
& $psql -X -w -v ON_ERROR_STOP=1 -h 127.0.0.1 -p 5433 -U notebuddy_admin -d postgres -f $sqlPath
 $psqlExit = $LASTEXITCODE
Remove-Item Env:\PGPASSWORD
Remove-Item Env:\PGCONNECT_TIMEOUT
Remove-Item -LiteralPath $sqlPath -Force -ErrorAction SilentlyContinue
if ($psqlExit -ne 0) { throw 'Could not provision isolated NoteBuddy databases.' }
Write-Host 'Project PostgreSQL is ready on 127.0.0.1:5433; DSNs were written to the ignored .env file.'
