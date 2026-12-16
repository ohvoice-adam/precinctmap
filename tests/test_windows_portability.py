"""Windows portability: DuckDB error wording, cross-OS stored paths, upload names, UTF-8, zip://.

These run on every OS; the Windows-specific inputs are simulated so Linux CI covers the logic and
`windows-latest` checks the real behavior (notably pyogrio's `zip://C:\\...` handling).
"""

import json
import zipfile
from pathlib import Path

import duckdb
import geopandas as gpd
import pytest
from shapely.geometry import Point, box

from app.api.routes_admin import safe_filename
from precinctmap.bundle.export import _stored
from precinctmap.bundle.notes import render_notes
from precinctmap.config import Settings
from precinctmap.io import db
from precinctmap.io.db import StoreLockedError, StoreUnavailableError, get_connection
from precinctmap.registry.sources import dataset_uri

WIN_LOCK = (
    'IO Error: Cannot open file "C:\\data\\store.duckdb": The process cannot access the file'
    " because it is being used by another process."
)
# Accents, en dash, curly quotes and a check mark, as escapes so the source stays ASCII.
NON_ASCII = "Pe\u00f1a \u2013 M\u00fcller\u2019s \u201cgeneral\u201d \u2713"
WIN_DENIED = 'IO Error: Cannot open file "C:\\data\\store.duckdb": Access is denied.'


def _raise_on_connect(monkeypatch: pytest.MonkeyPatch, message: str) -> None:
    def boom(_path: str) -> None:
        raise duckdb.IOException(message)

    monkeypatch.setattr(db.duckdb, "connect", boom)


def test_windows_lock_wording_is_a_locked_store(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _raise_on_connect(monkeypatch, WIN_LOCK)
    with pytest.raises(StoreLockedError, match="open in another process"):
        get_connection(tmp_path / "store.duckdb")


def test_windows_access_denied_is_an_unavailable_store(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _raise_on_connect(monkeypatch, WIN_DENIED)
    with pytest.raises(StoreUnavailableError, match="must exist and be writable"):
        get_connection(tmp_path / "store.duckdb")


def test_unrelated_io_errors_still_propagate(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _raise_on_connect(monkeypatch, "IO Error: disk image is malformed")
    with pytest.raises(duckdb.IOException):
        get_connection(tmp_path / "store.duckdb")


def test_unwritable_hint_without_uids_names_folder_permissions(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.delattr(db.os, "getuid", raising=False)
    err = db._unwritable(str(tmp_path / "store.duckdb"), OSError("Access is denied"))
    text = str(err)
    assert "must exist and be writable" in text
    assert "permissions" in text and "PRECINCTMAP_UID" not in text


def test_stored_falls_back_by_name_for_a_windows_recorded_path(tmp_path: Path) -> None:
    settings = Settings(data_dir=tmp_path, db_path=tmp_path / "s.duckdb", static_dir=None)
    raw = tmp_path / "raw"
    raw.mkdir()
    (raw / "sample.xlsx").write_bytes(b"x")
    recorded = Path(r"C:\precinctmap\data\raw\sample.xlsx")
    assert _stored(recorded, settings) == raw / "sample.xlsx"
    assert _stored(Path("/app/data/raw/sample.xlsx"), settings) == raw / "sample.xlsx"


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("CON.xlsx", "upload_CON.xlsx"),
        ("nul", "upload_nul"),
        ("COM1.csv", "upload_COM1.csv"),
        ("lpt9.tar.gz", "upload_lpt9.tar.gz"),
        ("results.xlsx. ", "results.xlsx"),
        ("results.xlsx...", "results.xlsx"),
        ("..\\..\\evil.xlsx", "evil.xlsx"),
        ("C:\\Users\\a\\May 2025.xlsx", "May_2025.xlsx"),
        ("CONSOLE.xlsx", "CONSOLE.xlsx"),
        ("COM10.xlsx", "COM10.xlsx"),
        ("", "upload.xlsx"),
        (None, "upload.xlsx"),
    ],
)
def test_upload_names_are_safe_on_ntfs(raw: str | None, expected: str) -> None:
    assert safe_filename(raw) == expected


def test_non_ascii_text_round_trips_as_utf_8(tmp_path: Path) -> None:
    """DATA.md and reports carry non-ASCII (names, dashes); never the locale codepage."""
    manifest = {
        "created_at": "2026-01-01T00:00:00+00:00",
        "precinctmap_version": "0",
        "schema_version": 1,
        "county": "Franklin",
        "rebuilt_on_load": ["geo_results"],
        "tables": {},
        "sources": [],
    }
    notes = render_notes(manifest, {"elections": [NON_ASCII]})
    path = tmp_path / "DATA.md"
    path.write_text(notes, encoding="utf-8")
    assert NON_ASCII in path.read_bytes().decode("utf-8")
    assert path.read_text(encoding="utf-8") == notes
    report = tmp_path / "report.json"
    report.write_text(json.dumps({"name": "Peña"}, ensure_ascii=False), encoding="utf-8")
    assert json.loads(report.read_text(encoding="utf-8"))["name"] == "Peña"


def test_zip_boundary_read_uses_the_zip_scheme(tmp_path: Path) -> None:
    """A zipped shapefile read through the exact `zip://<path>` URI registry/sources.py builds
    (a drive-letter path like `zip://C:\\...` on Windows runners)."""
    folder = tmp_path / "shp"
    folder.mkdir()
    frame = gpd.GeoDataFrame(
        {"name": ["A", "B"]}, geometry=[box(0, 0, 1, 1), Point(2, 2).buffer(0.5)], crs="EPSG:4269"
    )
    frame.to_file(folder / "tiny.shp")
    archive = tmp_path / "tiny.zip"
    with zipfile.ZipFile(archive, "w") as z:
        for part in sorted(folder.iterdir()):
            z.write(part, part.name)
    uri = dataset_uri(archive)
    assert uri == f"zip://{archive}"
    got = gpd.read_file(uri)
    assert sorted(got["name"]) == ["A", "B"]
    assert got.crs is not None
