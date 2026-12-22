"""Council district dossier on the mini-county (tests/fixtures/geo.py): every section end to end.

Store: the 2025 general (levy, Columbus council), a 2024 general (council District 1, State
Representative 1st, State Senator 3rd, Congress 3rd and 15th, County Commissioner) and a 2024 Dem
primary (governor), plus a census release and a parcel file. District 1 = COLUMBUS 01-A (exact)
+ 30% of COLUMBUS 01-B; District 2 = the other 70% of 01-B; both nest in Ward 01, House 001 and
Senate 003. Congress: 01-A is all 3rd; 01-B carries both the 3rd and the 15th.
"""

import copy
import csv
import io
from datetime import date
from pathlib import Path
from typing import NamedTuple

import duckdb
import pytest

from precinctmap.aggregate.run import aggregate
from precinctmap.census.load import commit_release, fetch_release, review_release
from precinctmap.config import Settings
from precinctmap.dossier.build import build_dossier, dossier_catalog
from precinctmap.dossier.demographics import district_demographics, district_housing
from precinctmap.dossier.elections import (
    available_contests_for_district,
    contest_breakdown,
    default_dossier_contests,
)
from precinctmap.dossier.export import dossier_markdown, dossier_precincts_csv
from precinctmap.dossier.representatives import district_representatives
from precinctmap.dossier.turnout import turnout_history
from precinctmap.ingest.commit import commit_staging
from precinctmap.ingest.staging import stage_file
from precinctmap.io.db import close_all, get_connection
from precinctmap.parcels.ingest import commit_parcels, load_addresses, stage_parcels
from precinctmap.registry.blocks import load_blocks
from precinctmap.registry.config import load_config
from precinctmap.registry.crosswalk_build import build_crosswalks
from precinctmap.registry.loader import load_registry
from precinctmap.serve.labels import NOT_IN_COLUMBUS
from precinctmap.serve.results import NotFoundError
from tests.fixtures.builders import Col, Sheet, mini_county_sheet
from tests.fixtures.census import YEAR, write_national_tables
from tests.fixtures.geo import CONFIG, write_mini_county
from tests.fixtures.parcels import write_parcel_csv, write_voter_file

G25, G24, P24 = (
    "franklin-2025-11-04-general",
    "franklin-2024-11-05-general",
    "franklin-2024-03-19-primary",
)
LEVY = f"{G25}:np:1-proposed-tax-levy-zoo"
COUNCIL = f"{G24}:np:for-member-of-council-city-of-columbus-district-1"
GOV = f"{P24}:dem:for-governor"
CONGRESS3 = f"{G24}:np:for-representative-to-congress-3rd-district"
CONTESTS = [
    LEVY,
    COUNCIL,
    f"{G24}:np:for-state-representative-1st-district",
    f"{G24}:np:for-state-senator-3rd-district",
    CONGRESS3,
    f"{G24}:np:for-representative-to-congress-15th-district",
    f"{G24}:np:for-county-commissioner",
    GOV,
]
ROWS = [(f"{i + 1:04d}", n) for i, n in enumerate(
    ["COLUMBUS 01-A", "COLUMBUS 01-B", "BLENDON-A", "HAMILTON-A", "Delaware County"])]  # fmt: skip


class Store(NamedTuple):
    con: duckdb.DuckDBPyConnection
    settings: Settings


# title -> ([(candidate, votes)], UNDER VOTES); rows: 01-A, 01-B, BLENDON-A, HAMILTON-A, Delaware
GENERAL_2024 = {
    "For Member of Council City of Columbus District 1": (
        [("Ann Lee", [60, 30, 0, 0, 0]), ("Bo Ray", [20, 10, 0, 0, 0])], [5, 2, 0, 0, 0]),
    "For State Representative (1st District)": (
        [("Dem Cy Doe", [50, 40, 30, 0, 0]), ("Rep Di Fox", [30, 20, 25, 0, 0])], [2, 1, 1, 0, 0]),
    "For State Senator (3rd District)": (
        [("Dem Eve Gu", [70, 50, 40, 0, 0]), ("Rep Hal Ito", [40, 20, 30, 0, 0])], [3, 0, 0, 0, 0]),
    "For Representative to Congress (3rd District)": (
        [("Dem Joy Kim", [55, 30, 0, 0, 7]), ("Rep Max Poe", [25, 10, 0, 0, 3])], [2, 1, 0, 0, 0]),
    "For Representative to Congress (15th District)": (
        [("Dem Lia Roe", [0, 12, 0, 0, 0]), ("Rep Ned Tao", [0, 8, 0, 0, 0])], [0] * 5),
    "For County Commissioner": (
        [("Dem Ray Ng", [90, 60, 50, 10, 0]), ("Rep Sue Day", [20, 10, 20, 5, 0])], [0] * 5),
}  # fmt: skip


