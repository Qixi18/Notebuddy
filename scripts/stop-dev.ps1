[CmdletBinding()]
param([switch] $Check)
$ErrorActionPreference = 'Stop'

function ConvertTo-HexString([byte[]] $Bytes) {
    return [BitConverter]::ToString($Bytes).Replace('-', '')
}

function Get-NoteBuddyServiceProcessIds {
    param([object[]] $Processes, [string] $Repo)
    $prefix = [IO.Path]::GetFullPath($Repo).TrimEnd('\') + '\'
    $webPrefix = $prefix + 'apps\web\node_modules\'
    $gatewayRepoMarker = '--notebuddy-repo=' + (ConvertTo-HexString ([Text.Encoding]::UTF8.GetBytes([IO.Path]::GetFullPath($Repo))))
    $owned = New-Object 'Collections.Generic.HashSet[int]'
    foreach ($process in $Processes) {
        $executable = [string] $process.ExecutablePath
        $command = [string] $process.CommandLine
        $backend = $process.Name -eq 'python.exe' -and
            $executable.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase) -and
            $command -match '(?:^|\s)-m\s+(?:uvicorn\s+app\.main:app(?:\s|$)|app\.workers\.runner(?:\s|$))'
        $frontend = $process.Name -eq 'node.exe' -and
            $command.IndexOf($webPrefix, [StringComparison]::OrdinalIgnoreCase) -ge 0 -and
            $command -match '[\\/]vite[\\/]bin[\\/]vite\.js'
        $gateway = $process.Name -eq 'node.exe' -and
            $command.IndexOf($gatewayRepoMarker, [StringComparison]::OrdinalIgnoreCase) -ge 0 -and
            $command -match '[\\/]?dist[\\/]main\.js'
        if ($backend -or $frontend -or $gateway) { [void] $owned.Add([int] $process.ProcessId) }
    }
    do {
        $changed = $false
        foreach ($process in $Processes) {
            if ($owned.Contains([int] $process.ParentProcessId) -and $owned.Add([int] $process.ProcessId)) {
                $changed = $true
            }
        }
    } while ($changed)
    return @($owned)
}

# Dot-sourcing exposes the pure selector for isolated tests, without inspecting
# or stopping any live process.
if ($MyInvocation.InvocationName -eq '.') { return }
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$stateDir = Join-Path $repo 'data\logs\local-dev'
$stateFile = Join-Path $stateDir 'processes.json'
$records = @()
if (Test-Path -LiteralPath $stateFile) {
    $records = @(Get-Content -LiteralPath $stateFile | Where-Object { $_.Trim() } | ForEach-Object { $_ | ConvertFrom-Json })
}
$allProcesses = @(Get-CimInstance Win32_Process)
$ids = @()
foreach ($record in $records) {
    $process = $allProcesses | Where-Object { $_.ProcessId -eq [int]$record.Pid } | Select-Object -First 1
    if (-not $process) { continue }
    $created = [datetime]::Parse([string]$record.Created, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::RoundtripKind)
    if ([Math]::Abs(($process.CreationDate - $created).TotalSeconds) -ge 60) { continue }
    $ids += [int]$record.Pid
}
$ids = @($ids | Select-Object -Unique)
$stopIds = New-Object 'Collections.Generic.HashSet[int]'
$depths = @{}
foreach ($rootId in $ids) {
    [void]$stopIds.Add([int]$rootId)
    $depths[[int]$rootId] = 0
}
$frontier = @($ids)
while ($frontier.Count -gt 0) {
    $next = @()
    foreach ($parentId in $frontier) {
        foreach ($process in $allProcesses) {
            $childId = [int]$process.ProcessId
            if ([int]$process.ParentProcessId -eq [int]$parentId -and $stopIds.Add($childId)) {
                $depths[$childId] = $depths[[int]$parentId] + 1
                $next += $childId
            }
        }
    }
    $frontier = $next
}
$ids = @($stopIds | Sort-Object { $depths[[int]$_] })
if ($Check) {
    Write-Host "NoteBuddy service process IDs: $($ids -join ', ')"
    exit 0
}
if ($ids.Count) {
    foreach ($processId in $ids) {
        Stop-Process -Id $processId -Force -ErrorAction SilentlyContinue
        Write-Host "已停止 NoteBuddy 服务进程 PID $processId"
    }
} else {
    Write-Host 'No recorded NoteBuddy processes are running.'
}
Start-Sleep -Milliseconds 500
foreach ($processId in $ids) {
    if (Get-CimInstance Win32_Process -Filter "ProcessId=$processId" -ErrorAction SilentlyContinue) {
        Write-Warning "Process PID $processId is still running; retained startup record for retry."
        exit 1
    }
}
foreach ($record in $records) {
    $root = Get-CimInstance Win32_Process -Filter "ProcessId=$($record.Pid)" -ErrorAction SilentlyContinue
    if (-not $root) { continue }
    $created = [datetime]::Parse([string]$record.Created, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::RoundtripKind)
    if ([Math]::Abs(($root.CreationDate - $created).TotalSeconds) -lt 60) {
        Write-Warning "Process $($record.Name) PID $($record.Pid) is still running; retained startup record for retry."
        exit 1
    }
}
if (Test-Path -LiteralPath $stateFile) { Remove-Item -LiteralPath $stateFile -Force }
