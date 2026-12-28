"""District map geometry and the printable PDF, on the dossier mini-county.

The store is shared with tests/dossier/test_dossier_data.py (`build_store`): District 1 =
COLUMBUS 01-A (exact) + 30% of COLUMBUS 01-B; District 2 = the other 70% of 01-B; both in Ward 01.
PDF checks decompress each page's Flate content stream and look for the drawn text and operators.
"""

import copy
import math
import re
import zlib

import pytest

from precinctmap.dossier.build import build_dossier
from precinctmap.dossier.map_geo import district_map_geojson, district_map_shapes
from precinctmap.dossier.pdf import dossier_pdf, render_dossier_pdf
from precinctmap.io.db import close_all
from precinctmap.serve.results import NotFoundError
from tests.dossier.test_dossier_data import LEVY, build_store

_STREAM = re.compile(rb"stream\r?\n(.*?)\r?\nendstream", re.S)
_PAGE = re.compile(rb"/Type /Page\b")  # `\b` keeps `/Type /Pages` out
_FILL_OPS = re.compile(r"\b(f\*|B\*|S)\s+Q")


@pytest.fixture(scope="module")
def full(tmp_path_factory):
    yield build_store(tmp_path_factory.mktemp("pdf-map"), census=True, parcels=True)
    close_all()


@pytest.fixture(scope="module")
def shapes(full):
    return district_map_shapes(full.con, "1")


@pytest.fixture(scope="module")
def default_pdf(full):
    return dossier_pdf(full.con, "1")


def streams(pdf: bytes) -> list[str]:
    """Each content stream, inflated, as latin-1 text (the writer's own encoding)."""
    return [zlib.decompress(s).decode("latin-1") for s in _STREAM.findall(pdf)]


def text_of(pdf: bytes) -> str:
    return "\n".join(streams(pdf))


def n_pages(pdf: bytes) -> int:
    return len(_PAGE.findall(pdf))


# --- district_map_geojson -----------------------------------------------------------------------


def test_geojson_has_only_the_districts_precincts_wards_and_context(full):
    m = district_map_geojson(full.con, "1")
    assert (m["district_id"], m["district_name"]) == ("1", "District 1")
    west, south, east, north = m["bounds"]
    assert len(m["bounds"]) == 4 and west < east and south < north
    assert (m["district"]["properties"]["feature_id"], m["district"]["type"]) == ("1", "Feature")
    by_id = {f["properties"]["feature_id"]: f["properties"] for f in m["precincts"]["features"]}
    assert set(by_id) == {"COLUMBUS 01-A", "COLUMBUS 01-B"}  # not BLENDON-A, HAMILTON-A, OBETZ-D
    assert by_id["COLUMBUS 01-A"]["split_share"] == 1.0
    assert by_id["COLUMBUS 01-B"]["split_share"] == 0.3
    assert by_id["COLUMBUS 01-B"]["method"] == "allocated"
    assert {p["ward_id"] for p in by_id.values()} == {"columbus-ward-01"}
    (ward,) = (f["properties"] for f in m["wards"]["features"])
    assert (ward["feature_id"], ward["precincts_in_district"]) == ("columbus-ward-01", 2)
    assert ward["partial_in_district"] is False
    others = [f["properties"]["feature_id"] for f in m["other_districts"]["features"]]
    assert others == ["2"]
    (county,) = m["county"]["features"]
    assert county["geometry"]["type"] in {"Polygon", "MultiPolygon"}
    # every layer is in degrees (EPSG:4326), so Ohio longitudes are around -83
    assert -84 < west < east < -82 and 39 < south < north < 41


def test_geojson_for_district_two_swaps_the_context(full):
    m = district_map_geojson(full.con, "2")
    assert [f["properties"]["feature_id"] for f in m["precincts"]["features"]] == ["COLUMBUS 01-B"]
    assert [f["properties"]["feature_id"] for f in m["other_districts"]["features"]] == ["1"]
    (ward,) = (f["properties"] for f in m["wards"]["features"])
    assert (ward["precincts_in_district"], ward["total_precincts_in_ward"]) == (1, 2)
    assert ward["partial_in_district"] is True


def test_geojson_unknown_district_raises_not_found(full):
    with pytest.raises(NotFoundError, match="unknown council district"):
        district_map_geojson(full.con, "999")