def general_2024() -> Sheet:
    """A November 2024 general with a Delaware County pseudo-row (out-of-county votes)."""
    cols = [
        Col("REGISTERED VOTERS TOTAL", "", "VOTERS", [200, 100, 80, 20, 0]),
        Col("BALLOTS CAST TOTAL", "", "BALLOTS CAST", [120, 90, 70, 20, 0]),
    ]
    for title, (cands, under) in GENERAL_2024.items():
        cols += [Col(title, "Non", name, votes) for name, votes in cands]
        cols += [Col(title, "Non", "OVER VOTES", [0] * 5), Col(title, "Non", "UNDER VOTES", under)]
    return Sheet(ROWS, cols)


def primary_2024() -> Sheet:
    """Dem-ballot governor race with party turnout columns (four precincts)."""
    gov = "Dem For Governor"
    cols = [  # (header 1, party, header 3, votes)
        ("REGISTERED VOTERS TOTAL", "", "VOTERS", [200, 100, 80, 20]),
        ("REGISTERED VOTERS - Democratic", "Dem", "VOTERS", [90, 50, 30, 10]),
        ("BALLOTS CAST TOTAL", "", "BALLOTS CAST", [50, 30, 20, 5]),
        ("BALLOTS CAST - Democratic", "Dem", "BALLOTS CAST", [40, 25, 12, 3]),
        ("BALLOTS CAST BLANK", "", "BALLOTS CAST", [0, 0, 0, 0]),
        (gov, "Dem", "Pat Kim", [30, 20, 10, 2]),
        (gov, "Dem", "Lee Moe", [8, 3, 2, 1]),
        (gov, "Dem", "OVER VOTES", [0, 0, 0, 0]),
        (gov, "Dem", "UNDER VOTES", [2, 2, 0, 0]),
    ]  # fmt: skip
    return Sheet(ROWS[:4], [Col(*c) for c in cols])


def build_store(tmp: Path, *, census: bool, parcels: bool) -> Store:
    """Isolated mini-county store in `tmp`: registry, the three elections, optional layers."""
    settings = Settings(db_path=tmp / "t.duckdb", data_dir=tmp / "data", static_dir=None)
    con = get_connection(settings.db_path)
    write_mini_county(settings.data_dir)
    (tmp / "boundaries.toml").write_text(CONFIG)
    cfg = load_config(tmp / "boundaries.toml")
    load_blocks(con, cfg.blocks, settings.data_dir, cfg.county)
    load_registry(con, cfg, settings.data_dir, set())
    build_crosswalks(con, cfg)
    files = {  # no "Official" in the primary's name: not certified
        "2025-General-Election_EXPORT_Official.xlsx": mini_county_sheet(),
        "2024-General-Election_EXPORT_Official.xlsx": general_2024(),
        "2024-Primary-Election.xlsx": primary_2024(),
    }
    for name, sheet in files.items():
        commit_staging(con, settings, stage_file(con, settings, sheet.write(tmp / name)).staging_id)
    aggregate(con)
    as_of = date(2026, 10, 21)
    if census:
        root = write_national_tables(tmp / "census")
        fetch_release(settings.data_dir, YEAR, "39049", base_url=root.as_uri())
        commit_release(con, review_release(con, cfg, settings.data_dir, YEAR, as_of), cfg.county)
    if parcels:
        load_addresses(con, write_voter_file(tmp / "VOTERFILE.TXT"), as_of, commit=True)
        staged = stage_parcels(con, settings, write_parcel_csv(tmp / "Parcel.csv"), as_of)
        commit_parcels(con, settings, staged["staging_id"])
    return Store(con, settings)


