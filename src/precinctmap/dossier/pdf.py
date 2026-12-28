"""Printable PDF of a council district dossier: masthead, map, research, tables, sources.

`render_dossier_pdf` is pure layout over a `build_dossier` dict, the optional EPSG:3735 shapes
from `map_geo.district_map_shapes` and hand-typed `manual` notes (the web client's keys, such as
`preparedBy`). `dossier_pdf` reads the store. Slots the data cannot fill print as blanks.
"""

from typing import Any

import duckdb

from precinctmap.dossier.build import build_dossier
from precinctmap.dossier.map_geo import district_map_shapes
from precinctmap.dossier.pdf_canvas import (
    CONTENT_W,
    HAIRLINE,
    INK,
    INK_2,
    MARGIN,
    MUTED,
    SURFACE_TINT,
    PdfDoc,
)
from precinctmap.dossier.pdf_map import draw_district_map
from precinctmap.dossier.pdf_tables import (
    BLANK,
    draw_elections,
    draw_subareas,
    draw_voter_info,
    manual_text,
    num,
    pct,
    pct_text,
)

_NOTE = (7.5, "F3", MUTED)


def _metric(kind: str, v: float | None) -> str:
    if v is None:
        return "n/a"
    return {"share": pct(v), "currency": f"${v:,.0f}", "density": num(v, 1)}.get(kind, num(v))


def _moe(kind: str, v: float | None) -> str:
    if v is None:
        return "n/a"
    return f"± {v * 100:.1f} pts" if kind == "share" else f"± {_metric(kind, v)}"


def _masthead(doc: PdfDoc, d: dict[str, Any], manual: dict[str, Any]) -> None:
    s = d["district"]
    prepared = manual_text(manual, "preparedBy") or BLANK
    doc.text(MARGIN, doc.y + 9, f"Dossier Prepared By: {prepared}", 8.5, "F1", INK_2)
    doc.text(MARGIN, doc.y + 38, f"Columbus City Council {s['name']}", 22, "F2", INK)
    doc.y += 52
    latest = d["turnout"]["latest_election_label"] or ""
    split = f"{s['exact_precincts']} exact · {s['split_precincts']} split"
    facts = [
        ("Land area", f"{num(s['land_sqmi'], 1)} sq mi", "water excluded"),
        ("Precincts", num(s["precinct_count"]), split),
        ("Wards", num(s["ward_count"]), ""),
        ("Registered voters", num(d["turnout"]["latest_registered"]), latest),
    ]  # fmt: skip
    w = (CONTENT_W - 3 * 8) / 4
    for i, (label, value, sub) in enumerate(facts):
        x = MARGIN + i * (w + 8)
        doc.rect(x, doc.y, w, 42, fill=SURFACE_TINT, stroke=HAIRLINE)
        doc.text(x + 7, doc.y + 12, label.upper(), 6.5, "F2", MUTED)
        doc.text(x + 7, doc.y + 27, value, 13, "F2", INK)
        doc.text(x + 7, doc.y + 37, sub[:34], 6.5, "F1", MUTED)
    doc.y += 54


def _representation(doc: PdfDoc, d: dict[str, Any], manual: dict[str, Any]) -> None:
    inc = d["representatives"]["incumbent"]
    who = BLANK
    if inc:
        share = "unopposed" if inc["unopposed"] else pct(inc["share"])
        who = f"{inc['name']} ({inc['election_label']}, {num(inc['votes'])} votes, {share})"
    rows = [("Current incumbent", who)]
    if manual_text(manual, "incumbentNotes"):
        rows.append(("Notes", manual_text(manual, "incumbentNotes")))
    rows.append(("Term limit year", manual_text(manual, "termLimitYear") or BLANK))
    doc.sub_heading("Representation")
    doc.kv_list(rows)


def _demographics(doc: PdfDoc, d: dict[str, Any], manual: dict[str, Any]) -> None:
    dm = d["demographics"]
    doc.sub_heading("Demographics")
    if not dm["available"]:
        doc.paragraph("No census statistics are loaded for this district.")
        return
    m = dm["metrics"]

    def val(key: str) -> str:
        return _metric(m[key]["kind"], m[key]["value"]) if key in m else "n/a"

    race = " · ".join(
        f"{label} {val(key)}"
        for key, label in (
            ("white_nh_share", "White"),
            ("black_share", "Black"),
            ("hispanic_share", "Hispanic"),
            ("asian_share", "Asian"),
        )
    )
    female = pct_text(manual_text(manual, "femaleShare")) or BLANK
    doc.kv_list([
        ("Population", val("population")),
        ("Density (people per sq mi)", val("population_density")),
        ("% are female", female), ("% below 200% poverty", val("low_income_share")),
        ("% born outside US", val("foreign_born_share")), ("Race and ethnicity", race),
        ("% BA or higher", val("bachelors_share")),
    ])  # fmt: skip
    rows = [
        [x["label"], _metric(x["kind"], x["value"]), _moe(x["kind"], x["moe"]),
         f"{num(x['n'])} {x['universe']}",
         "Reliable" if x["reliable"] else "Use with caution (CV > 30%)"]
        for x in m.values()
    ]  # fmt: skip
    head = ["Metric", "Value", "± (90% conf.)", "Base", "Reliability"]
    doc.table(
        head, rows, [180, 62, 72, 110, 104], ["left", "right", "right", "left", "left"], size=7.2
    )
    doc.paragraph(f"{dm['release_label']}: margins of error (±) at 90% confidence.", *_NOTE)


