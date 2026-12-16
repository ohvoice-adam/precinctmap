<#
.SYNOPSIS
    Stop and remove the PrecinctMap Windows service (NSSM). Data and code are left alone.

.EXAMPLE
    scripts\windows\uninstall-service.ps1
#>
[CmdletBinding()]
param(
    [string]$ServiceName = 'PrecinctMap',
    [string]$NssmPath = ''
)

$ErrorActionPreference = 'Stop'

$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object Security.Principal.WindowsPrincipal($identity)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Removing a service needs administrator rights. Open PowerShell with "Run as administrator" and re-run this script.'
}

if (-not (Get-Service -Name $ServiceName -ErrorAction SilentlyContinue)) {
    Write-Host "Service $ServiceName is not installed. Nothing to do."
    return
}

if (-not $NssmPath) {
    $found = Get-Command nssm -ErrorAction SilentlyContinue
    if (-not $found) {
        throw 'nssm.exe was not found on PATH. Install it with: winget install NSSM.NSSM, or pass -NssmPath.'
    }
    $NssmPath = $found.Source
}

$service = Get-Service -Name $ServiceName
if ($service.Status -ne 'Stopped') {
    Write-Host "Stopping $ServiceName"
    Stop-Service -Name $ServiceName -Force
    $service.WaitForStatus('Stopped', [TimeSpan]::FromSeconds(60))
}

& $NssmPath remove $ServiceName confirm | Out-Null
if ($LASTEXITCODE -ne 0) { throw "nssm remove failed with exit code $LASTEXITCODE" }
Write-Host "Service $ServiceName removed. data\ and the code were not touched." -ForegroundColor Green