def _module_store(factory, name: str, **layers: bool):
    yield build_store(factory.mktemp(name), **layers)
    close_all()


@pytest.fixture(scope="module")
def bare(tmp_path_factory):
    """Elections only: no census release, no parcel file."""
    yield from _module_store(tmp_path_factory, "bare", census=False, parcels=False)


@pytest.fixture(scope="module")
def census_only(tmp_path_factory):
    yield from _module_store(tmp_path_factory, "census", census=True, parcels=False)


@pytest.fixture(scope="module")
def full(tmp_path_factory):
    yield from _module_store(tmp_path_factory, "full", census=True, parcels=True)


# --- catalog -------------------------------------------------------------------------


def test_catalog_counts_precincts_wards_and_vintages(full):
    cat = dossier_catalog(full.con)
    d1, d2 = cat["districts"]
    assert (d1["feature_id"], d1["name"], d1["boundary_set_id"]) == ("1", "District 1", "council")
    assert (d1["precinct_count"], d1["exact_precincts"], d1["split_precincts"]) == (2, 1, 1)
    assert (d2["feature_id"], d2["precinct_count"], d2["exact_precincts"]) == ("2", 1, 0)
    assert (d2["split_precincts"], d1["ward_count"], d2["ward_count"]) == (1, 1, 1)
    assert "2020-2024" in cat["census_label"]
    assert (cat["parcel_as_of"], cat["election_count"]) == ("2026-10-21", 3)


def test_catalog_without_census_or_parcels(bare):
    cat = dossier_catalog(bare.con)
    assert (cat["census_label"], cat["parcel_as_of"], cat["election_count"]) == (None, None, 3)
    assert [d["feature_id"] for d in cat["districts"]] == ["1", "2"]


# --- demographics and housing ----------------------------------------------------------


def test_demographics_acs_values_moes_and_owner_complement(full):
    demo = district_demographics(full.con, "1")
    assert demo["available"] and NOT_IN_COLUMBUS in demo["notes"]
    m = demo["metrics"]
    # District 1 holds blocks 1-2 of block group A: 130 of its 200 people, 65% of its households.
    assert (m["population"]["value"], m["population"]["moe"], m["population"]["n"]) == (
        130,
        13,
        130,
    )
    assert m["households"]["value"] == 52 and m["median_household_income"]["value"] == 67500
    assert m["renter_share"]["value"] == pytest.approx(0.75, abs=1e-4)
    assert m["owner_occupied_share"]["value"] == pytest.approx(
        1.0 - m["renter_share"]["value"], abs=1e-4
    )
    assert m["owner_occupied_share"]["moe"] == m["renter_share"]["moe"] > 0
    assert m["population"]["reliable"] and "ACS" in demo["source_file"]


def test_demographics_unavailable_without_census(bare):
    demo = district_demographics(bare.con, "1")
    assert demo["available"] is False and demo["metrics"] == {} and demo["source_file"] is None


def test_housing_units_shares_and_provenance(full):
    h = district_housing(full.con, "1")
    assert h["available"] and h["source_file"] == "Parcel.csv" and h["as_of"] == "2026-10-21"
    assert (h["single_units"], h["two_three_family_units"], h["apartment_units"]) == (6, 0, 14)
    assert h["single_units"] + h["multi_units"] == h["total_units"] == 20
    assert h["single_unit_share"] + h["multi_unit_share"] == pytest.approx(1.0, abs=1e-3)
    assert h["vacant_units_share"] is None
    assert h["metrics"]["housing_units"]["value"] == h["total_units"]
    assert h["registration_election"] == "November 4, 2025 general"
    oracle = full.con.execute(
        "SELECT sum(p.units_estimate) FROM parcels p JOIN parcel_assignments a USING (file_id, pid)"
        " WHERE p.residential AND a.council_district = '1'"
    ).fetchone()[0]
    assert h["total_units"] == pytest.approx(oracle)


@pytest.mark.parametrize("store", ["bare", "census_only"])
def test_housing_unavailable_without_parcels(store, request):
    h = district_housing(request.getfixturevalue(store).con, "1")
    assert h["available"] is False and h["metrics"] == {} and h["vacant_units_share"] is None


