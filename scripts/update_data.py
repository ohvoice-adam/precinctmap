#!/usr/bin/env python3
"""Replace this instance's data with a published data release (cross-platform).

Same behavior as scripts/update-data.sh, for Docker and for a native install (Windows service
or a plain process). Python standard library only, so it runs with `uv run python
scripts/update_data.py` or plain `python`.

  python scripts/update_data.py                  # latest release, asks before stopping the map
  python scripts/update_data.py --tag data-2026-10-22.2
  python scripts/update_data.py --file path/to/precinctmap-data.tar.gz
  python scripts/update_data.py --dry-run        # download, verify and describe only
  python scripts/update_data.py --yes            # no confirmation prompt (for scheduled runs)
  python scripts/update_data.py --mode native --service PrecinctMap

Modes: `auto` (default) uses native on Windows or when Docker isn't running, otherwise docker.
Native builds the checked-out code (uv sync, web client) and stops and starts the Windows
service named by --service (--no-service: you stop and start the app yourself).

Steps: download the release into data/releases/<tag>/, check its sha256, build the checked-out
code, show what the release contains, then stop the app, move the current store to
data/backups/, load the bundle into an empty store and start the app again. If anything fails
after the stop (or on Ctrl-C), the previous store is put back and the app restarted. Backups
are never deleted by this script.
"""

import argparse
import ctypes
import hashlib
import http.client
import os
import platform
import re
import shutil
import subprocess
import sys
import time
import urllib.request
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path

ARCHIVE_NAME = "precinctmap-data.tar.gz"
DOCKER_SERVICE = "precinctmap"
# Windows ARM64 runs x86_64 CPython under Prism emulation: pyogrio/shapely/httptools ship
# win_amd64 wheels only, and this keeps installs on official PyPI wheels.
WINDOWS_X64_PYTHON = "cpython-3.12-windows-x86_64-none"
DEFAULT_STORE = "data/precinctmap.duckdb"
HEALTH_TIMEOUT = 120.0
HEALTH_INTERVAL = 2.0
CHUNK = 1024 * 1024
SERVICE_WAIT = 60.0
FS_ATTEMPTS = 10
FS_DELAY = 1.0
SC_ACCESS_DENIED = 5
SC_NOT_FOUND = 1060  # sc.exe: "The specified service does not exist as an installed service"
_SERVICE_STATES = "STOPPED|START_PENDING|STOP_PENDING|RUNNING|CONTINUE_PENDING|PAUSE_PENDING|PAUSED"


class UpdateError(Exception):
    """A step failed in a way the operator can act on (message is shown as `error: ...`)."""


@dataclass(frozen=True)
class Options:
    tag: str = ""
    file: Path | None = None
    repo: str = ""
    dry_run: bool = False
    yes: bool = False
    mode: str = "auto"
    service: str = "PrecinctMap"
    no_service: bool = False
    skip_web_build: bool = False


# --- Output and process helpers --------------------------------------------------------------


def say(message: str) -> None:
    print(f"==> {message}", flush=True)


def is_windows() -> bool:
    return sys.platform == "win32"


def is_windows_arm64() -> bool:
    """True on Windows ARM64, native or an x64 process under Prism emulation.

    Under emulation `platform.machine()` reports AMD64, but `PROCESSOR_ARCHITEW6432` names the
    real hardware.
    """
    if not is_windows():
        return False
    values = (
        platform.machine(),
        os.environ.get("PROCESSOR_ARCHITECTURE", ""),
        os.environ.get("PROCESSOR_ARCHITEW6432", ""),
    )
    return any("arm" in v.lower() or "aarch64" in v.lower() for v in values)


def windows_python_override(root: Path, env: Mapping[str, str]) -> dict[str, str]:
    """`UV_PYTHON` for uv on Windows ARM64, unless the user already chose an interpreter.

    Empty when not on Windows ARM64, when `env` sets `UV_PYTHON`, or when `root/.python-version`
    pins one (scripts/windows/setup.ps1 writes it).
    """
    if not is_windows_arm64() or "UV_PYTHON" in env or (root / ".python-version").is_file():
        return {}
    return {"UV_PYTHON": WINDOWS_X64_PYTHON}