def _housing(doc: PdfDoc, d: dict[str, Any], manual: dict[str, Any]) -> None:
    h = d["housing"]
    doc.section_heading("HOUSING", "Housing")
    if not h["available"]:
        doc.paragraph("No parcel statistics are loaded for this district.")
        return
    vacant = manual_text(manual, "vacantUnitsShare")
    vacant_text = pct_text(vacant) if vacant else pct(h["vacant_units_share"])
    doc.kv_list([
        ("Housing units", num(h["total_units"])),
        ("Vacant units", vacant_text if vacant or h["vacant_units_share"] is not None else BLANK),
        ("Single units", f"{num(h['single_units'])} ({pct(h['single_unit_share'])})"),
        ("Multi units", f"{num(h['multi_units'])} ({pct(h['multi_unit_share'])})"),
        ("  2-3 family units", num(h["two_three_family_units"])),
        ("  4+ unit apartment units", num(h["apartment_units"])),
        ("Affordable housing", manual_text(manual, "affordableHousing") or BLANK),
    ])  # fmt: skip
    rows = [
        [m["label"], _metric(m["kind"], m["value"]), num(m["n"])] for m in h["metrics"].values()
    ]
    doc.table(
        ["Property measure", "Value", "Parcels"],
        rows,
        [300, 114, 114],
        ["left", "right", "right"],
        size=7.2,
    )
    if h["grades"]:
        grades = " · ".join(f"{g['grade']}: {num(g['parcels'])}" for g in h["grades"])
        doc.kv_list([("Building grades (parcels)", grades)])
    doc.paragraph(
        f"Source: auditor parcel file as of {h['as_of']}. Unit counts are estimates.", *_NOTE
    )


def _overlap_rows(rows: list[dict[str, Any]]) -> list[tuple[str, str]]:
    out = []
    for o in rows:
        label = o["district_name"] + (" (bulk of district)" if o["is_bulk"] else "")
        won = (
            f"{o['winner']} ({pct(o['share'])}, {o['election_label']})"
            if o["winner"]
            else "no result"
        )
        out.append((label, f"{pct(o['share_of_district'])} of district: {won}"))
    return out


def _representatives(doc: PdfDoc, d: dict[str, Any], manual: dict[str, Any]) -> None:
    r = d["representatives"]
    typed = manual.get("repOverrides") or {}
    county = [
        (c["seat"], f"{c['winner']} ({pct(c['share'])}, {c['election_label']})")
        for c in r["county_legislators"]
    ]
    doc.section_heading("REPRESENTATIVES", "Representatives")
    groups = (
        ("County legislators", "county", county),
        ("OH State House", "state_house", _overlap_rows(r["state_house"])),
        ("OH Senate", "state_senate", _overlap_rows(r["state_senate"])),
        ("US House of Representatives", "us_house", _overlap_rows(r["us_house"])),
    )
    for title, key, rows in groups:
        note = str(typed.get(key) or "").strip()
        doc.sub_heading(title)
        doc.kv_list([*(rows or [("Not available", "n/a")]), *([("Notes", note)] if note else [])])
    for note in r["notes"]:
        doc.paragraph(note, *_NOTE)


def _sources(doc: PdfDoc, d: dict[str, Any]) -> None:
    doc.section_heading("SOURCES", "Sources")
    rows = [
        (s["label"], s["filename"] + (f"  (sha256 {s['sha256'][:12]})" if s["sha256"] else ""))
        for s in d["sources"]
    ]
    doc.kv_list(rows, label_w=210.0)


def render_dossier_pdf(
    dossier: dict[str, Any], shapes: dict[str, Any] | None, manual: dict[str, Any] | None = None
) -> bytes:
    """PDF bytes for `dossier`; the map card is drawn only when `shapes` is given."""
    manual = manual or {}
    name = f"Columbus City Council {dossier['district']['name']}"
    doc = PdfDoc(f"{name} dossier", f"{name} · District dossier")
    _masthead(doc, dossier, manual)
    if shapes is not None:
        draw_district_map(doc, shapes)
    doc.section_heading("BACKGROUND RESEARCH", "Background research")
    _representation(doc, dossier, manual)
    _demographics(doc, dossier, manual)
    _housing(doc, dossier, manual)
    _representatives(doc, dossier, manual)
    draw_voter_info(doc, dossier, manual)
    draw_elections(doc, dossier, manual)
    draw_subareas(doc, dossier, manual)
    _sources(doc, dossier)
    return doc.finish()


def dossier_pdf(
    con: duckdb.DuckDBPyConnection,
    district_id: str,
    contest_ids: list[str] | None = None,
    manual: dict[str, Any] | None = None,
) -> bytes:
    """Build the dossier and map for council district `district_id` and render the PDF.

    Contests default to the standard set. Raises `NotFoundError` for an unknown district or
    contest. The map uses the latest boundary sets; contests use each election's own.
    """
    shapes = district_map_shapes(con, district_id)
    return render_dossier_pdf(build_dossier(con, district_id, contest_ids), shapes, manual)