# --- representatives -------------------------------------------------------------------


def test_representatives_from_parcels(full):
    r = district_representatives(full.con, "1")
    assert r["incumbent"]["name"] == "Ann Lee" and r["incumbent"]["unopposed"] is False
    assert (r["incumbent"]["votes"], r["incumbent"]["share"]) == (69, 0.75)
    (county,) = r["county_legislators"]
    assert (county["winner"], county["votes"]) == ("Ray Ng", 210)
    (house,) = r["state_house"]
    assert (house["district_id"], house["winner"], house["basis"]) == (
        "001", "Cy Doe", "residential_parcels"
    )  # fmt: skip
    assert house["is_bulk"] is True and house["share_of_district"] == 1.0
    (senate,) = r["state_senate"]
    assert (senate["winner"], senate["is_bulk"], senate["basis"]) == (
        "Eve Gu", True, "residential_parcels"
    )  # fmt: skip
    third, fifteenth = r["us_house"]  # allocated: 92 of 98 votes vs 6 of 98
    assert (third["district_name"], third["is_bulk"], third["winner"]) == (
        "3rd Congressional District", True, "Joy Kim"
    )  # fmt: skip
    assert third["share_of_district"] == pytest.approx(92 / 98, abs=1e-4)
    assert (fifteenth["is_bulk"], fifteenth["basis"]) == (False, "allocated_votes")
    assert "verify current officeholders" in r["notes"][0]


def test_representatives_fall_back_to_crosswalk_without_parcels(bare):
    r = district_representatives(bare.con, "1")
    for key, winner in (("state_house", "Cy Doe"), ("state_senate", "Eve Gu")):
        (o,) = r[key]
        assert (o["basis"], o["is_bulk"], o["winner"]) == ("precinct_crosswalk", True, winner)
        assert o["share_of_district"] == 1.0
    assert r["notes"] and r["us_house"][0]["is_bulk"]
    assert district_representatives(bare.con, "2")["incumbent"] is None  # no District 2 race


# --- contests ----------------------------------------------------------------------------


@pytest.mark.parametrize("district", ["1", "2"])
@pytest.mark.parametrize("contest", CONTESTS)
def test_contest_precincts_and_wards_reconcile_to_the_district(full, district, contest):
    c = contest_breakdown(full.con, district, contest.split(":")[0], contest)
    summary, n = c["district_summary"], len(c["choices"])
    geo = dict(full.con.execute(
        "SELECT choice_id, votes FROM geo_results WHERE contest_id = ?"
        " AND geography = 'council_district' AND feature_id = ?", [contest, district],
    ).fetchall())  # fmt: skip
    for i in range(n):
        assert sum(p["allocated_votes"][i] for p in c["precinct_rows"]) == pytest.approx(
            summary["counts"][i], abs=0.05
        )
        assert sum(w["votes"][i] for w in c["ward_rows"]) == pytest.approx(
            summary["counts"][i], abs=0.05
        )
        assert summary["counts"][i] == pytest.approx(geo[c["choices"][i]["choice_id"]], abs=0.01)
    for p in c["precinct_rows"]:
        assert p["allocated_votes"] == pytest.approx(
            [v * p["split_share"] for v in p["raw_votes"]], abs=0.01
        )
    if summary["total"]:
        assert sum(p["district_share"] for p in c["precinct_rows"]) == pytest.approx(1.0, abs=1e-3)


def test_contest_levy_county_summary_and_partial_ward(full):
    c = contest_breakdown(full.con, "1", G25, LEVY, "Levy")
    assert (c["slot_label"], c["method"], c["election_label"]) == (
        "Levy",
        "mixed",
        "November 4, 2025 general",
    )
    assert c["district_summary"]["counts"] == pytest.approx([115, 6.5])
    assert c["district_summary"]["shares"][0] == pytest.approx(115 / 121.5, abs=1e-4)
    county = c["county_summary"]  # Franklin County: 220 for, 25 against
    assert county["counts"] == [220, 25] and county["total"] == 245
    assert county["district_share_of_county"] == pytest.approx(121.5 / 245, abs=1e-4)
    assert [p["precinct"] for p in c["precinct_rows"]] == ["COLUMBUS 01-A", "COLUMBUS 01-B"]
    assert c["source_file"].endswith("Official.xlsx") and len(c["source_sha256"]) == 64
    d2 = contest_breakdown(full.con, "2", G25, LEVY)
    (ward,) = d2["ward_rows"]
    assert (ward["precincts_in_district"], ward["total_precincts_in_ward"]) == (1, 2)
    assert ward["partial_in_district"] is True and ward["votes"] == pytest.approx([35, 3.5])