def is_admin() -> bool:
    """True on non-Windows, or when the Windows process is elevated."""
    if not is_windows():
        return True
    try:
        return bool(ctypes.windll.shell32.IsUserAnAdmin())  # type: ignore[attr-defined]
    except (AttributeError, OSError):
        return False


def run(
    cmd: Sequence[str],
    *,
    cwd: Path,
    env: Mapping[str, str] | None = None,
    check: bool = True,
    capture: bool = False,
) -> subprocess.CompletedProcess[str]:
    """Run `cmd` in `cwd`; output goes to the terminal unless `capture`. Raises UpdateError."""
    exe = shutil.which(cmd[0])  # Windows needs the full path to run corepack.cmd and friends
    full = [exe, *cmd[1:]] if exe else list(cmd)
    try:
        proc = subprocess.run(
            full,
            cwd=cwd,
            env=None if env is None else dict(env),
            check=False,
            capture_output=capture,
            text=True,
            encoding="utf-8",
            errors="replace",
        )
    except FileNotFoundError as exc:
        raise UpdateError(f"{cmd[0]} was not found on PATH") from exc
    if check and proc.returncode != 0:
        raise UpdateError(f"command failed (exit {proc.returncode}): {' '.join(cmd)}")
    return proc


# --- Settings (.env and environment) ---------------------------------------------------------


def read_dotenv(path: Path) -> dict[str, str]:
    """Parse KEY=VALUE lines of a .env file (comments, `export`, quotes); {} if missing."""
    values: dict[str, str] = {}
    if not path.is_file():
        return values
    for raw in path.read_text(encoding="utf-8-sig").splitlines():
        line = raw.strip().removeprefix("export ").strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
            value = value[1:-1]
        else:
            value = value.split(" #", 1)[0].strip()
        values[key.strip()] = value
    return values


def env_value(root: Path, name: str, default: str = "") -> str:
    """A setting: the process environment wins, then `.env` in the repo root, then `default`."""
    return os.environ.get(name) or read_dotenv(root / ".env").get(name) or default


def merged_env(root: Path, extra: Mapping[str, str] | None = None) -> dict[str, str]:
    """Process environment merged over `.env` (real env wins), plus any explicit `extra`."""
    env = read_dotenv(root / ".env")
    env.update(os.environ)
    if extra:
        env.update(extra)
    return env


def health_url(root: Path) -> str:
    """URL of /api/health on the host and port from PRECINCTMAP_HOST / PRECINCTMAP_PORT."""
    host = env_value(root, "PRECINCTMAP_HOST", "127.0.0.1")
    if host in {"0.0.0.0", "::", "[::]"}:  # listening on everything: check over loopback
        host = "127.0.0.1"
    if ":" in host and not host.startswith("["):
        host = f"[{host}]"
    port = env_value(root, "PRECINCTMAP_PORT", "8000")
    return f"http://{host}:{port}/api/health"


# --- Mode detection --------------------------------------------------------------------------


def docker_ready() -> bool:
    """True when the docker CLI exists and its daemon answers."""
    if not shutil.which("docker"):
        return False
    try:
        proc = subprocess.run(
            ["docker", "info"], capture_output=True, check=False, timeout=20, text=True
        )
    except (OSError, subprocess.TimeoutExpired):
        return False
    return proc.returncode == 0


def resolve_mode(
    mode: str, root: Path, docker_check: Callable[[], bool] = docker_ready
) -> tuple[str, str]:
    """Pick `docker` or `native`; returns (mode, why) so the choice is printed, not hidden."""
    if mode == "native":
        return "native", "requested with --mode"
    if mode == "docker":
        if not docker_check():
            raise UpdateError("--mode docker needs Docker installed and its daemon running")
        return "docker", "requested with --mode"
    if is_windows():
        return "native", "Windows runs the app natively"
    if not (root / "docker-compose.yml").is_file():
        return "native", "no docker-compose.yml here"
    if not docker_check():
        return "native", "Docker is not installed or its daemon is not running"
    return "docker", "docker-compose.yml found and the Docker daemon is running"


