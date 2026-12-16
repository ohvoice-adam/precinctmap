"""scripts/update_data.py: archive checks, store swap and rollback, health polling, modes."""

import hashlib
import importlib.util
import subprocess
import sys
import urllib.error
from collections.abc import Callable, Sequence
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parent.parent / "scripts" / "update_data.py"
spec = importlib.util.spec_from_file_location("update_data", SCRIPT)
assert spec is not None and spec.loader is not None
ud = importlib.util.module_from_spec(spec)
sys.modules["update_data"] = ud
spec.loader.exec_module(ud)

UpdateError = ud.UpdateError


# --- Helpers ---------------------------------------------------------------------------------


@pytest.fixture(autouse=True)
def clean_env(monkeypatch):
    for name in (
        "PRECINCTMAP_HOST",
        "PRECINCTMAP_PORT",
        "PRECINCTMAP_DB_PATH",
        "PRECINCTMAP_RELEASE_REPO",
        "VITE_ORG_NAME",
    ):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setattr(ud.time, "sleep", lambda _s: None)


@pytest.fixture
def root(tmp_path) -> Path:
    base = tmp_path.resolve() / "repo"
    (base / "data").mkdir(parents=True)
    return base


class Recorder:
    """Stands in for `run`: records commands, answers from `reply(cmd) -> (code, stdout)`."""

    def __init__(self, reply: Callable[[list[str]], tuple[int, str]] | None = None) -> None:
        self.calls: list[list[str]] = []
        self.envs: list[dict[str, str] | None] = []
        self.cwds: list[Path] = []
        self.reply = reply or (lambda _cmd: (0, ""))

    def __call__(self, cmd, *, cwd, env=None, check=True, capture=False):
        cmd = list(cmd)
        self.calls.append(cmd)
        self.envs.append(None if env is None else dict(env))
        self.cwds.append(cwd)
        code, out = self.reply(cmd)
        if check and code != 0:
            raise UpdateError(f"command failed (exit {code}): {' '.join(cmd)}")
        return subprocess.CompletedProcess(cmd, code, out, "")

    def commands(self) -> list[str]:
        return [" ".join(c) for c in self.calls]


def make_archive(directory: Path, *, sidecar: bool = True, content: bytes = b"bundle") -> Path:
    directory.mkdir(parents=True, exist_ok=True)
    archive = directory / ud.ARCHIVE_NAME
    archive.write_bytes(content)
    if sidecar:
        digest = hashlib.sha256(content).hexdigest()
        (directory / f"{ud.ARCHIVE_NAME}.sha256").write_text(
            f"{digest}  {ud.ARCHIVE_NAME}\n", encoding="utf-8"
        )
    return archive


def seed_store(root: Path, *, wal: bool = True) -> Path:
    store = root / "data" / "precinctmap.duckdb"
    store.write_bytes(b"old-store")
    if wal:
        store.with_name(store.name + ".wal").write_bytes(b"old-wal")
    return store


class FakeController(ud.Controller):
    """Records the calls swap_store makes; `fail_at` names the step that raises."""

    mode = "fake"

    def __init__(self, root: Path, fail_at: str = "", error: BaseException | None = None) -> None:
        super().__init__(root, ud.Options())
        self.events: list[str] = []
        self.fail_at = fail_at
        self.error = error or UpdateError(f"{fail_at} failed")

    def step(self, name: str) -> None:
        self.events.append(name)
        if name == self.fail_at:
            raise self.error

    def load(self, archive: Path) -> None:
        store = self.store_path()
        store.write_bytes(b"new-partial")  # bundle load creates the store as it goes
        store.with_name(store.name + ".wal").write_bytes(b"new-wal")
        self.step("load")

    def start(self) -> None:
        self.step("start")

    def wait_healthy(self) -> None:
        self.step("wait_healthy")

    def stop(self) -> None:
        self.events.append("stop")

    def restart_previous(self) -> None:
        self.events.append("restart_previous")


# --- sha256 ----------------------------------------------------------------------------------


def test_verify_archive_matching_hash(root, capsys):
    archive = make_archive(root / "data" / "releases" / "latest")
    assert ud.verify_archive(archive, required=True) is True
    assert "OK" in capsys.readouterr().out


def test_verify_archive_accepts_binary_marker_and_uppercase(root):
    archive = make_archive(root / "data" / "releases" / "latest")
    digest = hashlib.sha256(archive.read_bytes()).hexdigest().upper()
    sidecar = archive.with_name(archive.name + ".sha256")
    sidecar.write_text(f"{digest} *{ud.ARCHIVE_NAME}\n", encoding="utf-8")
    assert ud.verify_archive(archive, required=True) is True


def test_verify_archive_mismatch(root):
    archive = make_archive(root / "data" / "releases" / "latest")
    sidecar = archive.with_name(archive.name + ".sha256")
    sidecar.write_text(f"{'0' * 64}  {ud.ARCHIVE_NAME}\n", encoding="utf-8")
    with pytest.raises(UpdateError, match="sha256 mismatch"):
        ud.verify_archive(archive, required=True)


def test_verify_archive_rejects_garbage_sidecar(root):
    archive = make_archive(root / "data" / "releases" / "latest")
    archive.with_name(archive.name + ".sha256").write_text("not a hash\n", encoding="utf-8")
    with pytest.raises(UpdateError, match="does not hold a sha256"):
        ud.verify_archive(archive, required=True)


def test_verify_archive_missing_sidecar_is_a_note_for_a_local_file(root, capsys):
    archive = make_archive(root / "data" / "releases" / "local", sidecar=False)
    assert ud.verify_archive(archive, required=False) is False
    assert "no .sha256" in capsys.readouterr().out


def test_verify_archive_missing_sidecar_is_an_error_for_a_release(root):
    archive = make_archive(root / "data" / "releases" / "latest", sidecar=False)
    with pytest.raises(UpdateError, match=r"no precinctmap-data\.tar\.gz\.sha256"):
        ud.verify_archive(archive, required=True)


def test_sha256_of_streams_large_files(root):
    big = root / "big.bin"
    payload = b"x" * (ud.CHUNK * 2 + 17)
    big.write_bytes(payload)
    assert ud.sha256_of(big) == hashlib.sha256(payload).hexdigest()


