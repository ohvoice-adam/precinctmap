<#
.SYNOPSIS
    Install (or reconfigure) PrecinctMap as a Windows service with NSSM.

.DESCRIPTION
    Runs `.venv\Scripts\precinctmap.exe serve` from the install folder, so .env and the
    app resolve the way they do from a terminal. Starts at boot, restarts on failure, and
    rotates its logs in data\logs. Run setup.ps1 first. Needs an elevated PowerShell.

.PARAMETER ServiceName
    Windows service name. update_data.py stops and starts it by this name (--service).

.PARAMETER InstallDir
    Repository folder. Defaults to the one this script lives in.

.PARAMETER NssmPath
    Path to nssm.exe. Default: found on PATH (winget install NSSM.NSSM).

.PARAMETER Start
    Start the service when it is installed.

.EXAMPLE
    scripts\windows\install-service.ps1 -Start
#>
[CmdletBinding()]
param(
    [string]$ServiceName = 'PrecinctMap',
    [string]$InstallDir = '',
    [string]$NssmPath = '',
    [switch]$Start
)

$ErrorActionPreference = 'Stop'

function Test-Administrator {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = New-Object Security.Principal.WindowsPrincipal($identity)
    return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

if (-not (Test-Administrator)) {
    throw 'Installing a service needs administrator rights. Open PowerShell with "Run as administrator" and re-run this script.'
}

if (-not $InstallDir) { $InstallDir = Split-Path -Parent (Split-Path -Parent $PSScriptRoot) }
$InstallDir = (Resolve-Path $InstallDir).Path

if (-not $NssmPath) {
    $found = Get-Command nssm -ErrorAction SilentlyContinue
    if (-not $found) {
        throw 'nssm.exe was not found on PATH. Install it with: winget install NSSM.NSSM (then open a new terminal), or pass -NssmPath.'
    }
    $NssmPath = $found.Source
}
if (-not (Test-Path $NssmPath)) { throw "nssm.exe not found at $NssmPath" }

$exe = Join-Path $InstallDir '.venv\Scripts\precinctmap.exe'
if (-not (Test-Path $exe)) {
    $hint = 'Run scripts\windows\setup.ps1 first'
    if (Get-Command uv -ErrorAction SilentlyContinue) { $hint = "Run 'uv sync --frozen --no-dev' in $InstallDir (or scripts\windows\setup.ps1) first" }
    throw "$exe does not exist. $hint."
}

$logDir = Join-Path $InstallDir 'data\logs'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null

function Invoke-Nssm {
    # nssm prints UTF-16; hide it and rely on the exit code.
    & $NssmPath @args | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "nssm $($args -join ' ') failed with exit code $LASTEXITCODE" }
}

if (Get-Service -Name $ServiceName -ErrorAction SilentlyContinue) {
    Write-Host "Service $ServiceName already exists; updating its settings."
    Invoke-Nssm set $ServiceName Application $exe
    Invoke-Nssm set $ServiceName AppParameters 'serve'
}
else {
    Write-Host "Installing service $ServiceName"
    Invoke-Nssm install $ServiceName $exe 'serve'
}

# AppDirectory matters: the app imports app.api.main and reads .env relative to it.
Invoke-Nssm set $ServiceName AppDirectory $InstallDir
Invoke-Nssm set $ServiceName AppEnvironmentExtra 'PYTHONUTF8=1'
Invoke-Nssm set $ServiceName DisplayName 'PrecinctMap election results map'
Invoke-Nssm set $ServiceName Description 'PrecinctMap API and web client (precinctmap serve).'
Invoke-Nssm set $ServiceName Start SERVICE_AUTO_START

# Logs, rotated at 10 MB (also while running).
Invoke-Nssm set $ServiceName AppStdout (Join-Path $logDir 'precinctmap-stdout.log')
Invoke-Nssm set $ServiceName AppStderr (Join-Path $logDir 'precinctmap-stderr.log')
Invoke-Nssm set $ServiceName AppRotateFiles 1
Invoke-Nssm set $ServiceName AppRotateOnline 1
Invoke-Nssm set $ServiceName AppRotateBytes 10485760

# Restart on any exit, after 5 s.
Invoke-Nssm set $ServiceName AppExit Default Restart
Invoke-Nssm set $ServiceName AppRestartDelay 5000

# Graceful stop: Ctrl-C to the console first (lets DuckDB close the store cleanly), 5 s grace.
Invoke-Nssm set $ServiceName AppStopMethodSkip 0
Invoke-Nssm set $ServiceName AppStopMethodConsole 5000

Write-Host "Service $ServiceName is installed (starts at boot)." -ForegroundColor Green
if ($Start) {
    Start-Service -Name $ServiceName
    Write-Host "Started. Logs: $logDir"
}
else {
    Write-Host "Start it with: Start-Service $ServiceName    (logs: $logDir)"
}