# --- district_map_shapes ------------------------------------------------------------------------


def test_shapes_are_projected_in_feet(shapes):
    assert (shapes["district_id"], shapes["district_name"]) == ("1", "District 1")
    own = shapes["district_geom"]
    assert own.geom_type in {"Polygon", "MultiPolygon"} and not own.is_empty
    for geom in (own, shapes["county_geom"], *(g for _, g in shapes["other_geoms"])):
        assert all(math.isfinite(v) and abs(v) > 1000 for v in geom.bounds)  # EPSG:3735 feet
    minx, miny, maxx, maxy = own.bounds
    assert (maxx - minx, maxy - miny) == pytest.approx((1400.0, 1000.0), abs=1.0)
    assert [fid for fid, _ in shapes["other_geoms"]] == ["2"]
    precincts = {name: (share, method, g) for name, share, method, g in shapes["precincts"]}
    assert set(precincts) == {"COLUMBUS 01-A", "COLUMBUS 01-B"}
    assert precincts["COLUMBUS 01-A"][:2] == (1.0, "exact")
    assert precincts["COLUMBUS 01-B"][:2] == (0.3, "allocated")
    assert all(g.area == pytest.approx(1000.0 * 1000.0, rel=1e-3) for *_, g in precincts.values())
    county = shapes["county_geom"]
    assert county.bounds[2] - county.bounds[0] == pytest.approx(5000.0, abs=1.0)
    assert county.contains(own.buffer(-1))


def test_shapes_unknown_district_raises_not_found(full):
    with pytest.raises(NotFoundError, match="unknown council district"):
        district_map_shapes(full.con, "999")


# --- PDF structure and content ------------------------------------------------------------------


def assert_valid_pdf(pdf: bytes) -> None:
    tail = pdf.rstrip()  # the writer ends the file with "%%EOF" and a newline
    assert pdf.startswith(b"%PDF-1.4") and tail.endswith(b"%%EOF")
    start = int(re.search(rb"startxref\r?\n(\d+)\r?\n%%EOF", tail).group(1))
    assert pdf[start : start + 4] == b"xref"  # startxref points at the table
    size = int(re.search(rb"xref\r?\n0 (\d+)", pdf[start:]).group(1))
    offsets = re.findall(rb"(\d{10}) 00000 n ", pdf[start:])
    assert len(offsets) == size - 1
    for num, off in enumerate(offsets, start=1):  # every object sits where the table says
        assert pdf[int(off) :].startswith(f"{num} 0 obj".encode())


def test_default_pdf_is_a_valid_document(default_pdf):
    assert default_pdf.startswith(b"%PDF-1.4") and default_pdf.rstrip().endswith(b"%%EOF")
    assert_valid_pdf(default_pdf)
    assert b"/Type /Catalog" in default_pdf and b"/FlateDecode" in default_pdf
    pages = n_pages(default_pdf)
    assert pages >= 1
    assert re.search(rb"/Count (\d+)", default_pdf).group(1) == str(pages).encode()
    assert len(_STREAM.findall(default_pdf)) == pages


def test_default_pdf_text_and_vector_map(default_pdf):
    text = text_of(default_pdf)
    for needle in (
        "(Columbus City Council District 1)",
        "90% confidence",
        "Franklin County",
        "(COLUMBUS 01-A)",
        "(COLUMBUS 01-B)",
        "Page 1 of",
        "Dossier Prepared By: ____________",  # blank until typed
        "Selected district",  # map legend
        r"Split precinct \(allocated\)",  # literal-string parentheses are escaped
    ):
        assert needle in text
    assert "dsa" not in text.lower() and b"DSA" not in default_pdf
    assert _FILL_OPS.search(text)  # polygons drawn as vector paths
    assert " re W n" in text and " m " in text and " l " in text  # clipped map, line segments


def test_pdf_without_shapes_has_no_map_card(full):
    dossier = build_dossier(full.con, "1")
    with_map = text_of(render_dossier_pdf(dossier, district_map_shapes(full.con, "1")))
    plain = text_of(render_dossier_pdf(dossier, None))
    assert "Selected district" in with_map and "Selected district" not in plain
    assert "(Columbus City Council District 1)" in plain