# --- --file staging --------------------------------------------------------------------------


def test_file_outside_data_is_copied_to_releases_local(root, tmp_path):
    source = make_archive(tmp_path / "elsewhere")
    archive = ud.stage_local_file(source, root)
    assert archive == root / "data" / "releases" / "local" / ud.ARCHIVE_NAME
    assert archive.read_bytes() == source.read_bytes()
    assert archive.with_name(archive.name + ".sha256").is_file()
    assert source.is_file()  # the original is left alone


def test_file_outside_data_without_sidecar(root, tmp_path):
    source = make_archive(tmp_path / "elsewhere", sidecar=False)
    archive = ud.stage_local_file(source, root)
    assert not archive.with_name(archive.name + ".sha256").exists()


def test_file_inside_data_is_used_in_place(root):
    source = make_archive(root / "data" / "releases" / "v1")
    assert ud.stage_local_file(source, root) == source
    assert not (root / "data" / "releases" / "local").exists()


def test_file_inside_data_via_dotdot_is_still_inside(root):
    source = make_archive(root / "data" / "releases" / "v1")
    tricky = root / "data" / "releases" / ".." / "releases" / "v1" / ud.ARCHIVE_NAME
    assert ud.stage_local_file(tricky, root) == source


def test_missing_file_is_an_error(root):
    with pytest.raises(UpdateError, match="does not exist"):
        ud.stage_local_file(root / "nope.tar.gz", root)


def test_acquire_archive_rejects_path_like_tags(root):
    with pytest.raises(UpdateError, match="invalid tag"):
        ud.acquire_archive(ud.Options(tag="../evil", repo="o/n"), root)


# --- download --------------------------------------------------------------------------------


def test_download_release_uses_gh_when_present(root, monkeypatch):
    rec = Recorder()
    monkeypatch.setattr(ud, "run", rec)
    monkeypatch.setattr(ud.shutil, "which", lambda name: "/usr/bin/gh" if name == "gh" else None)
    ud.download_release("acme/maps", "data-1", root / "data" / "releases" / "data-1", root)
    cmd = rec.calls[0]
    assert cmd[:4] == ["gh", "release", "download", "data-1"]
    assert cmd[cmd.index("--repo") + 1] == "acme/maps"
    assert cmd[cmd.index("--pattern") + 1] == f"{ud.ARCHIVE_NAME}*"
    assert "--clobber" in cmd


def test_download_release_latest_has_no_tag_argument(root, monkeypatch):
    rec = Recorder()
    monkeypatch.setattr(ud, "run", rec)
    monkeypatch.setattr(ud.shutil, "which", lambda name: "/usr/bin/gh" if name == "gh" else None)
    ud.download_release("acme/maps", "", root / "data" / "releases" / "latest", root)
    assert rec.calls[0][:3] == ["gh", "release", "download"]
    assert rec.calls[0][3] == "--repo"


def test_download_release_falls_back_to_https(root, monkeypatch):
    urls: list[str] = []

    def fake_download(url: str, dest: Path, attempts: int = 3) -> None:
        urls.append(url)
        dest.write_bytes(b"x")

    monkeypatch.setattr(ud.shutil, "which", lambda _name: None)
    monkeypatch.setattr(ud, "download_http", fake_download)
    ud.download_release("acme/maps", "", root / "data" / "releases" / "latest", root)
    base = "https://github.com/acme/maps/releases/latest/download"
    assert urls == [f"{base}/{ud.ARCHIVE_NAME}", f"{base}/{ud.ARCHIVE_NAME}.sha256"]
    ud.download_release("acme/maps", "data-2", root / "data" / "releases" / "data-2", root)
    assert urls[2].startswith("https://github.com/acme/maps/releases/download/data-2/")


class FakeResponse:
    def __init__(self, body: bytes = b"payload", status: int = 200) -> None:
        self.body, self.status, self.pos = body, status, 0

    def __enter__(self):
        return self

    def __exit__(self, *_exc):
        return False

    def read(self, size: int = -1) -> bytes:
        chunk = self.body[self.pos :] if size < 0 else self.body[self.pos : self.pos + size]
        self.pos += len(chunk)
        return chunk


def test_download_http_retries_then_succeeds(root, monkeypatch):
    attempts = []

    def flaky(url, timeout):
        attempts.append(url)
        if len(attempts) < 3:
            raise urllib.error.URLError("boom")
        return FakeResponse(b"payload")

    monkeypatch.setattr(ud.urllib.request, "urlopen", flaky)
    dest = root / "data" / "out.bin"
    ud.download_http("https://example.org/x", dest)
    assert len(attempts) == 3
    assert dest.read_bytes() == b"payload"
    assert not dest.with_name("out.bin.part").exists()


def test_download_http_gives_up_after_three_tries(root, monkeypatch):
    calls = []

    def always_fails(url, timeout):
        calls.append(url)
        raise urllib.error.URLError("down")

    monkeypatch.setattr(ud.urllib.request, "urlopen", always_fails)
    with pytest.raises(UpdateError, match="after 3 tries"):
        ud.download_http("https://example.org/x", root / "data" / "out.bin")
    assert len(calls) == 3


@pytest.mark.parametrize(
    ("url", "expected"),
    [
        ("git@github.com:acme/maps.git", "acme/maps"),
        ("https://github.com/acme/maps.git", "acme/maps"),
        ("https://github.com/acme/maps", "acme/maps"),
        ("https://gitlab.com/acme/maps.git", ""),
        ("", ""),
    ],
)
def test_repo_from_git(root, monkeypatch, url, expected):
    monkeypatch.setattr(ud, "run", Recorder(lambda _c: (0, url + "\n")))
    assert ud.repo_from_git(root) == expected


def test_resolve_repo_precedence(root, monkeypatch):
    monkeypatch.setattr(ud, "repo_from_git", lambda _root: "git/origin")
    assert ud.resolve_repo(ud.Options(), root) == "git/origin"
    (root / ".env").write_text("PRECINCTMAP_RELEASE_REPO=dotenv/repo\n", encoding="utf-8")
    assert ud.resolve_repo(ud.Options(), root) == "dotenv/repo"
    monkeypatch.setenv("PRECINCTMAP_RELEASE_REPO", "env/repo")
    assert ud.resolve_repo(ud.Options(), root) == "env/repo"
    assert ud.resolve_repo(ud.Options(repo="flag/repo"), root) == "flag/repo"