def test_contest_county_summary_excludes_other_counties(full):
    c = contest_breakdown(full.con, "1", G24, CONGRESS3)
    assert c["county_summary"]["counts"] == [85, 35]  # Delaware County's 7 and 3 are not added
    assert len(c["county_summary"]["other_counties"]) == 1
    assert "Delaware" in c["county_summary"]["other_counties"][0]


def test_unknown_contest_and_district_raise_not_found(bare):
    with pytest.raises(NotFoundError, match="no contest"):
        contest_breakdown(bare.con, "1", G25, f"{G25}:np:missing")
    with pytest.raises(NotFoundError, match="unknown contest"):
        build_dossier(bare.con, "1", ["nope"])
    with pytest.raises(NotFoundError, match="unknown council district"):
        build_dossier(bare.con, "999")


def test_default_and_available_contests(full):
    chosen = default_dossier_contests(full.con, "1")
    assert chosen == [
        (P24, GOV, "Governor Primary (Dem)"),
        (G24, COUNCIL, "Columbus City Council District 1"),
    ]
    groups = available_contests_for_district(full.con, "1", {GOV})
    assert [g["election_id"] for g in groups] == [G25, G24, P24]
    assert [c["selected"] for g in groups for c in g["contests"]].count(True) == 1
    assert sum(len(g["contests"]) for g in groups) == 9


# --- turnout and subareas ------------------------------------------------------------------


def test_turnout_history(full):
    t = turnout_history(full.con, "1")
    assert (t["latest_election_id"], t["latest_registered"]) == (G25, 230)
    general, general24, primary = t["elections"]
    assert (general["label"], general["certified"], general["parties"]) == (
        "November 4, 2025 general", True, []
    )  # fmt: skip
    assert (general["registered"], general["ballots_cast"]) == (230, 121.5)  # 200 + 30% of 100
    assert (general["county_registered"], general["county_ballots_cast"]) == (440, 245)
    assert general["county_turnout"] == pytest.approx(245 / 440, abs=1e-4)
    assert general["district_share_of_county_ballots"] == pytest.approx(121.5 / 245, abs=1e-4)
    assert general24["county_turnout"] == 0.75 and general24["method"] == "mixed"
    assert primary["certified"] is False and primary["election_type"] == "primary"
    (dem,) = primary["parties"]  # 40 + 30% of 25 Democratic ballots
    assert (dem["party"], dem["label"], dem["ballots"]) == ("Dem", "Democratic ballots", 47.5)
    assert dem["of_registered"] == pytest.approx(47.5 / 230, abs=1e-4)
    assert dem["of_ballots"] == pytest.approx(47.5 / 59, abs=1e-4)
    a, b = t["latest_precincts"]
    assert (a["precinct"], a["allocated_ballots"], a["turnout"]) == ("COLUMBUS 01-A", 105, 0.525)
    assert (b["split_share"], b["allocated_registered"], b["allocated_ballots"]) == (0.3, 30, 16.5)