def test_unknown_district_and_contest_raise_not_found(full):
    with pytest.raises(NotFoundError, match="unknown council district"):
        dossier_pdf(full.con, "999")
    with pytest.raises(NotFoundError, match="unknown contest"):
        dossier_pdf(full.con, "1", ["nope"])


def test_dossier_pdf_honors_the_contest_selection(full):
    only_levy = text_of(dossier_pdf(full.con, "1", [LEVY]))
    assert "Proposed Tax Levy" in only_levy and "For Governor" not in only_levy
    assert "For Governor" in text_of(dossier_pdf(full.con, "1"))


# --- manual notes -------------------------------------------------------------------------------


def test_manual_notes_and_computed_state_percentages_print(full):
    dossier = build_dossier(full.con, "1", [LEVY])
    choices = [c["choice_id"] for c in dossier["selected_contests"][0]["choices"]]
    manual = {
        "preparedBy": "Civic Research Team",
        "incumbentNotes": "Elected twice before",
        "termLimitYear": "2031",
        "femaleShare": "51.7",
        "vacantUnitsShare": "6.4",
        "affordableHousing": "Section 8 voucher units",
        "partyRegistration": {"Democrats": "12,345", "Pirate": "77"},
        "stateTotals": {
            LEVY: {"counts": {choices[0]: "6,000", choices[1]: "2,000"}, "total": ""},
        },
        "repOverrides": {
            "county": "County note typed",
            "state_house": "House note typed",
            "state_senate": "Senate note typed",
            "us_house": "Congress note typed",
        },
        "subareaNotes": {
            "ward:columbus-ward-01": {
                "femaleShare": "52.3",
                "affordableHousing": "Ward tax credit homes",
                "notes": "Ward note typed",
            }
        },
    }
    text = text_of(render_dossier_pdf(dossier, None, manual))
    for needle in (
        "Dossier Prepared By: Civic Research Team",
        "Elected twice before",
        "(2031)",
        "(51.7%)",  # bare number gets a % sign
        "(6.4%)",
        "Section 8 voucher units",
        "(12,345)",
        "Party registration: Pirate",  # a typed key beyond the standard parties
        "(77)",
        "County note typed",
        "House note typed",
        "Senate note typed",
        "Congress note typed",
        "(52.3%)",
        "Ward tax credit homes",
        "Ward note typed",
        "(State count)",
        "(6,000)",
        "(2,000)",
        "(8,000)",  # total computed from the typed counts
        "(75.0%)",  # 6,000 / 8,000, computed
        "(25.0%)",
    ):
        assert needle in text
    assert "Dossier Prepared By: ____" not in text


def test_manual_values_are_escaped_in_the_content_stream(full):
    dossier = build_dossier(full.con, "1", [LEVY])
    pdf = render_dossier_pdf(dossier, None, {"preparedBy": r"A (B) \ C"})
    assert_valid_pdf(pdf)
    assert r"Prepared By: A \(B\) \\ C" in text_of(pdf)


# --- pagination ---------------------------------------------------------------------------------


def test_many_precincts_paginate_with_repeated_headers(full):
    base = build_dossier(full.con, "1", [LEVY])
    long = copy.deepcopy(base)
    rows = long["selected_contests"][0]["precinct_rows"]
    template = copy.deepcopy(rows[0])
    for i in range(48):
        extra = copy.deepcopy(template)
        extra["precinct"] = f"COLUMBUS {i + 2:02d}-X"
        rows.append(extra)
    assert len(rows) >= 45
    small, big = render_dossier_pdf(base, None), render_dossier_pdf(long, None)
    assert_valid_pdf(big)
    assert n_pages(big) > n_pages(small) >= 1
    assert n_pages(big) >= 2
    pages = streams(big)
    assert len(pages) == n_pages(big)
    text = "\n".join(pages)
    assert f"Page 1 of {n_pages(big)}" in text and f"Page 2 of {n_pages(big)}" in text
    assert "Page 2 of" in text
    # the precinct table's header (unique "% Dist." column) comes back after each page break
    header = "(% Dist.) Tj"
    assert text_of(small).count(header) == 1 and text.count(header) >= 2
    assert sum(header in p for p in pages) >= 2
    for p in pages[1:]:  # running header on every page after the first
        assert "Columbus City Council District 1 \xb7 District dossier" in p
    assert "(COLUMBUS 49-X)" in text and "(COLUMBUS 01-A)" in text