def test_resolve_repo_fails_when_unknown(root, monkeypatch):
    monkeypatch.setattr(ud, "repo_from_git", lambda _root: "")
    with pytest.raises(UpdateError, match="--repo"):
        ud.resolve_repo(ud.Options(), root)


# --- .env and health URL ---------------------------------------------------------------------


def test_health_url_defaults(root):
    assert ud.health_url(root) == "http://127.0.0.1:8000/api/health"


def test_health_url_from_dotenv(root):
    (root / ".env").write_text(
        "# comment\nPRECINCTMAP_HOST=10.1.2.3  # private net\nexport PRECINCTMAP_PORT='8123'\n",
        encoding="utf-8",
    )
    assert ud.health_url(root) == "http://10.1.2.3:8123/api/health"


def test_health_url_environment_beats_dotenv(root, monkeypatch):
    (root / ".env").write_text("PRECINCTMAP_PORT=8123\n", encoding="utf-8")
    monkeypatch.setenv("PRECINCTMAP_PORT", "9000")
    assert ud.health_url(root).endswith(":9000/api/health")


@pytest.mark.parametrize("wildcard", ["0.0.0.0", "::"])
def test_health_url_wildcard_host_checks_loopback(root, wildcard):
    (root / ".env").write_text(f"PRECINCTMAP_HOST={wildcard}\n", encoding="utf-8")
    assert ud.health_url(root) == "http://127.0.0.1:8000/api/health"


def test_health_url_brackets_ipv6(root):
    (root / ".env").write_text("PRECINCTMAP_HOST=fd00::5\n", encoding="utf-8")
    assert ud.health_url(root) == "http://[fd00::5]:8000/api/health"


def test_read_dotenv_handles_bom_blank_values_and_junk(root):
    (root / ".env").write_bytes(
        b'\xef\xbb\xbfA=1\n\nnot a setting\nB=\nC="two words"\nD=x # note\n'
    )
    assert ud.read_dotenv(root / ".env") == {"A": "1", "B": "", "C": "two words", "D": "x"}
    assert ud.read_dotenv(root / "missing.env") == {}


# --- Health polling --------------------------------------------------------------------------


def test_wait_until_healthy_succeeds_after_starting():
    statuses = iter(["starting", "starting", "healthy"])
    seen = []

    def probe() -> str:
        seen.append(1)
        return next(statuses)

    ud.wait_until_healthy(probe, timeout=5, interval=0)
    assert len(seen) == 3


def test_wait_until_healthy_times_out():
    with pytest.raises(UpdateError, match="not healthy within"):
        ud.wait_until_healthy(lambda: "starting", timeout=0, interval=0)


def test_wait_until_healthy_times_out_after_polling(monkeypatch):
    clock = iter([0.0, 1.0, 2.0, 200.0])
    monkeypatch.setattr(ud.time, "monotonic", lambda: next(clock))
    probes = []
    with pytest.raises(UpdateError, match="last status: starting"):
        ud.wait_until_healthy(lambda: probes.append(1) or "starting", timeout=120, interval=2)
    assert len(probes) == 3


def test_wait_until_healthy_fails_fast_on_unhealthy():
    with pytest.raises(UpdateError, match="unhealthy"):
        ud.wait_until_healthy(lambda: "unhealthy", timeout=60, interval=0)


def test_http_status_maps_responses(monkeypatch):
    monkeypatch.setattr(ud, "open_loopback", lambda url, timeout: FakeResponse())
    assert ud.http_status("http://x/api/health") == "healthy"
    monkeypatch.setattr(ud, "open_loopback", lambda url, timeout: FakeResponse(status=503))
    assert ud.http_status("http://x/api/health") == "starting"

    def refused(url, timeout):
        raise urllib.error.URLError("connection refused")

    monkeypatch.setattr(ud, "open_loopback", refused)
    assert ud.http_status("http://x/api/health") == "starting"


def test_http_status_http_error_counts_as_starting(monkeypatch):
    def boom(url, timeout):
        raise urllib.error.HTTPError(url, 500, "err", {}, None)  # type: ignore[arg-type]

    monkeypatch.setattr(ud, "open_loopback", boom)
    assert ud.http_status("http://x/api/health") == "starting"


def test_docker_status_inspects_the_container(root, monkeypatch):
    def reply(cmd: list[str]) -> tuple[int, str]:
        return (0, "abc123\n") if "ps" in cmd else (0, "healthy\n")

    rec = Recorder(reply)
    monkeypatch.setattr(ud, "run", rec)
    assert ud.docker_status(root) == "healthy"
    assert rec.calls[1] == ["docker", "inspect", "--format", "{{.State.Health.Status}}", "abc123"]


def test_docker_status_without_container_is_starting(root, monkeypatch):
    monkeypatch.setattr(ud, "run", Recorder(lambda _c: (0, "\n")))
    assert ud.docker_status(root) == "starting"


def test_docker_controller_wait_healthy_polls_docker(root, monkeypatch):
    statuses = iter(["starting", "healthy"])
    monkeypatch.setattr(ud, "docker_status", lambda _root: next(statuses))
    ud.DockerController(root, ud.Options()).wait_healthy()


def test_native_controller_polls_http_when_service_started(root, monkeypatch):
    (root / ".env").write_text("PRECINCTMAP_PORT=8765\n", encoding="utf-8")
    urls = []

    def fake_status(url: str) -> str:
        urls.append(url)
        return "healthy" if len(urls) == 2 else "starting"

    monkeypatch.setattr(ud, "http_status", fake_status)
    ctrl = ud.NativeController(root, ud.Options())
    ctrl.wait_healthy()  # service never started: no polling
    assert urls == []
    ctrl.started = True
    ctrl.wait_healthy()
    assert urls == ["http://127.0.0.1:8765/api/health"] * 2


# --- Mode detection --------------------------------------------------------------------------


