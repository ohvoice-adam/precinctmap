<#
.SYNOPSIS
    First-time setup of PrecinctMap on native Windows x64 or ARM64 (no Docker, no WSL).

.DESCRIPTION
    Checks the machine, prepares .env and the data folders, installs the Python environment
    and the DuckDB spatial extension, and builds the web client. Safe to run again.
    Afterwards: load data, then install the service (the next steps are printed at the end).

    Windows on ARM64 (Snapdragon) runs x86_64 Python 3.12 (cpython-3.12-windows-x86_64-none)
    under Windows 11's Prism emulation, because pyogrio and shapely ship win_amd64 wheels only.
    Node and pnpm run natively on ARM64. The pin is written to .python-version (gitignored).

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File scripts\windows\setup.ps1
#>
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$env:COREPACK_ENABLE_DOWNLOAD_PROMPT = '0'

$RepoRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)

function Write-Step([string]$Message) { Write-Host "==> $Message" -ForegroundColor Cyan }

function Invoke-Checked {
    $exe, $rest = $args
    & $exe @rest
    if ($LASTEXITCODE -ne 0) {
        throw "'$exe $($rest -join ' ')' failed with exit code $LASTEXITCODE"
    }
}

function Get-OSArch {
    try {
        return [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString()
    }
    catch {
        if ($env:PROCESSOR_ARCHITEW6432) { return $env:PROCESSOR_ARCHITEW6432 }
        return $env:PROCESSOR_ARCHITECTURE
    }
}

function Test-Prerequisites {
    $missing = @()
    if (-not (Get-Command uv -ErrorAction SilentlyContinue)) {
        $missing += 'uv:        winget install astral-sh.uv'
    }
    $node = Get-Command node -ErrorAction SilentlyContinue
    if (-not $node) {
        $missing += 'Node.js:   winget install OpenJS.NodeJS.LTS   (version 22 or newer)'
    }
    else {
        $major = [int](((& node --version) -replace '^v', '').Split('.')[0])
        if ($major -lt 22) {
            $missing += "Node.js:   found v$major, need 22 or newer: winget upgrade OpenJS.NodeJS.LTS"
        }
    }
    if ($node -and -not (Get-Command corepack -ErrorAction SilentlyContinue)) {
        $missing += 'corepack:  corepack enable   (ships with Node.js; try an elevated prompt)'
    }
    if ($missing.Count -gt 0) {
        throw ("Missing prerequisites. Install, then open a new terminal and re-run:`n  " +
            ($missing -join "`n  "))
    }
}

function Read-EnvLines([string]$Path) {
    if (Test-Path $Path) { return @(Get-Content -Path $Path -Encoding UTF8) }
    return @()
}

function Get-EnvValue([string]$Path, [string]$Name) {
    foreach ($line in (Read-EnvLines $Path)) {
        if ($line -match "^\s*$([regex]::Escape($Name))\s*=\s*(.*?)\s*$") {
            return $Matches[1].Trim('"', "'")
        }
    }
    return ''
}

function Set-EnvDefault([string]$Path, [string]$Name, [string]$Value) {
    # Keep an existing non-empty setting; otherwise uncomment or append Name=Value.
    $lines = [System.Collections.Generic.List[string]]@(Read-EnvLines $Path)
    $key = [regex]::Escape($Name)
    $active = -1
    $commented = -1
    for ($i = 0; $i -lt $lines.Count; $i++) {
        if ($active -lt 0 -and $lines[$i] -match "^\s*$key\s*=") { $active = $i }
        elseif ($commented -lt 0 -and $lines[$i] -match "^\s*#\s*$key\s*=") { $commented = $i }
    }
    if ($active -ge 0 -and (Get-EnvValue $Path $Name) -ne '') { return }
    if ($active -ge 0) { $lines[$active] = "$Name=$Value" }
    elseif ($commented -ge 0) { $lines[$commented] = "$Name=$Value" }
    else { $lines.Add("$Name=$Value") }
    $utf8 = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllLines($Path, $lines.ToArray(), $utf8)
}

Set-Location $RepoRoot

Write-Step 'Checking prerequisites'
Test-Prerequisites

Write-Step 'Preparing .env'
$envFile = Join-Path $RepoRoot '.env'
if (-not (Test-Path $envFile)) {
    Copy-Item (Join-Path $RepoRoot '.env.example') $envFile
    Write-Host 'Created .env from .env.example'
}
Set-EnvDefault $envFile 'PRECINCTMAP_STATIC_DIR' 'app/web/dist'
Set-EnvDefault $envFile 'PRECINCTMAP_DUCKDB_EXT_DIR' 'data/duckdb_ext'
if ((Get-EnvValue $envFile 'PRECINCTMAP_ADMIN_PASSWORD') -in @('', 'changeme')) {
    Write-Warning 'PRECINCTMAP_ADMIN_PASSWORD in .env is still a placeholder. Set a long random password; /admin stays locked until you do.'
}

Write-Step 'Creating data folders'
New-Item -ItemType Directory -Force -Path (Join-Path $RepoRoot 'data\duckdb_ext') | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $RepoRoot 'data\logs') | Out-Null

