"""Markdown report and precinct CSV for a council district dossier.

Pure formatting of a `build_dossier` dict: no store access, no numbers computed beyond display
rounding. Fields the data cannot supply (manual fields) are printed as blanks to fill in.
Shares in the dossier are fractions; they are shown as percentages here.
"""

import csv
import io
from typing import Any

BLANK = "________"
_DEMOGRAPHIC_COLUMNS = (
    "population",
    "households",
    "white_nh_share",
    "black_share",
    "hispanic_share",
    "asian_share",
    "renter_share",
    "owner_occupied_share",
    "median_household_income",
    "bachelors_share",
)
_HOUSING_COLUMNS = (
    "total_units",
    "single_units",
    "multi_units",
    "likely_rental_units",
    "median_total_value",
)


def _num(v: float | None, digits: int = 0) -> str:
    return "n/a" if v is None else f"{v:,.{digits}f}"


def _pct(v: float | None) -> str:
    return "n/a" if v is None else f"{v * 100:.1f}%"


def _metric(kind: str, v: float | None) -> str:
    if v is None:
        return "n/a"
    return {"share": _pct(v), "currency": f"${v:,.0f}", "density": _num(v, 1)}.get(kind, _num(v))


def _cell(v: Any) -> str:
    return str(v).replace("|", "\\|").replace("\n", " ")


def _table(headers: list[str], rows: list[list[Any]]) -> list[str]:
    lines = ["| " + " | ".join(_cell(h) for h in headers) + " |"]
    lines.append("|" + "|".join("---" for _ in headers) + "|")
    lines.extend("| " + " | ".join(_cell(c) for c in r) + " |" for r in rows)
    return [*lines, ""]


def _header(d: dict[str, Any]) -> list[str]:
    dist = d["district"]
    return [
        f"# Columbus City Council District {dist['feature_id']}",
        "",
        f"Prepared by: {BLANK}",
        "",
        f"- Land area: {_num(dist['land_sqmi'], 1)} sq mi (water excluded)",
        f"- Precincts: {dist['precinct_count']} ({dist['exact_precincts']} entirely inside,"
        f" {dist['split_precincts']} split and allocated by population)",
        f"- Wards: {dist['ward_count']}",
        "",
    ]


def _demographics(d: dict[str, Any]) -> list[str]:
    demo = d["demographics"]
    out = ["## Demographics", ""]
    if not demo["available"]:
        return [*out, "No census statistics are loaded for this district.", ""]
    out += [f"Source: {demo['release_label']}. Margins of error are at 90% confidence.", ""]
    rows = [
        [m["label"], _metric(m["kind"], m["value"]), _metric(m["kind"], m["moe"]), m["universe"]]
        for m in demo["metrics"].values()
    ]
    out += _table(["Measure", "Estimate", "Margin of error", "Universe"], rows)
    return [*out, f"Female share of population: {BLANK}", ""]


def _housing(d: dict[str, Any]) -> list[str]:
    h = d["housing"]
    out = ["## Housing", ""]
    if not h["available"]:
        return [*out, "No parcel statistics are loaded for this district.", ""]
    out += [f"Source: auditor parcel file as of {h['as_of']}. Unit counts are estimates.", ""]
    rows = [
        ["Housing units", _num(h["total_units"]), ""],
        ["Single-unit", _num(h["single_units"]), _pct(h["single_unit_share"])],
        ["Multi-unit", _num(h["multi_units"]), _pct(h["multi_unit_share"])],
    ]
    out += _table(["Structure type", "Units", "Share"], rows)
    extra = [[m["label"], _metric(m["kind"], m["value"])] for m in h["metrics"].values()]
    out += _table(["Property measure", "Value"], extra)
    return [*out, f"Vacant housing units: {BLANK}", f"Affordable housing: {BLANK}", ""]