def test_auto_mode_is_native_on_windows(root, monkeypatch):
    (root / "docker-compose.yml").write_text("services: {}\n", encoding="utf-8")
    monkeypatch.setattr(ud, "is_windows", lambda: True)
    mode, why = ud.resolve_mode("auto", root, lambda: True)
    assert mode == "native"
    assert "Windows" in why


def test_auto_mode_is_native_without_compose_file(root, monkeypatch):
    monkeypatch.setattr(ud, "is_windows", lambda: False)
    assert ud.resolve_mode("auto", root, lambda: True)[0] == "native"


def test_auto_mode_is_native_when_docker_is_not_running(root, monkeypatch):
    (root / "docker-compose.yml").write_text("services: {}\n", encoding="utf-8")
    monkeypatch.setattr(ud, "is_windows", lambda: False)
    mode, why = ud.resolve_mode("auto", root, lambda: False)
    assert mode == "native"
    assert "Docker" in why


def test_auto_mode_is_docker_when_available(root, monkeypatch):
    (root / "docker-compose.yml").write_text("services: {}\n", encoding="utf-8")
    monkeypatch.setattr(ud, "is_windows", lambda: False)
    assert ud.resolve_mode("auto", root, lambda: True)[0] == "docker"


def test_explicit_modes(root, monkeypatch):
    monkeypatch.setattr(ud, "is_windows", lambda: True)
    assert ud.resolve_mode("native", root, lambda: True)[0] == "native"
    assert ud.resolve_mode("docker", root, lambda: True)[0] == "docker"
    with pytest.raises(UpdateError, match="Docker"):
        ud.resolve_mode("docker", root, lambda: False)


def test_docker_ready_false_without_docker_cli(monkeypatch):
    monkeypatch.setattr(ud.shutil, "which", lambda _name: None)
    assert ud.docker_ready() is False


def test_docker_ready_reflects_daemon(monkeypatch):
    monkeypatch.setattr(ud.shutil, "which", lambda _name: "/usr/bin/docker")
    monkeypatch.setattr(
        ud.subprocess, "run", lambda *a, **k: subprocess.CompletedProcess(a, 1, "", "")
    )
    assert ud.docker_ready() is False
    monkeypatch.setattr(
        ud.subprocess, "run", lambda *a, **k: subprocess.CompletedProcess(a, 0, "", "")
    )
    assert ud.docker_ready() is True

    def timeout(*_a, **_k):
        raise subprocess.TimeoutExpired("docker", 20)

    monkeypatch.setattr(ud.subprocess, "run", timeout)
    assert ud.docker_ready() is False


# --- Command building ------------------------------------------------------------------------


def test_docker_commands(root, monkeypatch):
    rec = Recorder()
    monkeypatch.setattr(ud, "run", rec)
    archive = make_archive(root / "data" / "releases" / "latest")
    ctrl = ud.DockerController(root, ud.Options())
    ctrl.build()
    ctrl.info(archive)
    ctrl.stop()
    ctrl.load(archive)
    ctrl.start()
    rel = "data/releases/latest/precinctmap-data.tar.gz"
    assert rec.commands() == [
        "docker compose build --quiet precinctmap",
        f"docker compose run --rm --no-deps precinctmap precinctmap bundle info {rel}",
        "docker compose stop precinctmap",
        f"docker compose run --rm --no-deps precinctmap precinctmap bundle load {rel}",
        "docker compose up -d precinctmap",
    ]
    assert all(cwd == root for cwd in rec.cwds)


def test_native_build_steps_full_and_skipped(root):
    full = ud.NativeController(root, ud.Options()).build_steps()
    web = root / "app" / "web"
    assert full == [
        (["uv", "sync", "--frozen", "--no-dev"], root),
        (["corepack", "pnpm", "install", "--frozen-lockfile", "--silent"], web),
        (["corepack", "pnpm", "build"], web),
    ]
    skipped = ud.NativeController(root, ud.Options(skip_web_build=True)).build_steps()
    assert skipped == [(["uv", "sync", "--frozen", "--no-dev"], root)]


def test_native_build_passes_corepack_and_org_name(root, monkeypatch):
    (root / ".env").write_text("VITE_ORG_NAME=Civic Group\n", encoding="utf-8")
    rec = Recorder()
    monkeypatch.setattr(ud, "run", rec)
    ud.NativeController(root, ud.Options()).build()
    assert len(rec.calls) == 3
    for env in rec.envs:
        assert env is not None
        assert env["COREPACK_ENABLE_DOWNLOAD_PROMPT"] == "0"
        assert env["VITE_ORG_NAME"] == "Civic Group"


def test_native_build_omits_empty_org_name(root):
    env = ud.NativeController(root, ud.Options()).web_env()
    assert "VITE_ORG_NAME" not in env


def test_native_info_and_load_use_uv_with_the_archive(root, monkeypatch):
    rec = Recorder()
    monkeypatch.setattr(ud, "run", rec)
    archive = make_archive(root / "data" / "releases" / "latest")
    ctrl = ud.NativeController(root, ud.Options())
    ctrl.info(archive)
    ctrl.load(archive)
    base = "uv run --frozen --no-dev precinctmap bundle"
    assert rec.commands() == [f"{base} info {archive}", f"{base} load {archive}"]


def test_native_check_tools(root, monkeypatch):
    monkeypatch.setattr(ud.shutil, "which", lambda name: None if name == "corepack" else "/x")
    with pytest.raises(UpdateError, match="corepack"):
        ud.NativeController(root, ud.Options()).check_tools()
    ud.NativeController(root, ud.Options(skip_web_build=True)).check_tools()
    monkeypatch.setattr(ud.shutil, "which", lambda _name: None)
    with pytest.raises(UpdateError, match="uv"):
        ud.NativeController(root, ud.Options(skip_web_build=True)).check_tools()


def test_native_store_follows_db_path_setting(root, monkeypatch):
    ctrl = ud.NativeController(root, ud.Options())
    assert ctrl.store_path() == root / "data" / "precinctmap.duckdb"
    (root / ".env").write_text("PRECINCTMAP_DB_PATH=data/other.duckdb\n", encoding="utf-8")
    assert ctrl.store_path() == root / "data" / "other.duckdb"
    assert ud.DockerController(root, ud.Options()).store_path().name == "precinctmap.duckdb"


