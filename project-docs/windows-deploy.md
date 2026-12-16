# Deploying on Windows

Production deployment of PrecinctMap on Windows, end to end: install, data, service, HTTPS, upgrades, backups, offline hosts and troubleshooting. See the README's "For the administrator" for what the app does; this page covers what differs on Windows. Everything below the app (DuckDB store, `data\` layout, admin login, one-writer rule) is the same as on Linux.

## Contents

1. [Overview and deployment options](#1-overview-and-deployment-options)
2. [Architecture and install layout](#2-architecture-and-install-layout)
3. [Prerequisites](#3-prerequisites)
4. [First-time deployment](#4-first-time-deployment)
5. [Loading, updating and building data](#5-loading-updating-and-building-data)
6. [Upgrading application code](#6-upgrading-application-code)
7. [Service management, logging and security](#7-service-management-logging-and-security)
8. [Networking, firewall and HTTPS with Caddy](#8-networking-firewall-and-https-with-caddy)
9. [Backups, rollback and disaster recovery](#9-backups-rollback-and-disaster-recovery)
10. [Offline and air-gapped deployment](#10-offline-and-air-gapped-deployment)
11. [Alternative: Docker Desktop + WSL2](#11-alternative-docker-desktop--wsl2)
12. [Troubleshooting](#12-troubleshooting)

Commands are PowerShell. Run them from the install folder (`C:\precinctmap` in this guide) unless a step says otherwise. "Elevated" means "Run as administrator".

## 1. Overview and deployment options

| Host | Path | Notes |
| --- | --- | --- |
| Windows 10/11 or Windows Server, **x64** | Native: Python, Node and a Windows Service | No Docker. CI runs the full check gate on `windows-latest`, which is a Windows Server image |
| Windows 11 **ARM64** (Snapdragon laptops) | Native, the same scripts: x86_64 Python 3.12 under Windows 11's built-in Prism emulation, native ARM64 Node 22 and pnpm | `pyogrio` and `shapely` publish `win_amd64` wheels only; `setup.ps1` does the pinning. Windows 10 on ARM is not supported natively |
| Any host where you prefer containers | Docker Desktop + WSL2 ([section 11](#11-alternative-docker-desktop--wsl2)) | Optional; the Linux path run inside WSL2 |

Native is the recommended path for an unattended server: the service starts at boot with no sign-in, and the stack has no Docker or WSL2 dependency. The native path is what sections 2 to 10 describe.

## 2. Architecture and install layout

One process: `precinctmap serve` (Uvicorn) serves the API and the built web client from `app\web\dist` (`PRECINCTMAP_STATIC_DIR`). The DuckDB store and everything else live in `data\`. On a server it runs as a Windows Service managed by NSSM; HTTPS comes from a reverse proxy (Caddy) in front of it, which also runs as a service.

```text
browser ──HTTPS :443──> Caddy (service "Caddy")
                          └─HTTP──> 127.0.0.1:8000  precinctmap serve (service "PrecinctMap")
                                      ├─ /api, /admin ─ FastAPI
                                      ├─ / ─ app\web\dist (built client)
                                      └─ data\precinctmap.duckdb (one read-write process)
```

```text
C:\precinctmap\
  .env                       settings and the admin password (gitignored)
  .python-version            ARM64 only: x86_64 Python pin (gitignored)
  .venv\                     Python environment; the service runs .venv\Scripts\precinctmap.exe
  app\web\dist\              built web client
  config\boundaries.toml     boundary registry (in git)
  scripts\windows\           setup.ps1, install-service.ps1, uninstall-service.ps1, Caddyfile.example
  data\                      gitignored
    precinctmap.duckdb       the store (+ .wal while open)
    raw\  staging\  boundaries\  samples\  uploads\
    duckdb_ext\              local copy of the DuckDB spatial extension
    logs\                    service logs (NSSM, rotated)
    backups\                 stores replaced by update_data.py
    releases\                downloaded data releases
```

**Windows 11 ARM64 runs x86_64 Python.** `pyogrio` and `shapely` ship official PyPI wheels for `win_amd64` only, with no `win_arm64` build. On ARM64, `setup.ps1` therefore pins uv's x86_64 build, `cpython-3.12-windows-x86_64-none`, in `.python-version` (gitignored, so it stays a per-machine choice). `uv sync` and `uv run` then install the official `win_amd64` wheels, which run under Prism. No third-party wheel index and no GDAL build is needed. Node 22 and pnpm run natively on ARM64, so only the Python side is emulated. `scripts\check.ps1` and `scripts\update_data.py` set `UV_PYTHON` to the same interpreter when neither `.python-version` nor `UV_PYTHON` exists. Windows 10 on ARM has no x64 emulation for 64-bit code; use Windows 11, or the Docker path.

### Choosing an install directory

Use a short path that no sync client touches: **`C:\precinctmap`**.

- **Not under OneDrive, Dropbox, Google Drive or any synced folder.** That includes `Desktop` and `Documents` on machines where OneDrive redirects them. Sync clients open and lock files in the background, and DuckDB's one writer fails with file-lock errors on `precinctmap.duckdb` and its `.wal`.
- **Not under `C:\Program Files`** (spaces, and a normal user can't write there) or a user profile if a service account will run it.
- **Not deep.** Some boundaries are read from inside zip files (`zip://` paths), and a path past Windows' 260-character limit breaks them. A short root leaves room for the zip's inner paths.
- Keep it on a local disk with space for the store, a backup (about 1 GB each) and release archives.

The rest of this page assumes `C:\precinctmap`.

## 3. Prerequisites

Native Windows, x64 or ARM64. You need Git, uv, Node 22 LTS and NSSM. The GitHub CLI (`gh`) and Caddy are optional.

### Windows 10/11 with winget

Install from a normal PowerShell, then open a **new** terminal so `PATH` refreshes:

```powershell
winget install Git.Git
winget install astral-sh.uv
winget install OpenJS.NodeJS.LTS     # Node 22 LTS
winget install NSSM.NSSM             # only for running as a service
winget install GitHub.cli            # optional: update_data.py uses it to download releases
winget install CaddyServer.Caddy     # optional: HTTPS reverse proxy
winget install Microsoft.PowerShell  # optional: PowerShell 7 (pwsh)
```

On ARM64 the same packages install native ARM64 Node, Git and uv; no extra flags. uv fetches the x86_64 Python itself when `setup.ps1` pins it.

### Windows Server (no `winget`)

`winget` is not on Windows Server 2022. Install each tool directly, from an elevated PowerShell:

1. **Git for Windows:** download the installer from <https://git-scm.com/download/win> (x64 or ARM64) and run it with the defaults.
2. **uv:**

   ```powershell
   irm https://astral.sh/uv/install.ps1 | iex
   ```

   This installs `uv.exe` to `%USERPROFILE%\.local\bin` and adds it to the user `PATH`. Open a new terminal afterwards.
3. **Node 22 LTS:** download the `.msi` for your architecture (x64 or ARM64) from <https://nodejs.org/en/download> and run it. Corepack ships with it.
4. **NSSM:** download the zip from <https://nssm.cc/download>, and put the 64-bit `nssm.exe` somewhere permanent:

   ```powershell
   Invoke-WebRequest https://nssm.cc/release/nssm-2.24.zip -OutFile "$env:TEMP\nssm.zip"
   Expand-Archive "$env:TEMP\nssm.zip" -DestinationPath "$env:TEMP\nssm"
   New-Item -ItemType Directory -Force C:\nssm | Out-Null
   Copy-Item "$env:TEMP\nssm\nssm-2.24\win64\nssm.exe" C:\nssm\
   ```

   (On Windows 11 ARM64 the x64 `nssm.exe` runs under emulation.)
5. **Caddy (optional, for HTTPS):** a single binary from Caddy's download endpoint (use `arch=arm64` on ARM64):

   ```powershell
   New-Item -ItemType Directory -Force C:\caddy | Out-Null
   Invoke-WebRequest "https://caddyserver.com/api/download?os=windows&arch=amd64" -OutFile C:\caddy\caddy.exe
   ```

   Or take `caddy_<version>_windows_amd64.zip` from <https://github.com/caddyserver/caddy/releases>.
6. **GitHub CLI (optional):** the MSI from <https://cli.github.com>. Needed for private repositories (`gh auth login`); public releases download over plain HTTPS without it.
7. **Put the folders on the machine `PATH`**, then open a new terminal (alternatively pass `-NssmPath C:\nssm\nssm.exe` to the service scripts and use full paths):

   ```powershell
   $machine = [Environment]::GetEnvironmentVariable('Path', 'Machine')
   [Environment]::SetEnvironmentVariable('Path', "$machine;C:\nssm;C:\caddy", 'Machine')
   ```

Check everything:

```powershell
git --version; uv --version; node --version; corepack --version; nssm version
```

### Corepack

pnpm is pinned in `package.json` and run through corepack (`corepack pnpm ...`, which is how the scripts call it). Enable corepack once, from an **elevated** PowerShell (it writes shims into the Node install folder):

```powershell
corepack enable
```

If you can't elevate, point it at a writable folder that is on `PATH`:

```powershell
New-Item -ItemType Directory -Force "$env:USERPROFILE\bin" | Out-Null
corepack enable --install-directory "$env:USERPROFILE\bin"
```

(Add `%USERPROFILE%\bin` to your user `PATH` if it isn't there.) Use Node 22 LTS: newer Node works, but the Docker image and CI use 22.

### PowerShell and the execution policy

The scripts work on Windows PowerShell 5.1 (inbox on every Windows) and PowerShell 7 (`pwsh`); CI tests on PowerShell 7. Windows client editions default to the `Restricted` policy, which refuses `.ps1` files ("running scripts is disabled on this system"). Either run a script with a one-off bypass:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\windows\setup.ps1   # Windows PowerShell 5.1
pwsh -File scripts\windows\setup.ps1                                  # PowerShell 7
```

or allow local scripts for your account once:

```powershell
Set-ExecutionPolicy RemoteSigned -Scope CurrentUser
```

Windows Server already defaults to `RemoteSigned`. If you downloaded the repository as a zip instead of cloning it, run `Get-ChildItem -Recurse C:\precinctmap | Unblock-File` so Windows doesn't treat the scripts as downloaded from the internet. This guide writes `pwsh -File ...`; substitute the `powershell -ExecutionPolicy Bypass -File ...` form if you don't have PowerShell 7.

## 4. First-time deployment

### Step 1: clone

```powershell
cd C:\
git clone https://github.com/ohvoice-adam/precinctmap.git
cd precinctmap
```

`.gitattributes` forces LF line endings, whatever `core.autocrlf` says.

### Step 2: run `setup.ps1`

```powershell
pwsh -File scripts\windows\setup.ps1
```

It works on x64 and ARM64, and is safe to run again. It does, in order:

1. Checks that `uv`, Node 22 or newer and `corepack` exist, and stops with install hints if not.
2. Creates `.env` from `.env.example` if it's missing, and sets `PRECINCTMAP_STATIC_DIR=app/web/dist` and `PRECINCTMAP_DUCKDB_EXT_DIR=data/duckdb_ext` (an existing non-empty value is kept). Warns if `PRECINCTMAP_ADMIN_PASSWORD` is empty or still `changeme`.
3. Creates `data\duckdb_ext` and `data\logs`.
4. **ARM64 only:** pins `cpython-3.12-windows-x86_64-none` in `.python-version`, and deletes an existing `.venv` that wasn't built with an AMD64 Python.
5. Runs `uv sync --frozen --no-dev` (runtime dependencies from the lockfile, no dev tools).
6. Installs the DuckDB `spatial` extension into `data\duckdb_ext` (needs internet once).
7. Builds the web client (`corepack pnpm install --frozen-lockfile`, then `corepack pnpm build`), using `VITE_ORG_NAME` from `.env`.

The same thing by hand:

```powershell
Copy-Item .env.example .env
# edit .env: PRECINCTMAP_STATIC_DIR=app/web/dist and PRECINCTMAP_DUCKDB_EXT_DIR=data/duckdb_ext
New-Item -ItemType Directory -Force data\duckdb_ext, data\logs | Out-Null
uv python pin cpython-3.12-windows-x86_64-none   # ARM64 only; skip on x64
uv sync --frozen --no-dev

# pre-install the DuckDB spatial extension into data\duckdb_ext
$env:PRECINCTMAP_DUCKDB_EXT_DIR = "$PWD\data\duckdb_ext".Replace('\', '/')
uv run --frozen --no-dev python -c "import os, duckdb; c = duckdb.connect(); c.execute('SET extension_directory = ' + repr(os.environ['PRECINCTMAP_DUCKDB_EXT_DIR'])); c.execute('INSTALL spatial'); c.execute('LOAD spatial'); print('spatial extension ready')"
Remove-Item Env:\PRECINCTMAP_DUCKDB_EXT_DIR

cd app\web
corepack pnpm install --frozen-lockfile
corepack pnpm build
cd ..\..
```

On ARM64 check the interpreter: `uv run --frozen --no-dev python -c "import platform; print(platform.machine())"` should print `AMD64` (on x64 hosts too).

### Step 3: configure `.env`

Generate a strong admin password and paste it into `.env` as `PRECINCTMAP_ADMIN_PASSWORD=`:

```powershell
$b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); ([Convert]::ToBase64String($b) -replace '[+/=]', '')
```

That prints about 43 letters and digits (no characters that need quoting in `.env`). Save `.env` as plain UTF-8 without a BOM (Notepad on Windows 11 does; in Windows PowerShell 5.1 `Set-Content -Encoding UTF8` adds a BOM, so edit the file in an editor instead).

| Setting | Meaning on Windows |
| --- | --- |
| `PRECINCTMAP_ADMIN_USER` / `PRECINCTMAP_ADMIN_PASSWORD` | HTTP Basic login for `/admin` and `/api/ingest/*`. The password must be 12 characters or more and not a placeholder such as `changeme`, or `/admin` stays locked (the map itself is public and unaffected) |
| `PRECINCTMAP_STATIC_DIR` | `app/web/dist`: where the API finds the built client. Unset, only `/api` works and the root page shows nothing useful. `setup.ps1` sets it |
| `PRECINCTMAP_DUCKDB_EXT_DIR` | `data/duckdb_ext`: a local copy of the `spatial` extension, so the app starts with no internet access. Unset, DuckDB downloads it on first use and the first start fails offline. `setup.ps1` sets it |
| `PRECINCTMAP_HOST` | Default `127.0.0.1`: reachable only from this machine. Keep it with Caddy in front. See [section 8](#8-networking-firewall-and-https-with-caddy) |
| `PRECINCTMAP_PORT` | Default `8000`. The service, `update_data.py`'s health check and the Caddyfile all follow it (edit the Caddyfile by hand) |
| `VITE_ORG_NAME` | Organization name in the map header. Applied at **build time**: rebuild the client after changing it (`update_data.py` does, unless you pass `--skip-web-build`) |
| `PRECINCTMAP_DB_PATH` | Default `data/precinctmap.duckdb`. Backups go to a `backups\` folder beside it. An absolute path works, with forward slashes (`D:/precinctmap/precinctmap.duckdb`) |
| `PRECINCTMAP_DATA_DIR` | Default `data`: `raw\`, `staging\`, `boundaries\`, `samples\`, `uploads\` |
| `PRECINCTMAP_RELEASE_REPO` | Optional `owner/name` that `update_data.py` downloads releases from, instead of the `origin` remote |

Relative paths resolve from the repository root, which is the working directory for the CLI and for the service. Leave `PRECINCTMAP_DB_PATH` and `PRECINCTMAP_DATA_DIR` at their defaults unless you have a reason: release downloads and logs are always under `<repo>\data\`. The Docker-only settings (`PRECINCTMAP_UID`, `PRECINCTMAP_GID`) don't apply.

The service reads `.env` when it starts, so restart it after every change (`Restart-Service PrecinctMap`). `precinctmap serve` never overrides a variable that is already set in the environment, so a machine-level `PRECINCTMAP_*` variable beats `.env`.

Smoke test (foreground; Ctrl+C stops it):

```powershell
uv run --frozen --no-dev precinctmap serve        # http://127.0.0.1:8000
```

Until data is loaded the map says no elections have been loaded yet. Use `--frozen --no-dev` for every `uv run` on a production host: plain `uv run` syncs the dev dependency group (pytest, ruff, mypy) into `.venv` and needs internet to do it.

### Step 4: load the initial data

```powershell
uv run --no-project python scripts/update_data.py --dry-run   # download, verify, describe; changes nothing
uv run --no-project python scripts/update_data.py             # then for real; asks before replacing anything
```

This installs the latest data release from GitHub (the `origin` remote's repository, or `PRECINCTMAP_RELEASE_REPO` / `--repo`). On a fresh host there is no store to back up and no service to stop yet, so it only loads the data (it prints a note that the app was not started). Details and options: [section 5](#5-loading-updating-and-building-data). To build the store from your own source files instead, see [Building from source files](#building-from-source-files-and-routine-cli-commands).

### Step 5: install and start the Windows Service

From an **elevated** PowerShell:

```powershell
pwsh -File scripts\windows\install-service.ps1 -Start
```

`install-service.ps1` registers the app with NSSM: it runs `.venv\Scripts\precinctmap.exe serve` with the repository root as the working directory (so `.env` and the app resolve as they do from a terminal), starts at boot, restarts 5 seconds after any exit, stops gracefully (Ctrl+C first, 5 seconds grace, so DuckDB closes the store cleanly) and rotates its logs at 10 MB. Run `setup.ps1` first. It is safe to run again: an existing service gets its settings updated.

| Parameter | Default | Meaning |
| --- | --- | --- |
| `-ServiceName` | `PrecinctMap` | Windows service name. Pass the same name to `update_data.py --service` and `uninstall-service.ps1 -ServiceName` if you change it |
| `-InstallDir` | The repository the script lives in | Repository folder to run from |
| `-NssmPath` | `nssm.exe` found on `PATH` | Full path to `nssm.exe`, for hosts where it isn't on `PATH` |
| `-Start` | off | Start the service when installed |

```powershell
pwsh -File scripts\windows\install-service.ps1 -InstallDir C:\precinctmap -NssmPath C:\nssm\nssm.exe -Start
```

### Step 6: verify

```powershell
Get-Service PrecinctMap                                   # Status: Running
Invoke-RestMethod http://127.0.0.1:8000/api/health        # status: ok, version: ...
```

Use your `PRECINCTMAP_PORT` if it isn't 8000. `/api/health` answers `ok` only when the store opens, so an unusable `data\` shows up here. Then:

1. Open `http://127.0.0.1:8000` in a browser: the map loads and lists the elections in the release.
2. Open `http://127.0.0.1:8000/admin` and sign in with `PRECINCTMAP_ADMIN_USER` (default `admin`) and your password. (Over plain HTTP this is fine for a local test only; see [section 8](#8-networking-firewall-and-https-with-caddy) before anyone else signs in.)
3. Read the logs: `Get-Content data\logs\precinctmap-stderr.log -Tail 50`. Uvicorn writes its startup and request lines to stderr.

Before sharing the map beyond this machine, set up HTTPS ([section 8](#8-networking-firewall-and-https-with-caddy)).

## 5. Loading, updating and building data

### Updating from published releases: `update_data.py`

`scripts\update_data.py` (Python standard library only; the cross-platform version of `update-data.sh`) downloads a data release into `data\releases\<tag>\` (`latest` when no tag), verifies its sha256, shows what the release contains, then stops the service, builds the checked-out code, moves the current store aside, loads the release and restarts the service, waiting for `/api/health`. In `native` mode (the default on Windows) the build runs after stopping the service (so Windows lets `uv sync` update `.venv`) and runs `uv sync --frozen --no-dev` plus the web client build (`corepack pnpm install --frozen-lockfile`, `corepack pnpm build`). It uses the code you have checked out: it does **not** run `git pull`.

```powershell
uv run --no-project python scripts/update_data.py --dry-run   # download, verify, describe; changes nothing
uv run --no-project python scripts/update_data.py             # latest release, asks before stopping the map
uv run --no-project python scripts/update_data.py --tag data-2026-10-22.2
uv run --no-project python scripts/update_data.py --file C:\path\precinctmap-data.tar.gz --yes
```

| Flag | Meaning |
| --- | --- |
| `--tag T` | A specific release tag (default: the latest release) |
| `--file F` | An archive you already have. Used in place if it is under `data\`, otherwise copied (with its `.sha256`) to `data\releases\local\`. A missing `.sha256` is a note, not an error; the bundle's own per-file checks still run on load |
| `--repo OWNER/NAME` | Download from another GitHub repository (default: `PRECINCTMAP_RELEASE_REPO` in `.env`, else the `origin` remote) |
| `--dry-run` | Download, verify and describe only; nothing is stopped, built or replaced |
| `--yes`, `-y` | No confirmation prompt (for scheduled runs) |
| `--mode {auto,docker,native}` | `auto` picks `native` on Windows (`docker` on Linux/macOS when Docker is running) |
| `--service NAME` | Windows service to stop and start (default `PrecinctMap`) |
| `--no-service` | Don't touch any service (you run `serve` yourself or stop it by hand) |
| `--skip-web-build` | Reuse the existing `app\web\dist`; Node and corepack aren't needed |

It downloads with `gh` if it is installed, otherwise over plain HTTPS (three tries). A private repository needs `gh` and `gh auth login` (as the same Windows account you run the script from).

**Elevation.** Run it from an **elevated** PowerShell whenever the service is installed: stopping and starting a service needs administrator rights, and the script checks this up front (it refuses to start otherwise; `--dry-run` doesn't need it). Without a service, or with `--no-service`, a normal prompt is enough.

**Backups.** Each run moves the previous `precinctmap.duckdb` (and `precinctmap.duckdb.wal`, if present) to `data\backups\precinctmap-<yyyymmdd-hhmmss>.duckdb` (and `.duckdb.wal`), a `backups\` folder beside the store, about 1 GB each. Moving, not copying, keeps it fast and on the same drive. `raw\` and `uploads\` are untouched. Backups are never deleted automatically; see [pruning](#pruning-old-backups). When it finishes it prints how to go back to the previous data.

**Automatic rollback.** If anything fails after the service is stopped (the build, the load, the restart, the health check) or you press Ctrl+C, the script removes the partial new store, puts the backup back and restarts the service if it was running. The release is checked before anything is touched, so a bad download or checksum changes nothing. Loading replaces everything: elections uploaded through `/admin` that aren't in the release are replaced too.

### Building from source files and routine CLI commands

Instead of loading a release, build or extend the store from source files. The store has one read-write process, so stop the service first (adding an election through `/admin` is the one thing that works while it runs). `uv run` here means the production form, which doesn't pull the dev group:

```powershell
Stop-Service PrecinctMap

# 1. Boundaries: copy the files into data\boundaries\ at the paths in config\boundaries.toml, then (about a minute)
uv run --frozen --no-dev precinctmap boundaries load
uv run --frozen --no-dev precinctmap boundaries report

# 2. Election results: stage and review, then commit a reviewed batch
uv run --frozen --no-dev precinctmap ingest data\samples\<file>.xlsx --review
uv run --frozen --no-dev precinctmap ingest --commit <staging_id>

# 3. Property data: voter-file addresses (de-identified), then parcels
uv run --frozen --no-dev precinctmap addresses load data\samples\VOTERFILE.TXT --as-of YYYY-MM-DD --commit
uv run --frozen --no-dev precinctmap parcels review data\samples\Parcel.csv --as-of YYYY-MM-DD
uv run --frozen --no-dev precinctmap parcels commit <prc-id> --replace

# 4. Census (ACS): fetch, review, then commit
uv run --frozen --no-dev precinctmap census fetch --year 2024 --as-of YYYY-MM-DD
uv run --frozen --no-dev precinctmap census load --year 2024 --as-of YYYY-MM-DD
uv run --frozen --no-dev precinctmap census load --year 2024 --as-of YYYY-MM-DD --commit

# Rebuild results and assert reconciliation (also runs after a commit or load)
uv run --frozen --no-dev precinctmap aggregate run
uv run --frozen --no-dev precinctmap aggregate report

Start-Service PrecinctMap
```

Every command and its review step is described in `CLAUDE.md` and the README. For an election whose file name has no year add `--election-date YYYY-MM-DD`; to re-derive an ingested file after a correction add `--reprocess`.

**Publish a release** from the finished store (service stopped; export only from a stopped app, since a copied store can miss its latest writes):

```powershell
Stop-Service PrecinctMap
uv run --frozen --no-dev precinctmap bundle export --out data\dist
Start-Service PrecinctMap
$day = Get-Date -Format yyyy-MM-dd
gh release create "data-$day" data\dist\precinctmap-data.tar.gz data\dist\precinctmap-data.tar.gz.sha256 `
  --title "Data $day" --notes-file data\dist\DATA.md
```

### One writer, strict locks, and Defender

DuckDB allows one read-write process, and Windows enforces it with file locks on `precinctmap.duckdb` and `precinctmap.duckdb.wal`. While the service runs, any CLI command that opens the store fails with "being used by another process" (or "store is open in another process"), and so does copying the file. Stop the service first, as above. Back up `data\` and run `bundle export` only with the service stopped.

**Windows Defender.** Real-time scanning of `data\` can hold files open for a moment and cause transient lock errors during staging and the backup/restore swap. Exclude the folder (elevated PowerShell):

```powershell
Add-MpPreference -ExclusionPath "C:\precinctmap\data"
```

## 6. Upgrading application code

To get new code without replacing the data, run this from an elevated PowerShell (the service must be stopped: Windows won't let `uv sync` replace `.venv\Scripts\precinctmap.exe` while it runs):

```powershell
cd C:\precinctmap
Stop-Service PrecinctMap
git pull                                    # or: git fetch --tags; git checkout <tag>
uv sync --frozen --no-dev
cd app\web
corepack pnpm install --frozen-lockfile
corepack pnpm build
cd ..\..
Start-Service PrecinctMap
Invoke-RestMethod http://127.0.0.1:8000/api/health
```

- The client build reads `VITE_ORG_NAME` from the repository-root `.env` (a variable of the same name in the environment wins), so there is nothing extra to set. Skip the `app\web` steps only if the pull didn't touch `app\web\`.
- New releases may change the store schema; migrations apply when the app first opens the store. For a major upgrade, take a backup first ([section 9](#9-backups-rollback-and-disaster-recovery)).
- On ARM64 the `.python-version` pin is untouched by `git pull`, so `uv sync` keeps using the x86_64 interpreter.
- **When data and code change together**, `update_data.py` does both: it runs the same `uv sync` and web build on the checked-out code as part of the update (`git pull` first, then run it). Use the sequence above only when you want code without a data swap.

## 7. Service management, logging and security

### Everyday commands

```powershell
Start-Service PrecinctMap
Stop-Service PrecinctMap          # Ctrl+C to the process first, 5 s grace, then terminated
Restart-Service PrecinctMap       # needed after editing .env
Get-Service PrecinctMap
```

These need an elevated PowerShell. The default service name is `PrecinctMap`; if you installed another name, use it here and pass it as `update_data.py --service`.

### Logs

NSSM captures the process's output in `data\logs\`: `precinctmap-stdout.log` and `precinctmap-stderr.log`. Uvicorn logs to stderr. Each file is rotated at 10 MB, including while running; rotated files keep a timestamp in their names. NSSM never deletes old rotated files. To read and follow them:

```powershell
Get-ChildItem data\logs
Get-Content data\logs\precinctmap-stderr.log -Tail 50 -Wait     # follow
Get-Content data\logs\*.log -Tail 50 -Wait                       # all log files
```

Prune rotated logs older than 30 days:

```powershell
Get-ChildItem data\logs\*.log | Where-Object LastWriteTime -lt (Get-Date).AddDays(-30) | Remove-Item
```

### Uninstalling

From an elevated PowerShell (stops the service if running, then removes it; `data\` and the code are not touched):

```powershell
pwsh -File scripts\windows\uninstall-service.ps1                          # service PrecinctMap
pwsh -File scripts\windows\uninstall-service.ps1 -ServiceName MyName -NssmPath C:\nssm\nssm.exe
```

### Hardening `.env` and service permissions

`.env` holds `PRECINCTMAP_ADMIN_PASSWORD` in plain text. By default a new file under `C:\precinctmap` inherits the permissions of `C:\`, which let ordinary local users read it. Restrict it to Administrators and SYSTEM (SIDs, so it works on any display language):

```powershell
icacls C:\precinctmap\.env /inheritance:r /grant:r "*S-1-5-32-544:F" "*S-1-5-18:F"
icacls C:\precinctmap\.env      # verify: only BUILTIN\Administrators and NT AUTHORITY\SYSTEM
```

The service runs as **LocalSystem** unless you change it, which can read `.env` after this and needs no further setup. That is acceptable on a single-purpose server that is only reachable through Caddy. On a shared server, or to limit what a compromise of the app can do, run NSSM under a **dedicated service account** with only the rights it needs:

```powershell
$cred = Get-Credential -UserName svc-precinctmap -Message "Choose a password for the service account"
New-LocalUser svc-precinctmap -Password $cred.Password -PasswordNeverExpires -UserMayNotChangePassword -Description "PrecinctMap service"

# read the code, the environment and .env; modify only data\
icacls C:\precinctmap /grant "svc-precinctmap:(OI)(CI)RX" /T
icacls C:\precinctmap\data /grant "svc-precinctmap:(OI)(CI)M"
icacls C:\precinctmap\.env /grant "svc-precinctmap:R"

nssm set PrecinctMap ObjectName ".\svc-precinctmap" $cred.GetNetworkCredential().Password
Restart-Service PrecinctMap
```

Notes:

- `install-service.ps1` never sets the account, so re-running it keeps yours.
- NSSM grants the "Log on as a service" right when you set the account; if the service still fails with a logon error, check it under Local Security Policy → User Rights Assignment.
- **The interpreter must be readable by that account.** `.venv\pyvenv.cfg` (`home =`) points at the Python that uv installed, by default under the installing user's profile (`%APPDATA%\uv\python`), which a service account can't read. Before `setup.ps1`, set a shared location, for example a machine-wide `UV_PYTHON_INSTALL_DIR=C:\uv\python`, and grant the account Read & Execute on it. For an existing install, check `.venv\pyvenv.cfg`, then re-run `uv sync` after setting the variable (delete `.venv` first if uv keeps the old interpreter).
- Give the account `Modify` on `data\` before data exists, with `(OI)(CI)`, so files that `update_data.py` or the CLI create there inherit it. Moved files keep their original ACL, which is why existing files need the `icacls ... data` grant above.
- Keep `.env`'s ACL restricted whichever account you use, and keep the `.env` backup somewhere equally private.

### Alternative: Task Scheduler

Without NSSM, create a task that runs the same executable at startup:

```powershell
$action = New-ScheduledTaskAction -Execute 'C:\precinctmap\.venv\Scripts\precinctmap.exe' -Argument 'serve' -WorkingDirectory 'C:\precinctmap'
$trigger = New-ScheduledTaskTrigger -AtStartup
$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit (New-TimeSpan -Seconds 0)
Register-ScheduledTask -TaskName PrecinctMap -Action $action -Trigger $trigger -Principal $principal -Settings $settings
```

"Start in" (`-WorkingDirectory`) must be the repository root. Tradeoffs: no stdout/stderr capture or log rotation; `Stop-ScheduledTask` terminates the process without a graceful shutdown (DuckDB recovers from its write-ahead log on the next open, but you lose the clean close); a limited restart policy; and `update_data.py` can't stop it, so use `--no-service` and run `Stop-ScheduledTask PrecinctMap` / `Start-ScheduledTask PrecinctMap` yourself around updates. Prefer NSSM.

## 8. Networking, firewall and HTTPS with Caddy

By default the app listens on `127.0.0.1`, reachable only from this machine. Verify with `Get-NetTCPConnection -LocalPort 8000 -State Listen` (the local address should be `127.0.0.1`).

### Option A: private network, no proxy

Set `PRECINCTMAP_HOST` in `.env` to the machine's private address (or `0.0.0.0`), restart the service, and allow the port on private networks only:

```powershell
New-NetFirewallRule -DisplayName "PrecinctMap" -Direction Inbound -Protocol TCP `
  -LocalPort 8000 -Action Allow -Profile Private,Domain
```

Don't use the `Public` profile, and don't open the port to the internet this way. This serves `/admin` over plain HTTP, so the admin password crosses the network in the clear (HTTP Basic). Use it only on a network you trust, or use Option B.

### Option B: HTTPS with Caddy (needed for anything beyond localhost)

`/admin` uses HTTP Basic auth, which sends the password with every request, so it is only safe over HTTPS. Keep `PRECINCTMAP_HOST=127.0.0.1` so only Caddy can reach the app, and leave port 8000 closed to other machines.

**1. Install Caddy** ([section 3](#3-prerequisites)): `winget install CaddyServer.Caddy`, or the `caddy.exe` you downloaded into `C:\caddy`. Find the binary with `(Get-Command caddy).Source`; the commands below assume `C:\caddy\caddy.exe` (copy it there if winget put it elsewhere, so the service path is stable).

**2. Write the Caddyfile.** Copy `scripts\windows\Caddyfile.example` and edit it:

```powershell
New-Item -ItemType Directory -Force C:\caddy\logs, C:\caddy\data | Out-Null
Copy-Item C:\precinctmap\scripts\windows\Caddyfile.example C:\caddy\Caddyfile
notepad C:\caddy\Caddyfile
```

The example has two blocks. For a public or organization domain, set your hostname in the first (Caddy gets and renews a Let's Encrypt certificate; DNS must point at this server and ports 80 and 443 must be reachable from the internet):

```text
map.example.org {
	encode zstd gzip
	reverse_proxy 127.0.0.1:8000
}
```

For a private LAN or VPN with no public DNS, comment that block out and use the internal-CA block (second, commented, in the file). Browsers check the certificate against the name they typed, so put the name your clients use as the address (for example `maps.corp.local`), and make it resolve to this server through your DNS or a hosts file:

```text
maps.corp.local {
	tls internal
	encode zstd gzip
	reverse_proxy 127.0.0.1:8000
}
```

If you changed `PRECINCTMAP_PORT`, change `127.0.0.1:8000` to match. Validate it:

```powershell
C:\caddy\caddy.exe validate --config C:\caddy\Caddyfile --adapter caddyfile
```

**3. Open ports 80 and 443** (Caddy uses 80 for certificate challenges and the redirect to HTTPS). Private networks only, unless you are issuing a public Let's Encrypt certificate:

```powershell
New-NetFirewallRule -DisplayName "Caddy HTTP/HTTPS" -Direction Inbound -Protocol TCP `
  -LocalPort 80,443 -Action Allow -Profile Private,Domain
```

(`Get-NetConnectionProfile` shows which profile your adapter is on. For Let's Encrypt on an internet-facing server, include the profile that adapter uses, and nothing else.)

**4. Register Caddy as a service with NSSM**, from an elevated PowerShell. The service pins Caddy's data folder with `XDG_DATA_HOME` so the certificate authority it creates is at a known path (otherwise Caddy keeps it under the profile of whichever account runs it, and the account you run `caddy trust` from won't be the service's):

```powershell
nssm install Caddy C:\caddy\caddy.exe
nssm set Caddy AppParameters "run --config C:\caddy\Caddyfile --adapter caddyfile"
nssm set Caddy AppDirectory C:\caddy
nssm set Caddy AppEnvironmentExtra XDG_DATA_HOME=C:\caddy\data
nssm set Caddy DisplayName "Caddy HTTPS proxy"
nssm set Caddy Start SERVICE_AUTO_START
nssm set Caddy DependOnService PrecinctMap
nssm set Caddy AppStdout C:\caddy\logs\caddy-stdout.log
nssm set Caddy AppStderr C:\caddy\logs\caddy-stderr.log
nssm set Caddy AppRotateFiles 1
nssm set Caddy AppRotateOnline 1
nssm set Caddy AppRotateBytes 10485760
nssm set Caddy AppExit Default Restart
nssm set Caddy AppRestartDelay 5000
Start-Service Caddy
Get-Service Caddy
```

Caddy logs to stderr by default (`C:\caddy\logs\caddy-stderr.log`). After editing the Caddyfile, validate it and run `Restart-Service Caddy`. To remove it: `Stop-Service Caddy; nssm remove Caddy confirm`.

**5. Private LAN: trust the internal CA.** With `tls internal`, Caddy signs certificates with its own root. Browsers warn until each device trusts that root. Caddy creates it on first start, here under `C:\caddy\data\caddy\pki\authorities\local\`:

```powershell
# on the server (elevated), so its own browsers trust it
certutil -addstore -f Root C:\caddy\data\caddy\pki\authorities\local\root.crt
# or, equivalently, with the service's data folder:
$env:XDG_DATA_HOME = 'C:\caddy\data'; C:\caddy\caddy.exe trust

# export the public root certificate for the other machines
Copy-Item C:\caddy\data\caddy\pki\authorities\local\root.crt \\fileserver\share\precinctmap-root.crt
```

On each client (elevated): `certutil -addstore -f Root precinctmap-root.crt`, or deploy it through Group Policy (Computer Configuration → Windows Settings → Security Settings → Public Key Policies → Trusted Root Certification Authorities) or your device-management tool. Firefox keeps its own store unless `security.enterprise_roots.enabled` is set. Distribute only `root.crt`; the `root.key` next to it must stay on the server.

**6. Check:** `Invoke-WebRequest https://maps.corp.local -UseBasicParsing` from a client (no certificate error once the root is trusted), and sign in to `/admin` over HTTPS.

## 9. Backups, rollback and disaster recovery

### Rolling back a data update

`update_data.py` rolls back by itself when an update fails. To go back to the previous data after a successful update, use the backup it printed (`data\backups\precinctmap-<yyyymmdd-hhmmss>.duckdb`, plus `.duckdb.wal` if present). Keep the replaced store, in case you want it:

```powershell
$ts = '20261216-101500'                # the stamp in the backup's name
Stop-Service PrecinctMap
Move-Item data\precinctmap.duckdb "data\backups\replaced-$ts.duckdb"
Remove-Item data\precinctmap.duckdb.wal -ErrorAction SilentlyContinue   # a leftover log would not match the old store
Move-Item "data\backups\precinctmap-$ts.duckdb" data\precinctmap.duckdb
if (Test-Path "data\backups\precinctmap-$ts.duckdb.wal") { Move-Item "data\backups\precinctmap-$ts.duckdb.wal" data\precinctmap.duckdb.wal }
Start-Service PrecinctMap
Invoke-RestMethod http://127.0.0.1:8000/api/health
```

This restores data only. If the update also changed code you want to undo, `git checkout` the previous commit and rebuild ([section 6](#6-upgrading-application-code)). If you changed `PRECINCTMAP_DB_PATH`, the backup is in a `backups\` folder beside that store.

### Full backup and restore of `data\`

Backups need the service stopped (the store is locked while it runs):

```powershell
Stop-Service PrecinctMap
robocopy C:\precinctmap\data D:\backup\precinctmap-data /MIR /XD C:\precinctmap\data\backups C:\precinctmap\data\releases C:\precinctmap\data\logs /R:2 /W:2
Copy-Item C:\precinctmap\.env D:\backup\precinctmap.env
Start-Service PrecinctMap
```

`robocopy` exit codes 0 to 7 mean success; 8 or more is a failure. Treat the `.env` copy as a secret (same ACL as the original).

| Back up | Why |
| --- | --- |
| `data\precinctmap.duckdb` (and `.wal` if present) | The store: catalog, results, boundaries, parcels, census |
| `data\raw\`, `data\uploads\`, `data\boundaries\` | Source spreadsheets and boundary files that every number traces to; boundaries are not in git |
| `data\staging\` | Only if you have uncommitted review batches |
| `.env` | Admin password and settings (not in git) |
| `data\duckdb_ext\` | Small; saves a download. Required on offline hosts |

| Safe to exclude | Why |
| --- | --- |
| `data\backups\` | Older stores from `update_data.py`; back them up only if you want them |
| `data\releases\` | Downloaded release archives; re-downloadable |
| `data\logs\` | Service logs |
| `.venv\`, `app\web\dist\` | Rebuilt by `setup.ps1` |

For a portable snapshot of the loaded data (every table plus source sheets) instead of a file copy, use `bundle export` ([section 5](#building-from-source-files-and-routine-cli-commands)).

**Restore** into an existing install:

```powershell
Stop-Service PrecinctMap
robocopy D:\backup\precinctmap-data C:\precinctmap\data /E /R:2 /W:2
Start-Service PrecinctMap
Invoke-RestMethod http://127.0.0.1:8000/api/health
```

If the restored files were created by another account, re-apply the `data\` ACL grant from [section 7](#hardening-env-and-service-permissions).

### Rebuilding a lost host

1. Install the prerequisites ([section 3](#3-prerequisites)) and clone to the same path.
2. Restore `.env` (or write a new one) and run `setup.ps1`.
3. Restore `data\` as above, **or** load the latest release with `update_data.py` (this loses anything not in the release, such as elections uploaded through `/admin`).
4. `install-service.ps1 -Start`, then the Caddy service ([section 8](#8-networking-firewall-and-https-with-caddy)). Restore `C:\caddy\data` too, or clients must trust a new root certificate.

### Pruning old backups

Each backup is about 1 GB and none are removed automatically. Keep the two newest and preview what would go (the timestamp in the name sorts oldest first):

```powershell
Get-ChildItem data\backups\precinctmap-*.duckdb | Sort-Object Name -Descending | Select-Object -Skip 2 |
  ForEach-Object { Remove-Item $_.FullName, "$($_.FullName).wal" -Force -ErrorAction SilentlyContinue -WhatIf }
```

Remove `-WhatIf` to delete. Downloaded archives in `data\releases\` can go the same way (`Remove-Item data\releases\<tag> -Recurse`); `update_data.py` downloads again when needed.

## 10. Offline and air-gapped deployment

The production host needs no internet if everything that normally downloads is staged first: the Python environment, the DuckDB `spatial` extension, the built web client and the data release. Use a staging machine with internet and **the same architecture** as the target (x64 or ARM64).

A virtual environment isn't relocatable: `.venv` records absolute paths, including the Python that uv installed, which by default lives outside the repository. So stage at the **same path** on the target (`C:\precinctmap`), and keep that Python inside the tree.

**On the staging machine:**

```powershell
# keep uv's Python inside the install folder so it travels with it
$env:UV_PYTHON_INSTALL_DIR = 'C:\precinctmap\.uv-python'
git clone https://github.com/ohvoice-adam/precinctmap.git C:\precinctmap
cd C:\precinctmap
# set VITE_ORG_NAME in .env first (baked into the build), then:
pwsh -File scripts\windows\setup.ps1          # .venv, data\duckdb_ext, app\web\dist
```

`setup.ps1` leaves `.venv`, `data\duckdb_ext\` (the Windows `spatial` extension, the same on ARM64 hosts since Python runs as x64) and `app\web\dist\` ready. Download the data release and its checksum (or let `update_data.py --dry-run` do it into `data\releases\`):

```powershell
gh release download <tag> --repo OWNER/NAME --pattern "precinctmap-data.tar.gz*" --dir C:\transfer
```

Copy the tree and the archive to removable media, leaving out what the target doesn't need (`node_modules` is large and only used to build):

```powershell
robocopy C:\precinctmap E:\stage\precinctmap /E /XF .env /XD C:\precinctmap\app\web\node_modules C:\precinctmap\data\backups C:\precinctmap\data\releases C:\precinctmap\data\logs
Copy-Item C:\transfer\precinctmap-data.tar.gz* E:\stage\
```

Also carry the installers for Git (optional), uv, NSSM and Caddy ([section 3](#windows-server-no-winget)). Node is not needed on the target when you pass `--skip-web-build`.

**On the offline host:**

```powershell
robocopy E:\stage\precinctmap C:\precinctmap /E
[Environment]::SetEnvironmentVariable('UV_PYTHON_INSTALL_DIR', 'C:\precinctmap\.uv-python', 'Machine')
$env:UV_PYTHON_INSTALL_DIR = 'C:\precinctmap\.uv-python'
$env:UV_OFFLINE = '1'                       # uv fails fast instead of waiting on the network
cd C:\precinctmap
Copy-Item .env.example .env
# edit .env: PRECINCTMAP_STATIC_DIR=app/web/dist, PRECINCTMAP_DUCKDB_EXT_DIR=data/duckdb_ext,
#            and a new PRECINCTMAP_ADMIN_PASSWORD
uv run --no-project python scripts/update_data.py --file E:\stage\precinctmap-data.tar.gz --skip-web-build --yes
pwsh -File scripts\windows\install-service.ps1 -NssmPath C:\nssm\nssm.exe -Start
Invoke-RestMethod http://127.0.0.1:8000/api/health
```

- `--file` verifies the archive against the `.sha256` beside it, copies both to `data\releases\local\`, and runs `uv sync --frozen --no-dev`, which finds every package already installed in `.venv` and needs no download. With `PRECINCTMAP_DUCKDB_EXT_DIR=data/duckdb_ext` DuckDB loads `spatial` from disk instead of the internet.
- The `.sha256` check protects against a bad copy, not a malicious one: bring the checksum over a separate channel if that matters.
- Later data updates repeat the same `--file` command with a new archive. Code updates mean re-staging the tree (and `app\web\dist`) and copying it over, with the service stopped.
- The `Machine`-level `UV_PYTHON_INSTALL_DIR` lets later `uv run` calls find the bundled Python; `.venv` itself is already pinned to it. If `uv sync` complains about the interpreter, the path differs from staging, which is why the paths must match.

## 11. Alternative: Docker Desktop + WSL2

Optional, on x64 or ARM64, if you prefer containers (Docker Desktop runs the Linux image natively on ARM64, so no emulation). It is the Linux path from the README, run inside WSL2.

1. Install Docker Desktop with the WSL2 backend, and an Ubuntu distro (`wsl --install -d Ubuntu`). In Docker Desktop: Settings → Resources → WSL integration → enable your distro; Settings → General → **Start Docker Desktop when you sign in**.
2. Clone **inside the WSL2 filesystem**, never under `/mnt/c/...`:

   ```bash
   cd ~ && git clone https://github.com/ohvoice-adam/precinctmap.git && cd precinctmap
   cp .env.example .env     # set PRECINCTMAP_ADMIN_PASSWORD (12+ characters)
   ```

   DuckDB's file locking and performance are unreliable over the 9p/virtiofs mount of `C:\`. Keep the repo and `data/` on the Linux filesystem (`~/precinctmap`).
3. Load data and start the stack:

   ```bash
   scripts/update-data.sh
   docker compose up --build -d
   ```

   (`update-data.sh` starts the stack itself after loading.) Set `PRECINCTMAP_UID` and `PRECINCTMAP_GID` in `.env` to `id -u` / `id -g` if they aren't 1000.
4. The app is on `http://127.0.0.1:8000` from Windows too (WSL2 forwards localhost). To reach it from other machines, set `PRECINCTMAP_HOST` and allow the port in Windows Firewall, and note that WSL2's networking may need mirrored mode (`networkingMode=mirrored` in `%UserProfile%\.wslconfig`) for that. Put HTTPS in front first.

The stack comes back after a reboot only once Docker Desktop has started (after sign-in), so on an unattended server prefer the native path.

## 12. Troubleshooting

**PowerShell: "running scripts is disabled on this system".** The execution policy blocks `.ps1` files. Run the script as `powershell -ExecutionPolicy Bypass -File scripts\windows\setup.ps1`, or once per account: `Set-ExecutionPolicy RemoteSigned -Scope CurrentUser`. A repository downloaded as a zip also needs `Get-ChildItem -Recurse C:\precinctmap | Unblock-File`.

**`IO Error: ... being used by another process` / "store is open in another process".** The service (or another `precinctmap` process) holds the DuckDB file. `Stop-Service PrecinctMap`, or find the holder with `Get-Process precinctmap,python`. If it happens with the service stopped, a sync client, Defender or a backup tool is scanning `data\`: move the install out of OneDrive or similar ([section 2](#choosing-an-install-directory)) and add the Defender exclusion ([section 5](#one-writer-strict-locks-and-defender)).

**`update_data.py` stops with "requires administrator rights" or "access denied running `sc.exe`" (sc.exe exit code 5).** Stopping and starting the service needs elevation. Re-run from a PowerShell opened with "Run as administrator" (`--dry-run` works without it). At the up-front check nothing has changed yet; if it happens later, the rollback restores the previous data. If the service is installed under another name, pass `--service NAME`; with no service, `--no-service`. The script itself exits 1 on an error.

**The page loads but is blank or only `/api` works.** `PRECINCTMAP_STATIC_DIR` is unset or points at a missing folder, or the client was never built. Set it to `app/web/dist` and run `corepack pnpm build` in `app\web`, then `Restart-Service PrecinctMap`.

**`corepack enable` fails with "EPERM" or "access denied".** Node is installed under `Program Files`; run it from an elevated terminal. If you can't elevate, `corepack enable --install-directory <a writable folder on PATH>` works too. Either way, call pnpm as `corepack pnpm`.

**`uv sync` fails building `pyogrio` or `shapely` (no wheel).** This happens on Windows ARM64 when `uv sync` runs without the x64 pin, so uv picks a native ARM64 Python and finds no `win_arm64` wheels (it then tries to build from source and needs GDAL). Running `setup.ps1` avoids it. To fix by hand:

```powershell
uv python pin cpython-3.12-windows-x86_64-none
Remove-Item -Recurse -Force .venv
uv sync --frozen --no-dev
```

Check with `uv run --frozen --no-dev python -c "import platform; print(platform.machine())"` (expect `AMD64` on both x64 and ARM64 hosts). A 32-bit Python fails the same way.

**Boundary files fail with a `zip://` error.** A boundary in `config\boundaries.toml` is read from inside a zip. On Windows that fails when the zip isn't where the registry expects it, was copied incompletely, or sits under a path past the 260-character limit. Put the file at the registry's path under `data\boundaries\`, check its sha256 against the registry, and keep the repository in a short path such as `C:\precinctmap` (or enable long paths).

**Errors mentioning `\r`, `bad interpreter`, or `ruff format --check` failing on every file.** CRLF line endings from `core.autocrlf=true`. The repository's `.gitattributes` forces LF; re-normalize an existing clone with:

```powershell
git add --renormalize .
git status          # should show nothing, or only the files that changed
```

If it persists, `git config core.autocrlf false` and re-clone.

**The service starts and stops immediately.** Read `data\logs\precinctmap-stderr.log` first. Usual causes: a missing `.venv` (run `setup.ps1`), a working directory that isn't the repository root (re-run `install-service.ps1`), the port already in use (`Get-NetTCPConnection -LocalPort 8000`), or, under a dedicated account, no read access to the Python interpreter or `.env` ([section 7](#hardening-env-and-service-permissions)). A weak admin password doesn't stop the app; it only keeps `/admin` locked. If NSSM reports `SERVICE_PAUSED` on a recent Windows build, try NSSM's 2.24-101 pre-release build; the 2.24 release predates current Windows 10/11.

**Behind a corporate HTTP proxy: downloads fail.** `update_data.py` (Python), `gh`, `uv` and pnpm read `HTTPS_PROXY` and `HTTP_PROXY`. Set them in the session before running a script, and exempt loopback:

```powershell
$env:HTTPS_PROXY = 'http://proxy.corp.local:8080'
$env:HTTP_PROXY  = $env:HTTPS_PROXY
$env:NO_PROXY    = '127.0.0.1,localhost'
```

`update_data.py`'s own health check opens `http://127.0.0.1:<port>/api/health` with the system proxy disabled, so a proxy can't make a healthy app look down. Your manual checks aren't exempt: in PowerShell 7 use `Invoke-RestMethod -NoProxy http://127.0.0.1:8000/api/health`; in Windows PowerShell 5.1 use `curl.exe --noproxy "*" http://127.0.0.1:8000/api/health`. If the proxy inspects TLS with its own certificate authority, add that CA to the Windows certificate store and set `UV_NATIVE_TLS=1` for uv and `NODE_EXTRA_CA_CERTS=<path to the .pem>` for Node/pnpm. If `INSTALL spatial` can't get through, run `setup.ps1` on a machine that can and copy its `data\duckdb_ext\` over ([section 10](#10-offline-and-air-gapped-deployment)).
