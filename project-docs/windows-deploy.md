# Deploying on Windows

Two supported ways to run PrecinctMap on a Windows machine:

| Host | Path | Why |
| --- | --- | --- |
| Windows 10/11 or Windows Server, **x64** | Native: Python, Node and a Windows Service (this page, first sections) | No Docker needed |
| Windows 11 **ARM64** (Snapdragon laptops) | Native, the same scripts: x86_64 Python 3.12 under Windows 11's built-in Prism emulation, native ARM64 Node 22 and pnpm | `pyogrio` and `shapely` publish `win_amd64` wheels only; `setup.ps1` does the pinning |
| Any host where you prefer containers | Docker Desktop + WSL2 ([below](#alternative-docker-desktop--wsl2)) | Optional; the Linux path run inside WSL2 |

Everything below the app (DuckDB store, `data/` layout, admin login, one-writer rule) is the same as on Linux. See the README's "For the administrator" for what the app does; this page covers only what differs on Windows.

## Architecture

One process: `precinctmap serve` (Uvicorn) serves the API and the built web client from `app/web/dist` (`PRECINCTMAP_STATIC_DIR`). The DuckDB file and everything else live in `data\`. On a server it runs as a Windows Service (NSSM); HTTPS comes from a reverse proxy (Caddy) in front of it.

**Native Windows supports both x64 and ARM64** (Windows 10/11 or Windows Server on x64; Windows 11 on ARM64). The same scripts, `.env` settings and service work on both.

**Why ARM64 runs x86_64 Python.** `pyogrio` and `shapely` ship official PyPI wheels for `win_amd64` only, with no `win_arm64` build. On ARM64, `setup.ps1` therefore pins uv's x86_64 build, `cpython-3.12-windows-x86_64-none`, in `.python-version` (gitignored, so it stays a per-machine choice). `uv sync` and `uv run` then install the official `win_amd64` wheels, which run under Windows 11's built-in Prism emulation. No third-party wheel index and no GDAL build is needed. Node 22 and pnpm run natively on ARM64, so only the Python side is emulated. Windows 10 on ARM has no x64 emulation for 64-bit code; use Windows 11, or the Docker path.

## Prerequisites (native Windows, x64 or ARM64)

Install from a normal PowerShell, then open a **new** terminal so `PATH` refreshes:

```powershell
winget install Git.Git
winget install astral-sh.uv
winget install OpenJS.NodeJS.LTS     # Node 22 LTS
winget install NSSM.NSSM             # only for running as a service
winget install GitHub.cli            # optional: used by update_data.py to download releases
winget install CaddyServer.Caddy     # optional: HTTPS reverse proxy
```

Enable corepack once, from an **elevated** PowerShell (it writes shims into the Node install folder). pnpm is pinned in `package.json` and run through corepack:

```powershell
corepack enable
```

On ARM64 the same `winget` packages install native ARM64 Node, Git and uv; no extra flags. uv fetches the x86_64 Python itself when `setup.ps1` pins it.

Use Node 22 LTS. Newer Node works, but the Docker image and CI use 22. The scripts work on Windows PowerShell 5.1 and PowerShell 7 (`pwsh`); CI tests on PowerShell 7 (`winget install Microsoft.PowerShell`).

## First-time setup

```powershell
git clone https://github.com/ohvoice-adam/precinctmap.git
cd precinctmap
pwsh -File scripts\windows\setup.ps1
```

`setup.ps1` works on x64 and ARM64. On ARM64 it first pins `cpython-3.12-windows-x86_64-none` in `.python-version` (and recreates `.venv` if it was built with a non-AMD64 Python). It verifies uv, Node 22 and corepack, creates `.env` from `.env.example` and sets the two Windows paths below, runs `uv sync --frozen --no-dev`, pre-installs the DuckDB `spatial` extension, and builds the web client. It is safe to run again.

The same thing by hand:

```powershell
Copy-Item .env.example .env
# edit .env: PRECINCTMAP_STATIC_DIR=app/web/dist and PRECINCTMAP_DUCKDB_EXT_DIR=data/duckdb_ext
uv python pin cpython-3.12-windows-x86_64-none   # ARM64 only; skip on x64
uv sync --frozen --no-dev
cd app\web
corepack pnpm install --frozen-lockfile
corepack pnpm build
cd ..\..
```

Then edit `.env`:

- **`PRECINCTMAP_ADMIN_PASSWORD`**: a long random value, 12 characters or more. Placeholders such as `changeme` leave `/admin` locked.
- `VITE_ORG_NAME`: organization name in the map header. It is applied at build time, so rebuild the web client after changing it (`update_data.py` does this unless you pass `--skip-web-build`).
- `PRECINCTMAP_HOST` / `PRECINCTMAP_PORT`: default `127.0.0.1:8000`. See [Network](#network-firewall--https).

Two settings make native Windows work without Docker:

- **`PRECINCTMAP_STATIC_DIR=app/web/dist`** tells the API where the built client is. Unset, the API serves only `/api` and the root page shows nothing useful.
- **`PRECINCTMAP_DUCKDB_EXT_DIR=data/duckdb_ext`** points DuckDB at a local copy of the `spatial` extension. `setup.ps1` downloads it once, so after setup the app starts and runs with no internet access. Unset, DuckDB downloads the extension on first use and the first start fails offline.

Relative paths resolve from the repository root, which is the working directory for the CLI and for the service.

Smoke test (this runs in the foreground; Ctrl+C stops it):

```powershell
uv run precinctmap serve        # http://127.0.0.1:8000
```

Until data is loaded, the map says no elections have been loaded yet.

## Loading and updating data

`scripts\update_data.py` is the cross-platform version of `update-data.sh`. It downloads a data release, verifies its checksum, stops the service, updates the Python environment and web client, moves the current store (`precinctmap.duckdb` and `.wal`) into `data\backups\`, loads the release, and restarts the service. If anything fails after stopping, it restores the backup and restarts on the previous data. Run it from an **elevated** PowerShell whenever the `PrecinctMap` service is installed (required to stop and start the service).

```powershell
uv run --no-project python scripts/update_data.py --dry-run   # download, verify, describe; changes nothing
uv run --no-project python scripts/update_data.py             # latest release, asks before stopping the map
uv run --no-project python scripts/update_data.py --tag data-2026-10-22.2
uv run --no-project python scripts/update_data.py --file C:\path\precinctmap-data.tar.gz --yes
```

Options:

| Flag | Meaning |
| --- | --- |
| `--tag T` / `--file F` | A specific release, or an archive you already have |
| `--repo OWNER/NAME` | Download from another GitHub repository |
| `--dry-run` | Verify and describe only |
| `--yes`, `-y` | No confirmation prompt |
| `--mode {auto,docker,native}` | `auto` uses `native` on Windows (and `docker` on Linux/macOS when Docker is running) |
| `--service NAME` | Windows Service to stop and start (default `PrecinctMap`) |
| `--no-service` | Don't touch any service (you run `serve` yourself) |
| `--skip-web-build` | Reuse the existing `app\web\dist` |

Like `update-data.sh`, it downloads with `gh` if it is installed, otherwise over plain HTTPS.

**Backups.** Each run moves the previous `precinctmap.duckdb` (and `.wal`, if present) to a `backups\` folder beside the store (`data\backups\` by default), about 1 GB each. `raw\` and `uploads\` are untouched. Backups are never deleted automatically; prune old ones by hand. The script prints how to go back to the previous data.

**One writer, with strict locks.** DuckDB allows one read-write process, and Windows enforces it with file locks on `precinctmap.duckdb` and `precinctmap.duckdb.wal`. While the service runs, any CLI command that opens the store fails with "being used by another process", and so does copying the file. Stop the service first:

```powershell
Stop-Service PrecinctMap
uv run precinctmap aggregate run
Start-Service PrecinctMap
```

Back up `data\` and run `bundle export` only with the service stopped.

**Windows Defender.** Real-time scanning of `data\` can hold files open for a moment and cause transient lock errors during staging and the backup/restore swap. Exclude the folder (elevated PowerShell):

```powershell
Add-MpPreference -ExclusionPath "C:\path\to\precinctmap\data"
```

Other commands (ingest, census, parcels, `boundaries load`) are the same as in `CLAUDE.md`; run them with `uv run precinctmap ...` and the service stopped.

## Running as a Windows Service

`install-service.ps1` registers the app with NSSM. It runs `.venv\Scripts\precinctmap.exe serve` with the repository root as the working directory, starts automatically at boot, restarts on failure, and rotates its logs.

```powershell
# elevated PowerShell
pwsh -File scripts\windows\install-service.ps1 -Start
```

Manage it:

```powershell
Start-Service PrecinctMap
Stop-Service PrecinctMap
Restart-Service PrecinctMap
Get-Service PrecinctMap
```

Restart the service after editing `.env`.

Logs are in `data\logs\` (stdout and stderr, rotated by NSSM). To follow one:

```powershell
Get-Content data\logs\*.log -Tail 50 -Wait
```

Remove it (elevated):

```powershell
pwsh -File scripts\windows\uninstall-service.ps1
```

The default service name is `PrecinctMap`. If you install under another name, pass the same name to `update_data.py --service`.

**Alternative: Task Scheduler.** Without NSSM, create a task that runs `.venv\Scripts\precinctmap.exe serve` at startup, with "Start in" set to the repository root and "Run whether user is logged on or not". You lose automatic restart and log rotation, and `update_data.py` can't stop it for you (use `--no-service` and stop the task yourself).

## Network, firewall & HTTPS

By default the app listens on `127.0.0.1`, reachable only from this machine. Options:

- **Private network, no proxy.** Set `PRECINCTMAP_HOST` to the machine's private address (or `0.0.0.0`), restart, and allow the port:

  ```powershell
  New-NetFirewallRule -DisplayName "PrecinctMap" -Direction Inbound -Protocol TCP `
    -LocalPort 8000 -Action Allow -Profile Private,Domain
  ```

  Don't use the `Public` profile. Don't open the port to the internet this way.

- **HTTPS with Caddy (needed for anything beyond localhost).** `/admin` uses HTTP Basic auth, which sends the password with every request. It is only safe over HTTPS. Keep `PRECINCTMAP_HOST=127.0.0.1` so only Caddy can reach the app, then:

  1. Copy `scripts\windows\Caddyfile.example` to `C:\caddy\Caddyfile` and set your hostname (and port if `PRECINCTMAP_PORT` isn't `8000`).
  2. Run it: `caddy run --config C:\caddy\Caddyfile` (to run it at boot, register it as a service with NSSM the same way, or see the Caddy docs for Windows services).
  3. Allow inbound 80 and 443 only (Caddy uses 80 for certificate challenges). For a name that only resolves on your private network, use Caddy's internal CA (`tls internal`) or your own certificate.

Port 8000 itself stays closed to other machines in that setup.

## Alternative: Docker Desktop + WSL2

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

## Troubleshooting

**`IO Error: ... being used by another process` / "store is open in another process".** The service (or another `precinctmap` process) holds the DuckDB file. `Stop-Service PrecinctMap`, or find the holder with `Get-Process precinctmap,python`. If it happens with the service stopped, Defender or a backup tool is scanning `data\`; add the exclusion above.

**The page loads but is blank or only `/api` works.** `PRECINCTMAP_STATIC_DIR` is unset or points at a missing folder, or the client was never built. Set it to `app/web/dist` and run `corepack pnpm build` in `app\web`, then restart.

**`corepack enable` fails with "EPERM" or "access denied".** Node is installed under `Program Files`; run it from an elevated terminal. If you can't elevate, `corepack enable --install-directory <a writable folder on PATH>` works too. Either way, call pnpm as `corepack pnpm`.

**`uv sync` fails building `pyogrio` or `shapely` (no wheel).** This happens on Windows ARM64 when `uv sync` runs without the x64 pin, so uv picks a native ARM64 Python and finds no `win_arm64` wheels (it then tries to build from source and needs GDAL). Running `setup.ps1` avoids it. To fix by hand:

```powershell
uv python pin cpython-3.12-windows-x86_64-none
Remove-Item -Recurse -Force .venv
uv sync --frozen --no-dev
```

Check with `uv run python -c "import platform; print(platform.machine())"` (expect `AMD64` on both x64 and ARM64 hosts). A 32-bit Python fails the same way.

**Boundary files fail with a `zip://` error.** A boundary in `config\boundaries.toml` is read from inside a zip. On Windows that fails when the zip isn't where the registry expects it, was copied incompletely, or sits under a path past the 260-character limit. Put the file at the registry's path under `data\boundaries\`, check its sha256 against the registry, and keep the repository in a short path such as `C:\precinctmap` (or enable long paths).

**Errors mentioning `\r`, `bad interpreter`, or `ruff format --check` failing on every file.** CRLF line endings from `core.autocrlf=true`. The repository's `.gitattributes` forces LF; re-normalize an existing clone with:

```powershell
git add --renormalize .
git status          # should show nothing, or only the files that changed
```

If it persists, `git config core.autocrlf false` and re-clone.

**The service starts and stops immediately.** Read `data\logs\` first. Usual causes: a missing `.venv` (run `setup.ps1`), a working directory that isn't the repository root, or the port already in use (`Get-NetTCPConnection -LocalPort 8000`). A weak admin password doesn't stop the app; it only keeps `/admin` locked.