def sc_reply(states: list[str]) -> Callable[[list[str]], tuple[int, str]]:
    """Answer `sc.exe query` from `states` in turn (the last repeats); None = not installed."""
    queue = list(states)

    def reply(cmd: list[str]) -> tuple[int, str]:
        if cmd[:2] == ["sc.exe", "query"]:
            state = queue.pop(0) if len(queue) > 1 else queue[0]
            if state == "MISSING":
                return ud.SC_NOT_FOUND, "FAILED 1060: does not exist"
            return 0, f"SERVICE_NAME: x\n        STATE              : 4  {state}\n"
        return 0, ""

    return reply


def test_native_stop_stops_a_running_service(root, monkeypatch):
    rec = Recorder(sc_reply(["RUNNING", "STOP_PENDING", "STOPPED"]))
    monkeypatch.setattr(ud, "run", rec)
    monkeypatch.setattr(ud, "is_windows", lambda: True)
    ctrl = ud.NativeController(root, ud.Options(service="MapSvc"))
    ctrl.stop()
    assert ["sc.exe", "stop", "MapSvc"] in rec.calls
    assert ctrl.was_running is True
    assert ctrl.installed is True


def test_native_stop_remembers_first_state_only(root, monkeypatch):
    rec = Recorder(sc_reply(["STOPPED"]))
    monkeypatch.setattr(ud, "run", rec)
    monkeypatch.setattr(ud, "is_windows", lambda: True)
    ctrl = ud.NativeController(root, ud.Options())
    ctrl.stop()
    assert ctrl.was_running is False
    rec.reply = sc_reply(["RUNNING", "STOPPED"])
    ctrl.stop()  # rollback stops again after a start
    assert ctrl.was_running is False


def test_native_stop_notes_a_missing_service(root, monkeypatch, capsys):
    rec = Recorder(sc_reply(["MISSING"]))
    monkeypatch.setattr(ud, "run", rec)
    monkeypatch.setattr(ud, "is_windows", lambda: True)
    ctrl = ud.NativeController(root, ud.Options())
    ctrl.stop()
    assert ctrl.installed is False
    assert not any(c[:2] == ["sc.exe", "stop"] for c in rec.calls)
    assert "not installed" in capsys.readouterr().out
    ctrl.start()
    assert not any(c[:2] == ["sc.exe", "start"] for c in rec.calls)


def test_native_no_service_never_touches_sc(root, monkeypatch):
    rec = Recorder()
    monkeypatch.setattr(ud, "run", rec)
    monkeypatch.setattr(ud, "is_windows", lambda: True)
    ctrl = ud.NativeController(root, ud.Options(no_service=True))
    ctrl.stop()
    ctrl.start()
    ctrl.wait_healthy()
    ctrl.restart_previous()
    assert rec.calls == []


def test_native_service_is_ignored_off_windows(root, monkeypatch):
    rec = Recorder()
    monkeypatch.setattr(ud, "run", rec)
    monkeypatch.setattr(ud, "is_windows", lambda: False)
    ctrl = ud.NativeController(root, ud.Options())
    ctrl.stop()
    ctrl.start()
    assert rec.calls == []


def test_native_start_starts_service_and_enables_health_poll(root, monkeypatch):
    rec = Recorder(sc_reply(["RUNNING"]))
    monkeypatch.setattr(ud, "run", rec)
    monkeypatch.setattr(ud, "is_windows", lambda: True)
    ctrl = ud.NativeController(root, ud.Options(service="MapSvc"))
    ctrl.installed = True
    ctrl.start()
    assert ["sc.exe", "start", "MapSvc"] in rec.calls
    assert ctrl.started is True


def test_native_restart_previous_only_if_it_was_running(root, monkeypatch):
    rec = Recorder()
    monkeypatch.setattr(ud, "run", rec)
    monkeypatch.setattr(ud, "is_windows", lambda: True)
    ctrl = ud.NativeController(root, ud.Options(service="MapSvc"))
    ctrl.installed, ctrl.was_running = True, False
    ctrl.restart_previous()
    assert rec.calls == []
    ctrl.was_running = True
    ctrl.restart_previous()
    assert rec.calls == [["sc.exe", "start", "MapSvc"]]


def test_service_state_parses_and_flags_unreadable_output(root, monkeypatch):
    monkeypatch.setattr(ud, "run", Recorder(sc_reply(["RUNNING"])))
    assert ud.service_state("x", root) == "RUNNING"
    # Localized sc.exe output (German) still parses the state token.
    monkeypatch.setattr(
        ud, "run", Recorder(lambda _c: (0, "SERVICE_NAME: x\n        ZUSTAND : 4  STOPPED\n"))
    )
    assert ud.service_state("x", root) == "STOPPED"
    monkeypatch.setattr(ud, "run", Recorder(lambda _c: (5, "Access is denied")))
    with pytest.raises(UpdateError, match="elevated PowerShell"):
        ud.service_state("x", root)
    monkeypatch.setattr(ud, "run", Recorder(lambda _c: (1, "garbage")))
    with pytest.raises(UpdateError, match="can't read the state"):
        ud.service_state("x", root)


def test_native_elevation_preflight_and_sc_access_denied(root, monkeypatch):
    monkeypatch.setattr(ud, "is_windows", lambda: True)
    monkeypatch.setattr(ud, "is_admin", lambda: False)
    monkeypatch.setattr(ud, "run", Recorder(sc_reply(["RUNNING"])))
    ctrl = ud.NativeController(root, ud.Options(service="MapSvc"))
    with pytest.raises(UpdateError, match="administrator rights"):
        ctrl.check_update_rights()
    monkeypatch.setattr(ud, "is_admin", lambda: True)
    ctrl.check_update_rights()  # passes when elevated

    def deny_stop(cmd: list[str]) -> tuple[int, str]:
        if cmd[:2] == ["sc.exe", "stop"]:
            return ud.SC_ACCESS_DENIED, "denied"
        return 0, ": 4 RUNNING"

    monkeypatch.setattr(ud, "run", Recorder(deny_stop))
    with pytest.raises(UpdateError, match="elevated PowerShell"):
        ctrl.stop()