# --- Getting and verifying the archive -------------------------------------------------------


def repo_from_git(root: Path) -> str:
    """owner/name of the origin remote, or "" (never fails)."""
    try:
        proc = run(["git", "remote", "get-url", "origin"], cwd=root, check=False, capture=True)
    except UpdateError:
        return ""
    url = proc.stdout.strip() if proc.returncode == 0 else ""
    match = re.search(r"github\.com[:/](.+?)(?:\.git)?/?$", url)
    return match.group(1) if match else ""


def resolve_repo(opts: Options, root: Path) -> str:
    repo = opts.repo or env_value(root, "PRECINCTMAP_RELEASE_REPO") or repo_from_git(root)
    if not repo:
        raise UpdateError("can't tell which GitHub repo to use; pass --repo owner/name")
    return repo


def download_http(url: str, dest: Path, attempts: int = 3) -> None:
    """Fetch `url` to `dest` (via a .part file), retrying `attempts` times with a growing wait."""
    part = dest.with_name(dest.name + ".part")
    last: Exception | None = None
    for attempt in range(1, attempts + 1):
        try:
            with urllib.request.urlopen(url, timeout=60) as resp, part.open("wb") as out:
                shutil.copyfileobj(resp, out, CHUNK)
            part.replace(dest)
            return
        except (OSError, http.client.HTTPException) as exc:
            last = exc
            if attempt < attempts:
                time.sleep(2.0 * attempt)
    raise UpdateError(
        f"download failed after {attempts} tries: {url} ({last}). "
        "For a private repository install the GitHub CLI (gh) and run `gh auth login`."
    )


def download_release(repo: str, tag: str, dest_dir: Path, root: Path) -> None:
    """Download the archive and its .sha256 into `dest_dir` with gh, else plain HTTPS."""
    dest_dir.mkdir(parents=True, exist_ok=True)
    if shutil.which("gh"):
        cmd = ["gh", "release", "download", *([tag] if tag else [])]
        cmd += ["--repo", repo, "--pattern", f"{ARCHIVE_NAME}*", "--dir", str(dest_dir)]
        run([*cmd, "--clobber"], cwd=root)
        return
    base = f"https://github.com/{repo}/releases"
    url = f"{base}/download/{tag}" if tag else f"{base}/latest/download"
    download_http(f"{url}/{ARCHIVE_NAME}", dest_dir / ARCHIVE_NAME)
    download_http(f"{url}/{ARCHIVE_NAME}.sha256", dest_dir / f"{ARCHIVE_NAME}.sha256")


def stage_local_file(file: Path, root: Path) -> Path:
    """Use `file` in place when it is under data/, else copy it (and its .sha256) into
    data/releases/local/. Returns the archive path to use."""
    if not file.is_file():
        raise UpdateError(f"{file} does not exist")
    data = (root / "data").resolve()
    src = file.resolve()
    if src.is_relative_to(data):
        return src
    dest_dir = data / "releases" / "local"
    dest_dir.mkdir(parents=True, exist_ok=True)
    dest = dest_dir / src.name
    shutil.copy2(src, dest)
    sidecar = src.with_name(src.name + ".sha256")
    if sidecar.is_file():
        shutil.copy2(sidecar, dest.with_name(dest.name + ".sha256"))
    return dest


def acquire_archive(opts: Options, root: Path) -> Path:
    if opts.file is not None:
        return stage_local_file(opts.file, root)
    if re.search(r"[\\/]|\.\.", opts.tag):
        raise UpdateError(f"invalid tag: {opts.tag!r}")
    repo = resolve_repo(opts, root)
    dest_dir = root / "data" / "releases" / (opts.tag or "latest")
    say(f"Downloading {opts.tag or 'the latest release'} from {repo}")
    download_release(repo, opts.tag, dest_dir, root)
    archive = dest_dir / ARCHIVE_NAME
    if not archive.is_file():
        raise UpdateError(f"the release has no {ARCHIVE_NAME}")
    return archive