def test_subareas_demographics_housing_turnout_and_contest_shares(full):
    d = build_dossier(full.con, "1")
    (ward,) = d["subareas"]["wards"]
    assert (ward["ward_id"], ward["precincts"], ward["partial_in_district"]) == (
        "columbus-ward-01", ["COLUMBUS 01-A", "COLUMBUS 01-B"], False
    )  # fmt: skip
    assert ward["demographics"]["population"] == 200  # whole ward, not just the district
    assert ward["demographics"]["owner_occupied_share"] == pytest.approx(0.25, abs=1e-4)
    assert ward["housing"]["housing_units"] == 22 and len(ward["turnout"]) == 3
    assert ward["turnout"][0]["district_share_of_ballots"] == pytest.approx(1.0, abs=1e-4)
    p1, p2 = d["subareas"]["precincts"]
    assert (p1["demographics"]["population"], p2["demographics"]["population"]) == (100, 100)
    assert p1["housing"]["total_units"] is not None
    assert (p2["split_share"], p2["latest_registered"], p2["latest_ballots"]) == (0.3, 100, 55)
    for election in (G25, G24, P24):  # precinct ballots x split share add up to the district's
        rows = [next(t for t in p["turnout"] if t["election_id"] == election) for p in (p1, p2)]
        assert sum(r["district_share_of_ballots"] for r in rows) == pytest.approx(1.0, abs=1e-3)
    latest = [p["turnout"][0] for p in (p1, p2)]  # 105 / 121.5 and 55 x 0.3 / 121.5
    assert [t["district_share_of_ballots"] for t in latest] == pytest.approx(
        [105 / 121.5, 16.5 / 121.5], abs=1e-4
    )
    gov = next(c for c in p2["contests"] if c["contest_id"] == GOV)
    assert gov["area_counts"] == [6.0, 0.9] and gov["district_counts"] == [36.0, 8.9]
    assert gov["candidate_district_shares"] == pytest.approx([6 / 36, 0.9 / 8.9], abs=1e-4)
    assert gov["total_district_share"] == pytest.approx(6.9 / 44.9, abs=1e-4)
    assert {c["contest_id"] for c in p1["contests"]} == {GOV, COUNCIL}


def test_subareas_are_empty_without_census_and_parcels(bare):
    p = build_dossier(bare.con, "1")["subareas"]["precincts"][0]
    assert p["demographics"] == {} and p["housing"] == {} and p["turnout"]


def test_dossier_sources_and_manual_fields(full):
    d = build_dossier(full.con, "1")
    cats = [s["category"] for s in d["sources"]]
    assert cats[:2] == ["census", "parcels"] and cats.count("results") == 3
    assert all(s["sha256"] for s in d["sources"] if s["category"] != "census")
    assert {f["key"] for f in d["manual_fields"]} >= {"prepared_by", "vacant_units_share"}


# --- exports ---------------------------------------------------------------------------------


def test_markdown_report(full):
    d = build_dossier(full.con, "1")
    d["selected_contests"][0]["choices"][0]["name"] = "Pat|Kim"
    md = dossier_markdown(d)
    assert md.startswith("# Columbus City Council District 1\n")
    for text in (
        "Prepared by: ________",
        "Council member: Ann Lee (November 5, 2024 general, 75.0%)",
        "- Wards: 1",
        "Pat\\|Kim",
        "Vacant housing units: ________",
        "| Total |",
        "## Sources",
        "Parcel.csv, sha256",
    ):
        assert text in md
    assert md.count("## For Governor") == 1 and "Source file: 2024-Primary-Election.xlsx" in md


def test_markdown_says_when_census_and_parcels_are_missing(bare):
    md = dossier_markdown(build_dossier(bare.con, "1"))
    assert "No census statistics are loaded for this district." in md
    assert "No parcel statistics are loaded for this district." in md


def test_csv_rows_match_precincts_and_defuse_formulas(full):
    d = copy.deepcopy(build_dossier(full.con, "1"))
    rows = list(csv.DictReader(io.StringIO(dossier_precincts_csv(d))))
    assert [r["precinct"] for r in rows] == ["COLUMBUS 01-A", "COLUMBUS 01-B"]
    assert float(rows[1]["population"]) == 100 and float(rows[1]["split_share"]) == 0.3
    assert any(k.endswith("Pat Kim votes") for k in rows[0])
    p = d["subareas"]["precincts"]
    p[0].update(precinct="=1+1", ward_name="+cmd|' /C calc'!A0", weight_basis="@SUM(A1)")
    p[1].update(method="-2+3", ward_id="-5", ward_name="\t=x")
    safe = list(csv.DictReader(io.StringIO(dossier_precincts_csv(d))))
    assert (safe[0]["precinct"], safe[0]["weight_basis"]) == ("'=1+1", "'@SUM(A1)")
    assert safe[0]["ward_name"].startswith("'+cmd")
    assert (safe[1]["method"], safe[1]["ward_id"], safe[1]["ward_name"]) == ("'-2+3", "-5", "'\t=x")