def test_native_uv_passes_dotenv_settings(root, monkeypatch):
    (root / ".env").write_text(
        "PRECINCTMAP_DUCKDB_EXT_DIR=data/duckdb_ext\nPRECINCTMAP_DB_PATH=data/custom.duckdb\n",
        encoding="utf-8",
    )
    rec = Recorder()
    monkeypatch.setattr(ud, "run", rec)
    archive = make_archive(root / "data" / "releases" / "latest")
    ud.NativeController(root, ud.Options()).load(archive)
    assert rec.envs[0] is not None
    assert rec.envs[0]["PRECINCTMAP_DUCKDB_EXT_DIR"] == "data/duckdb_ext"
    assert rec.envs[0]["PRECINCTMAP_DB_PATH"] == "data/custom.duckdb"


def test_wait_for_service_times_out(root, monkeypatch):
    monkeypatch.setattr(ud, "run", Recorder(sc_reply(["RUNNING"])))
    with pytest.raises(UpdateError, match="did not reach STOPPED"):
        ud.wait_for_service("x", root, "STOPPED", timeout=0)


def test_rollback_hints_name_the_backup(root, monkeypatch):
    store = root / "data" / "precinctmap.duckdb"
    backup = root / "data" / "backups" / "precinctmap-1.duckdb"
    hint = ud.DockerController(root, ud.Options()).rollback_hint(store, backup)
    assert "docker compose stop && mv data/backups/precinctmap-1.duckdb" in hint
    monkeypatch.setattr(ud, "is_windows", lambda: True)
    hint = ud.NativeController(root, ud.Options(service="MapSvc")).rollback_hint(store, backup)
    assert "Stop-Service MapSvc" in hint
    assert "Start-Service MapSvc" in hint
    hint = ud.NativeController(root, ud.Options(no_service=True)).rollback_hint(store, backup)
    assert "stop the app" in hint


# --- Store swap and rollback -----------------------------------------------------------------


def test_swap_success_keeps_new_store_and_backup(root):
    store = seed_store(root)
    ctrl = FakeController(root)
    backup = ud.swap_store(root, ctrl, root / "data" / "x.tar.gz", "20261101-120000")
    assert backup == root / "data" / "backups" / "precinctmap-20261101-120000.duckdb"
    assert backup.read_bytes() == b"old-store"
    assert backup.with_name(backup.name + ".wal").read_bytes() == b"old-wal"
    assert store.read_bytes() == b"new-partial"
    assert ctrl.events == ["stop", "load", "start", "wait_healthy"]


def test_swap_without_existing_store_returns_no_backup(root):
    ctrl = FakeController(root)
    assert ud.swap_store(root, ctrl, root / "data" / "x.tar.gz", "s") is None
    assert (root / "data" / "precinctmap.duckdb").read_bytes() == b"new-partial"


@pytest.mark.parametrize("fail_at", ["load", "start", "wait_healthy"])
def test_failure_after_swap_restores_store_and_wal_and_restarts(root, fail_at):
    store = seed_store(root)
    wal = store.with_name(store.name + ".wal")
    ctrl = FakeController(root, fail_at=fail_at)
    with pytest.raises(UpdateError, match=f"{fail_at} failed"):
        ud.swap_store(root, ctrl, root / "data" / "x.tar.gz", "20261101-120000")
    assert store.read_bytes() == b"old-store"
    assert wal.read_bytes() == b"old-wal"
    backups = root / "data" / "backups"
    assert list(backups.iterdir()) == []  # moved back, not copied
    assert ctrl.events[-2:] == ["stop", "restart_previous"]


def test_keyboard_interrupt_rolls_back_too(root):
    store = seed_store(root)
    ctrl = FakeController(root, fail_at="load", error=KeyboardInterrupt())
    with pytest.raises(KeyboardInterrupt):
        ud.swap_store(root, ctrl, root / "data" / "x.tar.gz", "s")
    assert store.read_bytes() == b"old-store"
    assert store.with_name(store.name + ".wal").read_bytes() == b"old-wal"
    assert "restart_previous" in ctrl.events


def test_unexpected_exception_rolls_back_too(root):
    store = seed_store(root, wal=False)
    ctrl = FakeController(root, fail_at="start", error=RuntimeError("surprise"))
    with pytest.raises(RuntimeError, match="surprise"):
        ud.swap_store(root, ctrl, root / "data" / "x.tar.gz", "s")
    assert store.read_bytes() == b"old-store"
    assert not store.with_name(store.name + ".wal").exists()  # the partial new .wal is gone


def test_failed_first_load_leaves_no_partial_store(root):
    ctrl = FakeController(root, fail_at="load")
    with pytest.raises(UpdateError):
        ud.swap_store(root, ctrl, root / "data" / "x.tar.gz", "s")
    assert not (root / "data" / "precinctmap.duckdb").exists()
    assert not (root / "data" / "precinctmap.duckdb.wal").exists()


def test_failed_backup_move_restores_what_was_moved(root, monkeypatch):
    store = seed_store(root)
    real = ud.retry_fs

    def fail_wal(action, what):
        if "wal" in what and "restore" not in what:
            raise UpdateError("wal is locked")
        real(action, what)

    monkeypatch.setattr(ud, "retry_fs", fail_wal)
    ctrl = FakeController(root)
    with pytest.raises(UpdateError, match="wal is locked"):
        ud.swap_store(root, ctrl, root / "data" / "x.tar.gz", "s")
    assert store.read_bytes() == b"old-store"  # the first move was undone
    assert store.with_name(store.name + ".wal").read_bytes() == b"old-wal"  # never touched
    assert "load" not in ctrl.events


def test_rollback_survives_a_failing_stop(root, capsys):
    store = seed_store(root)

    class StopFailsOnSecondCall(FakeController):
        def __init__(self, root: Path, **kw) -> None:
            super().__init__(root, **kw)
            self.stop_calls = 0

        def stop(self) -> None:
            self.stop_calls += 1
            if self.stop_calls > 1:
                raise UpdateError("service stuck")
            super().stop()

    ctrl = StopFailsOnSecondCall(root, fail_at="load")
    with pytest.raises(UpdateError, match="load failed"):
        ud.swap_store(root, ctrl, root / "data" / "x.tar.gz", "s")
    assert store.read_bytes() == b"old-store"
    assert "service stuck" in capsys.readouterr().err
    assert "restart_previous" in ctrl.events