def sha256_of(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        while chunk := handle.read(CHUNK):
            digest.update(chunk)
    return digest.hexdigest()


def read_expected_sha256(sidecar: Path) -> str:
    """The hash from a `sha256sum`-style file (`<hex>  <name>`); the name is ignored."""
    tokens = sidecar.read_text(encoding="utf-8").split()
    if not tokens or not re.fullmatch(r"[0-9a-fA-F]{64}", tokens[0]):
        raise UpdateError(f"{sidecar.name} does not hold a sha256 hash")
    return tokens[0].lower()


def verify_archive(archive: Path, *, required: bool) -> bool:
    """Check `archive` against its .sha256. Returns True if checked.

    A missing .sha256 is an error for a downloaded release (`required`) and a note for --file.
    """
    sidecar = archive.with_name(archive.name + ".sha256")
    if not sidecar.is_file():
        if required:
            raise UpdateError(f"the release has no {ARCHIVE_NAME}.sha256")
        print(
            f"note: no .sha256 next to {archive.name}; the bundle's own per-file checks "
            "still run on load"
        )
        return False
    say("Checking the sha256")
    expected, actual = read_expected_sha256(sidecar), sha256_of(archive)
    if expected != actual:
        raise UpdateError(
            f"sha256 mismatch for {archive.name}: expected {expected}, got {actual}. "
            "The download is corrupt or not the file that was published."
        )
    print(f"{archive.name}: OK")
    return True


# --- Health checks ---------------------------------------------------------------------------


def wait_until_healthy(
    probe: Callable[[], str], *, timeout: float | None = None, interval: float | None = None
) -> None:
    """Call `probe` (returns healthy / unhealthy / anything else = still starting) until healthy.

    Raises UpdateError on `unhealthy` or when `timeout` seconds (default 120) pass.
    """
    limit = HEALTH_TIMEOUT if timeout is None else timeout
    pause = HEALTH_INTERVAL if interval is None else interval
    deadline = time.monotonic() + limit
    while True:
        status = probe()
        if status == "healthy":
            return
        if status == "unhealthy":
            raise UpdateError("the app reported unhealthy")
        if time.monotonic() >= deadline:
            raise UpdateError(
                f"the app was not healthy within {limit:.0f}s (last status: {status})"
            )
        time.sleep(pause)


def open_loopback(url: str, timeout: float = 3.0) -> http.client.HTTPResponse:
    """Open a local health URL directly, bypassing any system HTTP proxy."""
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    return opener.open(url, timeout=timeout)  # type: ignore[no-any-return]


def http_status(url: str) -> str:
    """`healthy` when `url` answers 200, else `starting` (connection errors are expected)."""
    try:
        with open_loopback(url, timeout=3.0) as resp:
            return "healthy" if resp.status == 200 else "starting"
    except (OSError, http.client.HTTPException):
        return "starting"


def docker_status(root: Path) -> str:
    """Docker's health status of the app container (`starting` until it exists)."""
    ps = run(["docker", "compose", "ps", "-q", DOCKER_SERVICE], cwd=root, check=False, capture=True)
    container = ps.stdout.strip()
    if not container:
        return "starting"
    fmt = "{{.State.Health.Status}}"
    out = run(
        ["docker", "inspect", "--format", fmt, container], cwd=root, check=False, capture=True
    )
    return out.stdout.strip() or "starting"


# --- Windows service control -----------------------------------------------------------------


def service_state(name: str, root: Path) -> str | None:
    """`RUNNING`, `STOPPED`, ... for service `name`, or None when it isn't installed."""
    proc = run(["sc.exe", "query", name], cwd=root, check=False, capture=True)
    if proc.returncode == SC_NOT_FOUND:
        return None
    if proc.returncode == SC_ACCESS_DENIED:
        raise UpdateError(f"access denied querying service {name}; run from an elevated PowerShell")
    # Match the state token without the English `STATE` label (sc.exe localizes labels).
    match = re.search(rf":\s*\d+\s+({_SERVICE_STATES})\b", proc.stdout)
    if proc.returncode != 0 or not match:
        raise UpdateError(f"can't read the state of service {name}: {proc.stdout.strip()}")
    return match.group(1)


def wait_for_service(name: str, root: Path, want: str, timeout: float | None = None) -> None:
    deadline = time.monotonic() + (SERVICE_WAIT if timeout is None else timeout)
    while service_state(name, root) != want:
        if time.monotonic() >= deadline:
            raise UpdateError(f"service {name} did not reach {want} in time")
        time.sleep(1.0)


# --- Filesystem moves that tolerate Windows releasing handles late ---------------------------


def retry_fs(action: Callable[[], object], what: str) -> None:
    """Run `action`, retrying on PermissionError (a just-stopped process may still hold the
    file for a moment on Windows). Raises UpdateError with guidance if it never lets go."""
    for attempt in range(FS_ATTEMPTS):
        try:
            action()
            return
        except PermissionError as exc:
            if attempt == FS_ATTEMPTS - 1:
                raise UpdateError(
                    f"{what}: {exc}. Another process still has the store open; stop anything "
                    "holding it (the app, a precinctmap command, a DuckDB shell, a sync "
                    "client or antivirus scan) and run the update again."
                ) from exc
            time.sleep(FS_DELAY)


def sidecar_paths(store: Path) -> list[Path]:
    """The store and its write-ahead log, in the order they are moved."""
    return [store, store.with_name(store.name + ".wal")]


def backup_store(store: Path, backup: Path, moved: list[tuple[Path, Path]]) -> None:
    """Move the store (and .wal) to `backup`, appending each completed move to `moved`."""
    backup.parent.mkdir(parents=True, exist_ok=True)
    for live, dest in zip(sidecar_paths(store), sidecar_paths(backup), strict=True):
        if live.exists():
            retry_fs(lambda live=live, dest=dest: live.replace(dest), f"can't move {live.name}")
            moved.append((live, dest))


def restore_store(store: Path, moved: list[tuple[Path, Path]], *, loading: bool) -> None:
    """Undo `backup_store`: drop a partial new store (if loading began), put the backup back."""
    if loading:
        for path in sidecar_paths(store):
            retry_fs(lambda path=path: path.unlink(missing_ok=True), f"can't remove {path.name}")
    for live, dest in reversed(moved):
        retry_fs(lambda live=live, dest=dest: dest.replace(live), f"can't restore {live.name}")


# --- Controllers: what differs between docker and native -------------------------------------


class Controller:
    """Commands for one deployment mode. Subclasses are Docker and Native."""

    mode = ""
    build_after_stop = False
    prompt = "\nThis stops the map and replaces all of its data. Continue? [y/N] "

    def __init__(self, root: Path, opts: Options) -> None:
        self.root = root
        self.opts = opts

    def store_path(self) -> Path:
        return self.root / DEFAULT_STORE

    def check_tools(self) -> None: ...

    def check_update_rights(self) -> None: ...

    def build(self) -> None: ...

    def info(self, archive: Path) -> None: ...

    def stop(self) -> None: ...

    def load(self, archive: Path) -> None: ...

    def start(self) -> None: ...

    def wait_healthy(self) -> None: ...

    def restart_previous(self) -> None: ...

    def rollback_hint(self, store: Path, backup: Path) -> str:
        return ""

    def rel(self, path: Path) -> str:
        try:
            return str(path.relative_to(self.root))
        except ValueError:
            return str(path)


class DockerController(Controller):
    mode = "docker"
    prompt = "\nThis stops the map (about a minute) and replaces all of its data. Continue? [y/N] "

    def compose(self, *args: str) -> subprocess.CompletedProcess[str]:
        return run(["docker", "compose", *args], cwd=self.root)

    def check_tools(self) -> None:
        if not shutil.which("docker"):
            raise UpdateError("docker is not installed")

    def build(self) -> None:
        say("Building the image for the checked-out code")
        self.compose("build", "--quiet", DOCKER_SERVICE)

    def info(self, archive: Path) -> None:
        say("What this release contains")
        rel = archive.relative_to(self.root).as_posix()
        self.compose(
            "run", "--rm", "--no-deps", DOCKER_SERVICE, "precinctmap", "bundle", "info", rel
        )

    def stop(self) -> None:
        say("Stopping the app")
        self.compose("stop", DOCKER_SERVICE)

    def load(self, archive: Path) -> None:
        rel = archive.relative_to(self.root).as_posix()
        self.compose(
            "run", "--rm", "--no-deps", DOCKER_SERVICE, "precinctmap", "bundle", "load", rel
        )

    def start(self) -> None:
        self.compose("up", "-d", DOCKER_SERVICE)

    def wait_healthy(self) -> None:
        wait_until_healthy(lambda: docker_status(self.root))

    def restart_previous(self) -> None:
        run(["docker", "compose", "up", "-d", DOCKER_SERVICE], cwd=self.root, check=False)
        print(
            "The app was restarted with the previous data. Nothing else changed.", file=sys.stderr
        )

    def rollback_hint(self, store: Path, backup: Path) -> str:
        s, b = Path(self.rel(store)).as_posix(), Path(self.rel(backup)).as_posix()
        return (
            f"  docker compose stop && mv {b} {s} && docker compose up -d\n"
            f"(also move {b}.wal to {s}.wal if it exists)"
        )


class NativeController(Controller):
    mode = "native"
    build_after_stop = True
    prompt = "\nThis stops the app and replaces all of its data. Continue? [y/N] "

    def __init__(self, root: Path, opts: Options) -> None:
        super().__init__(root, opts)
        self.was_running: bool | None = None  # service state before the first stop
        self.installed = False
        self.started = False

    def uses_service(self) -> bool:
        return is_windows() and not self.opts.no_service

    def store_path(self) -> Path:
        configured = env_value(self.root, "PRECINCTMAP_DB_PATH", DEFAULT_STORE)
        return self.root / configured  # an absolute path wins over the root

    def uv(self, *args: str) -> subprocess.CompletedProcess[str]:
        # --frozen --no-dev: use the lockfile and don't pull the dev group back in.
        return run(["uv", "run", "--frozen", "--no-dev", *args], cwd=self.root, env=self.app_env())

    def app_env(self) -> dict[str, str]:
        env = merged_env(self.root)
        env.update(windows_python_override(self.root, env))
        return env

    def check_tools(self) -> None:
        needed = ["uv"] if self.opts.skip_web_build else ["uv", "corepack"]
        hints = {"uv": "winget install astral-sh.uv", "corepack": "install Node.js 22 LTS"}
        for tool in needed:
            if not shutil.which(tool):
                raise UpdateError(f"{tool} is not on PATH ({hints[tool]})")

    def check_update_rights(self) -> None:
        if not self.uses_service():
            return
        if service_state(self.opts.service, self.root) is not None and not is_admin():
            raise UpdateError(
                f"stopping and starting Windows service {self.opts.service} requires "
                "administrator rights. Open PowerShell with 'Run as administrator' and re-run."
            )

    def web_env(self) -> dict[str, str]:
        env = merged_env(self.root, {"COREPACK_ENABLE_DOWNLOAD_PROMPT": "0"})
        env.update(windows_python_override(self.root, env))
        return env

    def build_steps(self) -> list[tuple[list[str], Path]]:
        """(command, working directory) for each build step."""
        steps = [(["uv", "sync", "--frozen", "--no-dev"], self.root)]
        if not self.opts.skip_web_build:
            web = self.root / "app" / "web"
            steps.append((["corepack", "pnpm", "install", "--frozen-lockfile", "--silent"], web))
            steps.append((["corepack", "pnpm", "build"], web))
        return steps

    def build(self) -> None:
        say("Building the checked-out code (Python environment, web client)")
        env = self.web_env()
        for cmd, cwd in self.build_steps():
            run(cmd, cwd=cwd, env=env)

    def info(self, archive: Path) -> None:
        say("What this release contains")
        self.uv("precinctmap", "bundle", "info", str(archive))

    def _sc_control(self, action: str) -> None:
        proc = run(["sc.exe", action, self.opts.service], cwd=self.root, check=False)
        if proc.returncode == SC_ACCESS_DENIED:
            raise UpdateError(
                f"access denied running `sc.exe {action} {self.opts.service}`; "
                "run from an elevated PowerShell"
            )
        if action == "start" and proc.returncode != 0:
            raise UpdateError(f"command failed (exit {proc.returncode}): sc.exe start")

    def stop(self) -> None:
        if not self.uses_service():
            say("Not managing a service: make sure the app is stopped (it holds the store open)")
            return
        state = service_state(self.opts.service, self.root)
        self.installed = state is not None
        if self.was_running is None:
            self.was_running = state == "RUNNING"
        if state is None:
            print(
                f"note: service {self.opts.service} is not installed (see "
                "scripts\\windows\\install-service.ps1); make sure no app is running"
            )
        elif state != "STOPPED":
            say(f"Stopping service {self.opts.service}")
            self._sc_control("stop")
            wait_for_service(self.opts.service, self.root, "STOPPED")

    def load(self, archive: Path) -> None:
        self.uv("precinctmap", "bundle", "load", str(archive))

    def start(self) -> None:
        if not (self.uses_service() and self.installed):
            print("note: the app was not started (no service); start it yourself:")
            print("  uv run precinctmap serve   (or: Start-Service PrecinctMap)")
            return
        say(f"Starting service {self.opts.service}")
        self._sc_control("start")
        wait_for_service(self.opts.service, self.root, "RUNNING")
        self.started = True

    def wait_healthy(self) -> None:
        if self.started:
            url = health_url(self.root)
            say(f"Waiting for {url}")
            wait_until_healthy(lambda: http_status(url))

    def restart_previous(self) -> None:
        if self.uses_service() and self.installed and self.was_running:
            run(["sc.exe", "start", self.opts.service], cwd=self.root, check=False)
            print("The app was restarted with the previous data.", file=sys.stderr)
        else:
            print(
                "Nothing else changed. Start the app again yourself if it was running.",
                file=sys.stderr,
            )

    def rollback_hint(self, store: Path, backup: Path) -> str:
        s, b = self.rel(store), self.rel(backup)
        if self.uses_service():
            return (
                f"  Stop-Service {self.opts.service}; Move-Item -Force {b} {s}; "
                f"Start-Service {self.opts.service}\n"
                f"(also move {b}.wal to {s}.wal if it exists)"
            )
        return (
            f"  stop the app, then replace {s} with {b} (and {s}.wal with {b}.wal if it "
            "exists), then start the app"
        )


def make_controller(mode: str, root: Path, opts: Options) -> Controller:
    return DockerController(root, opts) if mode == "docker" else NativeController(root, opts)


# --- The swap --------------------------------------------------------------------------------


def swap_store(root: Path, ctrl: Controller, archive: Path, stamp: str) -> Path | None:
    """Stop the app, back up the store, load `archive` into an empty one and start the app.

    On any exception (including Ctrl-C) the partial new store is removed, the backup put back
    and the app restarted, then the exception propagates. Returns the backup path, or None if
    there was no store to back up.
    """
    store = ctrl.store_path()
    # Keep backups beside the store so `replace()` stays on the same drive/filesystem.
    backup = store.parent / "backups" / f"precinctmap-{stamp}.duckdb"
    moved: list[tuple[Path, Path]] = []
    loading = False
    try:
        ctrl.stop()
        if ctrl.build_after_stop:
            ctrl.build()
        if store.exists():
            say(f"Backing up the current data to {ctrl.rel(backup)}")
        backup_store(store, backup, moved)
        say("Loading the release into an empty store (checks every file and re-reconciles)")
        loading = True
        ctrl.load(archive)
        ctrl.start()
        ctrl.wait_healthy()
    except BaseException:
        print("error: the update failed; putting the previous data back", file=sys.stderr)
        rollback(ctrl, store, moved, loading=loading)
        raise
    return backup if moved else None


def rollback(
    ctrl: Controller, store: Path, moved: list[tuple[Path, Path]], *, loading: bool
) -> None:
    if loading:
        try:
            ctrl.stop()  # it may have the new store open
        except (UpdateError, OSError) as exc:
            print(f"warning: couldn't stop the app cleanly: {exc}", file=sys.stderr)
    restore_store(store, moved, loading=loading)
    ctrl.restart_previous()


# --- Orchestration ---------------------------------------------------------------------------


def confirm(prompt: str) -> bool:
    try:
        answer = input(prompt)
    except EOFError:
        return False
    return answer.strip().lower() in {"y", "yes"}


def run_update(opts: Options, root: Path) -> int:
    mode, why = resolve_mode(opts.mode, root)
    say(f"Mode: {mode} ({why})")
    ctrl = make_controller(mode, root, opts)
    ctrl.check_tools()
    if not opts.dry_run:
        ctrl.check_update_rights()
    archive = acquire_archive(opts, root)
    verify_archive(archive, required=opts.file is None)
    if not ctrl.build_after_stop:
        ctrl.build()
    ctrl.info(archive)
    if opts.dry_run:
        say(f"Dry run: nothing was changed. The archive is at {ctrl.rel(archive)}")
        return 0
    if not (opts.yes or confirm(ctrl.prompt)):
        print("Nothing changed.")
        return 0
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    backup = swap_store(root, ctrl, archive, stamp)
    say("Done: the new data is loaded")
    if backup is not None:
        print(f"\nThe previous data is in {ctrl.rel(backup)}. To go back to it:")
        print(ctrl.rollback_hint(ctrl.store_path(), backup))
        print("Delete the backup once you're happy with the new data (about 1 GB each).")
    return 0


def parse_args(argv: Sequence[str] | None = None) -> Options:
    parser = argparse.ArgumentParser(
        description=(__doc__ or "").split("\n\n", 1)[0],
        epilog="See the top of this file for the full description.",
    )
    parser.add_argument("--tag", default="", help="release tag (default: latest)")
    parser.add_argument("--file", type=Path, help=f"local {ARCHIVE_NAME} to load")
    parser.add_argument("--repo", default="", help="GitHub owner/name (default: origin remote)")
    parser.add_argument("--dry-run", action="store_true", help="verify and describe only")
    parser.add_argument("--yes", "-y", action="store_true", help="skip the confirmation prompt")
    parser.add_argument("--mode", choices=["auto", "docker", "native"], default="auto")
    parser.add_argument("--service", default="PrecinctMap", help="Windows service (native)")
    parser.add_argument("--no-service", action="store_true", help="don't stop/start a service")
    parser.add_argument("--skip-web-build", action="store_true", help="native: skip the web build")
    args = parser.parse_args(argv)
    return Options(
        tag=args.tag,
        file=args.file,
        repo=args.repo,
        dry_run=args.dry_run,
        yes=args.yes,
        mode=args.mode,
        service=args.service,
        no_service=args.no_service,
        skip_web_build=args.skip_web_build,
    )


def main(argv: Sequence[str] | None = None) -> int:
    opts = parse_args(argv)
    root = Path(__file__).resolve().parent.parent
    try:
        return run_update(opts, root)
    except (UpdateError, OSError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print("\ninterrupted", file=sys.stderr)
        return 130


if __name__ == "__main__":
    sys.exit(main())