def _winner_line(label: str, w: dict[str, Any] | None) -> str:
    if not w or not w.get("winner"):
        return f"- {label}: n/a"
    return f"- {label}: {w['winner']} ({w['election_label']}, {_pct(w['share'])})"


def _representatives(d: dict[str, Any]) -> list[str]:
    r = d["representatives"]
    inc = r["incumbent"]
    out = ["## Representatives", ""]
    status = "" if not inc else "unopposed" if inc["unopposed"] else _pct(inc["share"])
    out.append(
        f"- Council member: {inc['name']} ({inc['election_label']}, {status})"
        if inc
        else "- Council member: n/a"
    )
    out += [f"  - Running again: {BLANK}", f"  - Term limit year: {BLANK}"]
    out += [
        f"- {c['seat']}: {c['winner']} ({c['election_label']})" for c in r["county_legislators"]
    ]
    for key, title in (("state_house", "Ohio House"), ("state_senate", "Ohio Senate")):
        out += [_winner_line(f"{title} {o['district_name']}", o) for o in r[key]]
    out += [_winner_line(o["district_name"], o) for o in r["us_house"]]
    return [*out, "", *[f"_{n}_" for n in r["notes"]], ""]


def _turnout(d: dict[str, Any]) -> list[str]:
    rows = [
        [
            e["label"],
            _num(e["registered"]),
            _num(e["ballots_cast"]),
            _pct(e["turnout"]),
            _pct(e["county_turnout"]),
            _pct(e["district_share_of_county_ballots"]),
        ]
        for e in d["turnout"]["elections"]
    ]
    out = ["## Voter information and turnout", ""]
    head = ["Election", "Registered", "Ballots", "Turnout", "County turnout", "Share of county"]
    out += _table(head, rows)
    return [*out, f"Party registration: {BLANK}", ""]


def _choice_names(c: dict[str, Any]) -> list[str]:
    return [f"{x['name']} ({x['party']})" if x["party"] else x["name"] for x in c["choices"]]


def _votes(counts: list[float], shares: list[float | None]) -> list[str]:
    return [f"{_num(n)} ({_pct(s)})" for n, s in zip(counts, shares, strict=True)]


def _contest_summary(c: dict[str, Any], district_id: str) -> list[str]:
    d, county = c["district_summary"], c["county_summary"]
    head = ["", *_choice_names(c), "Total"]
    rows = [
        [f"District {district_id}", *_votes(d["counts"], d["shares"]), _num(d["total"])],
        ["Franklin County", *_votes(county["counts"], county["shares"]), _num(county["total"])],
        ["State", *[BLANK for _ in c["choices"]], BLANK],
    ]
    return _table(head, rows)


def _precinct_table(c: dict[str, Any]) -> list[str]:
    head = ["Precinct", "Ward", "Split share", *_choice_names(c), "Total", "Share of district"]
    rows = [
        [
            p["precinct"],
            p["ward_name"] or "n/a",
            _pct(p["split_share"]),
            *[_num(v, 1) for v in p["allocated_votes"]],
            _num(p["allocated_total"], 1),
            _pct(p["district_share"]),
        ]
        for p in c["precinct_rows"]
    ]
    d = c["district_summary"]
    totals = [*[_num(v, 1) for v in d["counts"]], _num(d["total"], 1)]
    rows.append(["Total", "", "", *totals, "100.0%"])
    return _table(head, rows)


def _contests(d: dict[str, Any]) -> list[str]:
    out: list[str] = []
    for c in d["selected_contests"]:
        out += [f"## {c['contest_name']}", "", f"{c['election_label']} ({c['election_date']})", ""]
        out += _contest_summary(c, d["district"]["feature_id"])
        out += ["Precinct breakdown (votes allocated by split share):", ""]
        out += _precinct_table(c)
        out += [f"_{n}_" for n in c["notes"]] + [f"Source file: {c['source_file']}", ""]
    return out