def test_stop_timeout_restarts_previous_service(root):
    store = seed_store(root)

    class StopTimesOut(FakeController):
        def stop(self) -> None:
            self.events.append("stop")
            raise UpdateError("did not reach STOPPED")

    ctrl = StopTimesOut(root)
    with pytest.raises(UpdateError, match="STOPPED"):
        ud.swap_store(root, ctrl, root / "data" / "x.tar.gz", "s")
    assert store.read_bytes() == b"old-store"
    assert ctrl.events == ["stop", "restart_previous"]


def test_retry_fs_retries_permission_errors():
    attempts = []

    def flaky() -> None:
        attempts.append(1)
        if len(attempts) < 4:
            raise PermissionError("in use")

    ud.retry_fs(flaky, "can't move x")
    assert len(attempts) == 4


def test_retry_fs_gives_a_clear_error_when_the_lock_persists():
    def locked() -> None:
        raise PermissionError("in use")

    with pytest.raises(UpdateError, match="stop anything holding it"):
        ud.retry_fs(locked, "can't move precinctmap.duckdb")


# --- Whole run -------------------------------------------------------------------------------


def native_run_setup(root, monkeypatch, rec):
    monkeypatch.setattr(ud, "run", rec)
    monkeypatch.setattr(ud.shutil, "which", lambda name: f"/bin/{name}")
    monkeypatch.setattr(ud, "is_windows", lambda: False)


@pytest.mark.parametrize("mode", ["native", "docker"])
def test_dry_run_changes_nothing(root, tmp_path, monkeypatch, mode):
    store = seed_store(root)
    rec = Recorder()
    native_run_setup(root, monkeypatch, rec)
    monkeypatch.setattr(ud, "resolve_mode", lambda _m, _r: (mode, "test"))
    source = make_archive(tmp_path / "elsewhere")
    opts = ud.Options(file=source, dry_run=True, mode=mode, skip_web_build=True)
    assert ud.run_update(opts, root) == 0
    commands = rec.commands()
    assert any("bundle info" in c for c in commands)
    assert not any("bundle load" in c for c in commands)
    if mode == "native":
        assert not any(c.startswith("uv sync") for c in commands)
    assert not any(
        c.startswith(("sc.exe", "docker compose stop", "docker compose up")) for c in commands
    )
    assert store.read_bytes() == b"old-store"
    assert not (root / "data" / "backups").exists()


def test_native_stops_service_before_uv_sync(root, tmp_path, monkeypatch):
    store = seed_store(root)
    state = {"stopped": False}

    def reply(cmd: list[str]) -> tuple[int, str]:
        if cmd[:2] == ["sc.exe", "query"]:
            s = "STOPPED" if state["stopped"] else "RUNNING"
            return 0, f"SERVICE_NAME: x\n        STATE : 4  {s}\n"
        if cmd[:2] == ["sc.exe", "stop"]:
            state["stopped"] = True
        if cmd[:2] == ["sc.exe", "start"]:
            state["stopped"] = False
        if "load" in cmd:
            store.write_bytes(b"new-store")
        return 0, ""

    rec = Recorder(reply)
    monkeypatch.setattr(ud, "run", rec)
    monkeypatch.setattr(ud.shutil, "which", lambda name: f"/bin/{name}")
    monkeypatch.setattr(ud, "is_windows", lambda: True)
    monkeypatch.setattr(ud, "is_admin", lambda: True)
    monkeypatch.setattr(ud, "http_status", lambda _url: "healthy")
    opts = ud.Options(
        file=make_archive(tmp_path / "e"), mode="native", yes=True, skip_web_build=True
    )
    assert ud.run_update(opts, root) == 0
    cmds = rec.commands()
    stop_idx = next(i for i, c in enumerate(cmds) if c.startswith("sc.exe stop"))
    sync_idx = next(i for i, c in enumerate(cmds) if c.startswith("uv sync"))
    assert stop_idx < sync_idx


def test_declining_the_prompt_changes_nothing(root, tmp_path, monkeypatch, capsys):
    store = seed_store(root)
    rec = Recorder()
    native_run_setup(root, monkeypatch, rec)
    monkeypatch.setattr("builtins.input", lambda _prompt: "n")
    opts = ud.Options(file=make_archive(tmp_path / "e"), mode="native", skip_web_build=True)
    assert ud.run_update(opts, root) == 0
    assert "Nothing changed" in capsys.readouterr().out
    assert not any("bundle load" in c for c in rec.commands())
    assert store.read_bytes() == b"old-store"


def test_full_native_update_with_yes(root, tmp_path, monkeypatch, capsys):
    store = seed_store(root)

    def reply(cmd: list[str]) -> tuple[int, str]:
        if "load" in cmd:  # `bundle load` writes the new store
            store.write_bytes(b"new-store")
        return 0, ""

    rec = Recorder(reply)
    native_run_setup(root, monkeypatch, rec)
    opts = ud.Options(
        file=make_archive(tmp_path / "e"), mode="native", yes=True, no_service=True,
        skip_web_build=True,
    )  # fmt: skip
    assert ud.run_update(opts, root) == 0
    assert store.read_bytes() == b"new-store"
    backups = list((root / "data" / "backups").glob("precinctmap-*.duckdb"))
    assert len(backups) == 1
    assert backups[0].read_bytes() == b"old-store"
    out = capsys.readouterr().out
    assert "The previous data is in" in out


def test_failed_native_load_restores_the_store(root, tmp_path, monkeypatch, capsys):
    store = seed_store(root)

    def reply(cmd: list[str]) -> tuple[int, str]:
        if "load" in cmd:
            store.write_bytes(b"half-written")
            return 1, ""
        return 0, ""

    native_run_setup(root, monkeypatch, Recorder(reply))
    opts = ud.Options(
        file=make_archive(tmp_path / "e"), mode="native", yes=True, no_service=True,
        skip_web_build=True,
    )  # fmt: skip
    with pytest.raises(UpdateError, match="bundle load"):
        ud.run_update(opts, root)
    assert store.read_bytes() == b"old-store"
    assert store.with_name(store.name + ".wal").read_bytes() == b"old-wal"
    assert "putting the previous data back" in capsys.readouterr().err