$arch = Get-OSArch
if ($arch -match 'Arm') {
    Write-Step 'Windows ARM64 detected'
    Write-Host ('Using x86_64 Python 3.12 (cpython-3.12-windows-x86_64-none) under Windows Prism ' +
        'emulation: pyogrio and shapely ship win_amd64 wheels only. Node and pnpm run natively on ARM64.')
    Invoke-Checked uv python pin cpython-3.12-windows-x86_64-none
    $venvPy = Join-Path $RepoRoot '.venv\Scripts\python.exe'
    if (Test-Path $venvPy) {
        $machine = try {
            ((& $venvPy -c "import platform; print(platform.machine())" 2>$null) -join '').Trim()
        }
        catch {
            ''
        }
        if ($machine -ne 'AMD64') {
            Write-Host "Removing the existing .venv ($machine); uv will create an x64 one."
            Remove-Item -Recurse -Force (Join-Path $RepoRoot '.venv')
        }
    }
}

Write-Step 'Installing the Python environment (uv sync)'
Invoke-Checked uv sync --frozen --no-dev

Write-Step 'Installing the DuckDB spatial extension (needs internet once)'
$env:PRECINCTMAP_DUCKDB_EXT_DIR = (Join-Path $RepoRoot 'data\duckdb_ext').Replace('\', '/')
$py = "import os, duckdb; c = duckdb.connect(); c.execute('SET extension_directory = ' + repr(os.environ['PRECINCTMAP_DUCKDB_EXT_DIR'])); c.execute('INSTALL spatial'); c.execute('LOAD spatial'); print('spatial extension ready')"
Invoke-Checked uv run --frozen --no-dev python -c $py
Remove-Item Env:\PRECINCTMAP_DUCKDB_EXT_DIR

Write-Step 'Building the web client'
$org = Get-EnvValue $envFile 'VITE_ORG_NAME'
if ($org) { $env:VITE_ORG_NAME = $org }
Push-Location (Join-Path $RepoRoot 'app\web')
try {
    Invoke-Checked corepack pnpm install --frozen-lockfile
    Invoke-Checked corepack pnpm build
}
finally {
    Pop-Location
}

Write-Host ''
Write-Host 'Setup complete. Next:' -ForegroundColor Green
Write-Host '  1. Load data (downloads the latest release, asks before replacing anything):'
Write-Host '       uv run --no-project python scripts/update_data.py'
Write-Host '  2. Install the Windows service (elevated PowerShell; needs NSSM: winget install NSSM.NSSM):'
Write-Host '       scripts\windows\install-service.ps1 -Start'
Write-Host '  3. Open http://127.0.0.1:8000 (host and port come from .env).'
Write-Host '     Before sharing it, put HTTPS in front: scripts\windows\Caddyfile.example'