def _wards(d: dict[str, Any]) -> list[str]:
    rows = []
    for w in d["subareas"]["wards"]:
        t = w["turnout"][0] if w["turnout"] else {}
        rows.append(
            [
                w["ward_name"],
                f"{w['precincts_in_district']} of {w['total_precincts_in_ward']}",
                _num(w["demographics"].get("population")),
                _pct(w["demographics"].get("renter_share")),
                _num(w["housing"].get("total_units")),
                _pct(t.get("turnout")),
            ]
        )
    head = ["Ward", "Precincts in district", "Population", "Renters", "Units", "Latest turnout"]
    note = "Whole-ward figures; a ward may extend past the district."
    return ["## Wards", "", note, "", *_table(head, rows)]


def _sources(d: dict[str, Any]) -> list[str]:
    out = ["## Sources", ""]
    for s in d["sources"]:
        sha = f", sha256 {s['sha256'][:12]}" if s["sha256"] else ""
        out.append(f"- {s['label']}: {s['filename']}{sha}")
    return [*out, ""]


def dossier_markdown(dossier: dict[str, Any]) -> str:
    """The dossier as a Markdown report; manual fields are left as blanks to fill in."""
    parts = (_header, _demographics, _housing, _representatives, _turnout, _contests, _wards)
    lines: list[str] = []
    for part in parts:
        lines += part(dossier)
    return "\n".join([*lines, *_sources(dossier)])


def _defuse(v: Any) -> Any:
    """Prefix text a spreadsheet would run as a formula (`= + @ - tab CR`) with an apostrophe."""
    if not isinstance(v, str) or not v:
        return v
    if v[0] in "=+@\t\r":
        return "'" + v
    if v[0] == "-":
        try:
            float(v)
        except ValueError:
            return "'" + v
    return v


def _contest_columns(contests: list[dict[str, Any]]) -> list[str]:
    cols = []
    for c in contests:
        tag = f"{c['contest_name']} ({c['election_label']})"
        for name in (x["name"] for x in c["choices"]):
            cols += [f"{tag}: {name} votes", f"{tag}: {name} share"]
        cols += [f"{tag}: total votes", f"{tag}: share of district votes"]
    return cols


def _contest_cells(contests: list[dict[str, Any]], p: dict[str, Any]) -> list[Any]:
    by_id = {c["contest_id"]: c for c in p["contests"]}
    cells: list[Any] = []
    for c in contests:
        row = by_id.get(c["contest_id"])
        n = len(c["choices"])
        if row is None:
            cells += [None] * (2 * n + 2)
            continue
        for votes, share in zip(row["area_counts"], row["area_shares"], strict=True):
            cells += [votes, share]
        cells += [row["area_total"], row["total_district_share"]]
    return cells


def dossier_precincts_csv(dossier: dict[str, Any]) -> str:
    """One CSV row per precinct: ward, split, demographics, housing, turnout and contest votes.

    Votes are allocated by split share; shares are fractions. Text cells that could run as
    spreadsheet formulas are defused.
    """
    contests = dossier["selected_contests"]
    head = ["precinct", "ward_id", "ward_name", "split_share", "method", "weight_basis"]
    head += [*_DEMOGRAPHIC_COLUMNS, *_HOUSING_COLUMNS]
    head += ["latest_registered", "latest_ballots", "latest_turnout", *_contest_columns(contests)]
    buf = io.StringIO()
    writer = csv.writer(buf, lineterminator="\n")
    writer.writerow(head)
    for p in dossier["subareas"]["precincts"]:
        row: list[Any] = [p[k] for k in head[:6]]
        row += [p["demographics"].get(k) for k in _DEMOGRAPHIC_COLUMNS]
        row += [p["housing"].get(k) for k in _HOUSING_COLUMNS]
        row += [p["latest_registered"], p["latest_ballots"], p["latest_turnout"]]
        row += _contest_cells(contests, p)
        writer.writerow([_defuse("" if v is None else v) for v in row])
    return buf.getvalue()