def test_run_update_rejects_a_corrupt_archive_before_touching_anything(root, tmp_path, monkeypatch):
    store = seed_store(root)
    source = make_archive(tmp_path / "e")
    source.write_bytes(b"tampered")
    rec = Recorder()
    native_run_setup(root, monkeypatch, rec)
    opts = ud.Options(file=source, mode="native", yes=True, skip_web_build=True)
    with pytest.raises(UpdateError, match="sha256 mismatch"):
        ud.run_update(opts, root)
    assert rec.calls == []
    assert store.read_bytes() == b"old-store"


def test_main_reports_errors_and_returns_nonzero(monkeypatch, capsys):
    def fail(_opts, _root):
        raise UpdateError("nope")

    monkeypatch.setattr(ud, "run_update", fail)
    assert ud.main(["--dry-run"]) == 1
    assert "error: nope" in capsys.readouterr().err


def test_main_returns_130_on_ctrl_c(monkeypatch):
    def interrupt(_opts, _root):
        raise KeyboardInterrupt

    monkeypatch.setattr(ud, "run_update", interrupt)
    assert ud.main([]) == 130


# --- CLI -------------------------------------------------------------------------------------


def test_parse_args_defaults():
    opts = ud.parse_args([])
    assert opts == ud.Options()
    assert opts.mode == "auto"
    assert opts.service == "PrecinctMap"


def test_parse_args_all_flags(tmp_path):
    argv: Sequence[str] = [
        "--tag", "data-1", "--file", str(tmp_path / "a.tar.gz"), "--repo", "o/n", "--dry-run",
        "-y", "--mode", "native", "--service", "MapSvc", "--no-service", "--skip-web-build",
    ]  # fmt: skip
    opts = ud.parse_args(argv)
    assert opts == ud.Options(
        tag="data-1",
        file=tmp_path / "a.tar.gz",
        repo="o/n",
        dry_run=True,
        yes=True,
        mode="native",
        service="MapSvc",
        no_service=True,
        skip_web_build=True,
    )


def test_parse_args_rejects_unknown_mode():
    with pytest.raises(SystemExit):
        ud.parse_args(["--mode", "kubernetes"])


# --- Windows ARM64 ---------------------------------------------------------------------------


def set_machine(
    monkeypatch: pytest.MonkeyPatch,
    *,
    machine: str,
    arch: str = "",
    wow64: str = "",
    windows: bool = True,
) -> None:
    monkeypatch.setattr(ud, "is_windows", lambda: windows)
    monkeypatch.setattr(ud.platform, "machine", lambda: machine)
    monkeypatch.delenv("PROCESSOR_ARCHITECTURE", raising=False)
    monkeypatch.delenv("PROCESSOR_ARCHITEW6432", raising=False)
    monkeypatch.delenv("UV_PYTHON", raising=False)
    if arch:
        monkeypatch.setenv("PROCESSOR_ARCHITECTURE", arch)
    if wow64:
        monkeypatch.setenv("PROCESSOR_ARCHITEW6432", wow64)


def test_is_windows_arm64_native(monkeypatch):
    set_machine(monkeypatch, machine="ARM64", arch="ARM64")
    assert ud.is_windows_arm64()


def test_is_windows_arm64_x64_python_under_prism(monkeypatch):
    set_machine(monkeypatch, machine="AMD64", arch="AMD64", wow64="ARM64")
    assert ud.is_windows_arm64()


def test_is_windows_arm64_false_on_x64(monkeypatch):
    set_machine(monkeypatch, machine="AMD64", arch="AMD64")
    assert not ud.is_windows_arm64()


def test_is_windows_arm64_false_off_windows(monkeypatch):
    set_machine(monkeypatch, machine="aarch64", windows=False)
    assert not ud.is_windows_arm64()


def test_native_envs_pick_x64_python_on_windows_arm64(root, monkeypatch):
    set_machine(monkeypatch, machine="AMD64", arch="AMD64", wow64="ARM64")
    ctrl = ud.NativeController(root, ud.Options())
    assert (
        ctrl.app_env()["UV_PYTHON"] == ud.WINDOWS_X64_PYTHON == "cpython-3.12-windows-x86_64-none"
    )
    assert ctrl.web_env()["UV_PYTHON"] == ud.WINDOWS_X64_PYTHON


def test_native_envs_respect_existing_uv_python(root, monkeypatch):
    set_machine(monkeypatch, machine="ARM64", arch="ARM64")
    monkeypatch.setenv("UV_PYTHON", "3.13")
    ctrl = ud.NativeController(root, ud.Options())
    assert ctrl.app_env()["UV_PYTHON"] == "3.13"
    assert ctrl.web_env()["UV_PYTHON"] == "3.13"


def test_native_envs_respect_uv_python_in_dotenv(root, monkeypatch):
    set_machine(monkeypatch, machine="ARM64", arch="ARM64")
    (root / ".env").write_text("UV_PYTHON=3.11\n", encoding="utf-8")
    assert ud.NativeController(root, ud.Options()).app_env()["UV_PYTHON"] == "3.11"


def test_native_envs_respect_python_version_file(root, monkeypatch):
    set_machine(monkeypatch, machine="ARM64", arch="ARM64")
    (root / ".python-version").write_text("cpython-3.12-windows-x86_64-none\n", encoding="utf-8")
    ctrl = ud.NativeController(root, ud.Options())
    assert "UV_PYTHON" not in ctrl.app_env()
    assert "UV_PYTHON" not in ctrl.web_env()


def test_native_envs_leave_uv_python_alone_on_x64(root, monkeypatch):
    set_machine(monkeypatch, machine="AMD64", arch="AMD64")
    ctrl = ud.NativeController(root, ud.Options())
    assert "UV_PYTHON" not in ctrl.app_env()
    assert "UV_PYTHON" not in ctrl.web_env()
