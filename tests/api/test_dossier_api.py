"""Council district dossier API: public JSON and exports over a rich seeded store.

The store is the mini-county with three elections, a census release and a parcel file (see
tests/dossier/test_dossier_data.py). Every request here is anonymous: the dossier is public.
"""

import csv
import io
import json
from dataclasses import replace

import pytest
from fastapi.testclient import TestClient

from app.api.main import create_app
from app.api.models_dossier import DistrictDossier, DossierCatalog
from precinctmap.dossier.build import build_dossier, dossier_catalog
from precinctmap.io.db import close_all
from tests.dossier.test_dossier_data import COUNCIL, GOV, LEVY, build_store

PASSWORD = "test-admin-password-123"


@pytest.fixture(scope="module")
def store(tmp_path_factory):
    yield build_store(tmp_path_factory.mktemp("dossier-api"), census=True, parcels=True)
    close_all()


@pytest.fixture
def client(store, monkeypatch):
    monkeypatch.setenv("PRECINCTMAP_ADMIN_PASSWORD", PASSWORD)
    return TestClient(create_app(store.settings))


def test_districts_validate_against_the_catalog_model(client, store):
    r = client.get("/api/dossier/districts")
    assert r.status_code == 200
    cat = DossierCatalog.model_validate(r.json())
    assert [d.feature_id for d in cat.districts] == ["1", "2"]
    assert (cat.parcel_as_of, cat.election_count) == ("2026-10-21", 3)
    assert r.json() == json.loads(json.dumps(dossier_catalog(store.con)))


def test_dossier_matches_the_pydantic_model_field_for_field(client, store):
    r = client.get("/api/dossier", params={"district": "1"})
    assert r.status_code == 200
    DistrictDossier.model_validate(r.json())
    # The response model drops unknown fields, so equality proves the model covers every key.
    assert r.json() == json.loads(json.dumps(build_dossier(store.con, "1")))
    body = r.json()
    assert [c["contest_id"] for c in body["selected_contests"]] == [GOV, COUNCIL]  # defaults
    assert body["district"]["precinct_count"] == len(body["subareas"]["precincts"]) == 2
    assert body["housing"]["vacant_units_share"] is None


def test_contests_param_selects_only_the_requested_contests(client):
    one = client.get("/api/dossier", params={"district": "1", "contests": LEVY}).json()
    assert [c["contest_id"] for c in one["selected_contests"]] == [LEVY]
    assert one["selected_contests"][0]["district_summary"]["counts"] == pytest.approx([115, 6.5])
    assert [c["selected"] for g in one["available_contests"] for c in g["contests"]].count(
        True
    ) == 1
    two = client.get("/api/dossier", params={"district": "2", "contests": f" {GOV} , {LEVY},"})
    assert [c["contest_id"] for c in two.json()["selected_contests"]] == [GOV, LEVY]
    blank = client.get("/api/dossier", params={"district": "1", "contests": " , "}).json()
    assert [c["contest_id"] for c in blank["selected_contests"]] == [GOV, COUNCIL]


def test_unknown_district_contest_and_missing_district(client):
    assert client.get("/api/dossier", params={"district": "999"}).status_code == 404
    bad = client.get("/api/dossier", params={"district": "1", "contests": f"{LEVY},nope"})
    assert bad.status_code == 404 and "unknown contest" in bad.json()["detail"]
    assert client.get("/api/dossier").status_code == 422
    assert client.get("/api/dossier/export.md", params={"district": "999"}).status_code == 404
    assert client.get("/api/dossier/export.csv", params={"district": "999"}).status_code == 404


def test_markdown_export_is_a_download(client):
    r = client.get("/api/dossier/export.md", params={"district": "1", "contests": LEVY})
    assert r.status_code == 200 and r.headers["content-type"].startswith("text/markdown")
    assert r.headers["content-disposition"] == (
        'attachment; filename="columbus-district-1-dossier.md"'
    )
    assert r.text.startswith("# Columbus City Council District 1")
    assert "## #1 Proposed Tax Levy - Zoo" in r.text and "Prepared by: ________" in r.text


def test_csv_export_has_one_row_per_district_precinct(client):
    d = client.get("/api/dossier", params={"district": "1"}).json()
    r = client.get("/api/dossier/export.csv", params={"district": "1"})
    assert r.status_code == 200 and r.headers["content-type"].startswith("text/csv")
    assert r.headers["content-disposition"] == (
        'attachment; filename="columbus-district-1-precincts.csv"'
    )
    rows = list(csv.DictReader(io.StringIO(r.text)))
    assert [x["precinct"] for x in rows] == [p["precinct"] for p in d["subareas"]["precincts"]]
    assert [float(x["split_share"]) for x in rows] == [1.0, 0.3]
    assert float(rows[0]["latest_ballots"]) == 105
    only = client.get("/api/dossier/export.csv", params={"district": "2", "contests": LEVY})
    (row,) = csv.DictReader(io.StringIO(only.text))
    assert row["precinct"] == "COLUMBUS 01-B" and float(row["split_share"]) == pytest.approx(0.7)
    assert any("Zoo" in k for k in row) and not any("Governor" in k for k in row)


def test_dossier_page_is_public_while_admin_needs_login(store, monkeypatch, tmp_path):
    monkeypatch.setenv("PRECINCTMAP_ADMIN_PASSWORD", PASSWORD)
    web = tmp_path / "web"
    web.mkdir()
    for name in ("index", "admin", "dossier"):
        (web / f"{name}.html").write_text(f"<title>{name}</title>")
    c = TestClient(create_app(replace(store.settings, static_dir=web)))
    page = c.get("/dossier")  # no credentials
    assert page.status_code == 200 and "<title>dossier</title>" in page.text
    assert c.get("/api/dossier/districts").status_code == 200
    assert c.get("/admin").status_code == 401
