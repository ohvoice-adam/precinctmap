# CI-style gate: every Python and web check must pass. Run from anywhere:
#   powershell -ExecutionPolicy Bypass -File scripts\check.ps1     (Windows PowerShell 5.1 or pwsh 7)
# Mirrors scripts/check.sh step for step.
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true  # PowerShell 7.3+; 5.1 ignores it
$env:COREPACK_ENABLE_DOWNLOAD_PROMPT = '0'

function Invoke-Checked {
    # Run a native command and stop on a non-zero exit code (works on 5.1 and 7).
    $exe, $rest = $args
    & $exe @rest
    if ($LASTEXITCODE -ne 0) {
        throw "'$exe $($rest -join ' ')' failed with exit code $LASTEXITCODE"
    }
}

$repoRoot = Split-Path -Parent $PSScriptRoot

# Windows ARM64: pyogrio/shapely ship win_amd64 wheels only, so use x86_64 Python under Prism
# emulation unless the caller or setup.ps1 (.python-version) already chose an interpreter.
$osArch = try {
    [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString()
}
catch {
    if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
}
$isArm = ($osArch -match 'Arm') -or ($env:PROCESSOR_ARCHITEW6432 -match 'Arm') -or
    ($env:PROCESSOR_ARCHITECTURE -match 'Arm')
if ($isArm -and -not $env:UV_PYTHON -and -not (Test-Path (Join-Path $repoRoot '.python-version'))) {
    $env:UV_PYTHON = 'cpython-3.12-windows-x86_64-none'
    Write-Host "Windows ARM64: using x86_64 Python ($env:UV_PYTHON) under Prism emulation"
}

Push-Location $repoRoot
try {
    Write-Host '== python: ruff'
    Invoke-Checked uv run ruff check .
    Invoke-Checked uv run ruff format --check .
    Write-Host '== python: file/function size'
    Invoke-Checked uv run python scripts/check_sizes.py
    Write-Host '== python: mypy'
    Invoke-Checked uv run mypy
    Write-Host '== python: pytest'
    Invoke-Checked uv run pytest -m 'not bq' -q

    Push-Location (Join-Path $repoRoot 'app/web')
    try {
        Write-Host '== web: install'
        Invoke-Checked corepack pnpm install --frozen-lockfile --silent
        Write-Host '== web: tsc'
        Invoke-Checked corepack pnpm typecheck
        Write-Host '== web: eslint'
        Invoke-Checked corepack pnpm lint
        Write-Host '== web: vitest'
        Invoke-Checked corepack pnpm test
        Write-Host '== web: build'
        Invoke-Checked corepack pnpm build | Out-Null
    }
    finally {
        Pop-Location
    }

    Write-Host 'All checks passed.'
}
finally {
    Pop-Location
}
