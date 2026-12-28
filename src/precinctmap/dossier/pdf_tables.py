"""Table sections of the dossier PDF: voter information, election results, ward summaries.

Pure layout over a `build_dossier` dict plus the hand-typed `manual` notes. Shares in the dossier
are fractions; they print as percentages. Slots the data cannot fill print as `BLANK`.
"""

from collections.abc import Sequence
from typing import Any

from precinctmap.dossier.pdf_canvas import CONTENT_W, MUTED, PdfDoc

BLANK = "____________"
_PARTY_KEYS = (
    "Democrats", "Republicans", "Green", "Libertarian", "Independent", "Other", "Unaffiliated"
)  # fmt: skip
_EXACT = 0.9999  # split_share at or above this is a whole precinct
_RIGHT = "right"
_WARD_ROWS = (
    ("population", "Population"),
    ("median_household_income", "Median household income"),
    ("renter_share", "Renter households"),
    ("bachelors_share", "Bachelor's degree or higher"),
    ("white_nh_share", "White, not Hispanic"),
    ("black_share", "Black, not Hispanic"),
    ("hispanic_share", "Hispanic or Latino"),
    ("asian_share", "Asian, not Hispanic"),
    ("total_units", "Housing units"),
    ("likely_rental_units", "Likely rental units"),
    ("median_total_value", "Median total property value"),
)


def num(v: float | None, digits: int = 0) -> str:
    return "n/a" if v is None else f"{v:,.{digits}f}"


def pct(v: float | None) -> str:
    """A fraction as a percentage with one decimal."""
    return "n/a" if v is None else f"{v * 100:.1f}%"


def manual_text(manual: dict[str, Any], key: str) -> str:
    return str(manual.get(key) or "").strip()


def pct_text(s: str) -> str:
    """Hand-typed percentage: a bare number gets a % sign, anything else stays as typed."""
    return f"{s}%" if s.replace(".", "", 1).isdigit() else s


def _parse(s: Any) -> float | None:
    try:
        v = float(str(s or "").replace(",", "").replace("%", "").strip())
    except ValueError:
        return None
    return v if v >= 0 else None


def _split_widths(lead: Sequence[float], tail: Sequence[float], n: int) -> list[float]:
    """Widths summing to CONTENT_W: `lead` columns, `n` equal choice columns, `tail` columns."""
    each = round((CONTENT_W - sum(lead) - sum(tail)) / n, 2)
    widths = [*lead, *[each] * n, *tail]
    widths[-1] = CONTENT_W - sum(widths[:-1])
    return widths


def _party_rows(manual: dict[str, Any]) -> list[tuple[str, str]]:
    typed = manual.get("partyRegistration") or {}
    keys = [*_PARTY_KEYS, *(k for k in typed if k not in _PARTY_KEYS)]
    return [(f"Party registration: {k}", str(typed.get(k) or "").strip() or BLANK) for k in keys]


def _history_tables(doc: PdfDoc, t: dict[str, Any]) -> None:
    primary = next(
        (e for e in t["elections"] if e["election_type"] == "primary" and e["parties"]), None
    )
    if primary:
        doc.sub_heading(f"Primary party ballots ({primary['label']})")
        rows = [
            [p["label"], num(p["ballots"]), pct(p["of_registered"]), pct(p["of_ballots"])]
            for p in primary["parties"]
        ]
        head = ["Party ballot", "Ballots", "% of registered", "% of ballots"]
        doc.table(head, rows, [228, 100, 100, 100], ["left", _RIGHT, _RIGHT, _RIGHT])
    if t["elections"]:
        doc.sub_heading("Voter turnout history")
        head = [
            "Election",
            "Registered",
            "Ballots",
            "Turnout",
            "Franklin Co. turnout",
            "Dist. share",
        ]
        rows = [
            [e["label"], num(e["registered"]), num(e["ballots_cast"]), pct(e["turnout"]),
             pct(e["county_turnout"]), pct(e["district_share_of_county_ballots"])]
            for e in t["elections"]
        ]  # fmt: skip
        doc.table(head, rows, [178, 62, 58, 58, 86, 86], ["left", *[_RIGHT] * 5])
        note = "District figures are Franklin County precinct counts weighted by split share."
        doc.paragraph(note, 7.5, "F3", MUTED)


def draw_voter_info(doc: PdfDoc, dossier: dict[str, Any], manual: dict[str, Any]) -> None:
    """Registered voters, party-registration slots, primary ballots, turnout history, precincts."""
    t = dossier["turnout"]
    doc.section_heading("VOTER INFORMATION", "Voter information")
    when = f" ({t['latest_election_label']})" if t["latest_election_label"] else ""
    doc.kv_list([("Registered voters", num(t["latest_registered"]) + when), *_party_rows(manual)])
    note = "Ohio rolls track the last primary ballot requested, not permanent party registration."
    doc.paragraph(note, 7.5, "F3", MUTED)
    _history_tables(doc, t)
    if t["latest_precincts"]:
        doc.sub_heading(f"Precinct turnout ({t['latest_election_label']})")
        rows = [
            [p["precinct"], p["ward_name"] or "n/a",
             "Whole" if p["split_share"] >= _EXACT else pct(p["split_share"]),
             num(p["registered"]), num(p["ballots_cast"]), pct(p["turnout"])]
            for p in t["latest_precincts"]
        ]  # fmt: skip
        head = ["Precinct", "Ward", "Split", "Registered", "Ballots", "Turnout"]
        doc.table(
            head, rows, [150, 110, 50, 72, 72, 74], ["left", "left", _RIGHT, _RIGHT, _RIGHT, _RIGHT]
        )


def _names(c: dict[str, Any]) -> list[str]:
    """Choice headers; with more than 5 choices only clipped names, so the columns stay legible."""
    many = len(c["choices"]) > 5
    out = []
    for x in c["choices"]:
        text = x["name"] if many or not x["party"] else f"{x['name']} ({x['party']})"
        cap = 14 if many else 30
        out.append(text if len(text) <= cap else text[: cap - 1] + "…")
    return out


def _state_cells(c: dict[str, Any], entry: dict[str, Any]) -> tuple[list[str], list[str], str]:
    """Typed statewide counts, percentages (computed when numeric) and total."""
    counts = [
        str((entry.get("counts") or {}).get(x["choice_id"]) or "").strip() for x in c["choices"]
    ]
    nums = [_parse(s) for s in counts]
    total = _parse(entry.get("total"))
    if total is None and nums and all(n is not None for n in nums):
        total = sum(n for n in nums if n is not None)
    typed = entry.get("pcts") or {}
    pcts = [
        pct(n / total) if n is not None and total else str(typed.get(x["choice_id"]) or "").strip()
        for n, x in zip(nums, c["choices"], strict=True)
    ]
    return counts, pcts, num(total) if total is not None else str(entry.get("total") or "").strip()


def _full(total: float) -> str:
    return "100.0%" if total > 0 else "n/a"


def _summary_table(doc: PdfDoc, c: dict[str, Any], manual: dict[str, Any]) -> None:
    d, county = c["district_summary"], c["county_summary"]
    entry = (manual.get("stateTotals") or {}).get(c["contest_id"]) or {}
    s_counts, s_pcts, s_total = _state_cells(c, entry)
    rows = [
        ["District count", *[num(v) for v in d["counts"]], num(d["total"])],
        ["District %", *[pct(v) for v in d["shares"]], _full(d["total"])],
        ["Franklin County count", *[num(v) for v in county["counts"]], num(county["total"])],
        ["Franklin County %", *[pct(v) for v in county["shares"]], _full(county["total"])],
        ["State count", *s_counts, s_total],
        ["State count %", *s_pcts, "100.0%" if any(s_pcts) else ""],
    ]
    n = len(c["choices"])
    widths = _split_widths([100], [52], n)
    doc.table(["Level", *_names(c), "Total"], rows, widths, ["left", *[_RIGHT] * (n + 1)],
              size=7.8 if n <= 5 else 7.0)  # fmt: skip
    if county["other_counties"]:
        where = ", ".join(county["other_counties"])
        doc.paragraph(
            f"Part of this contest's electorate lies in {where}; those results are not loaded, so "
            "Franklin County figures cover Franklin County only.", 7.5, "F3", MUTED)  # fmt: skip


def _precinct_table(doc: PdfDoc, c: dict[str, Any]) -> None:
    n = len(c["choices"])
    rows = [r for r in c["precinct_rows"] if r["on_ballot"]]
    body = []
    for r in rows:
        digits = 0 if r["split_share"] >= _EXACT else 1
        body.append([
            r["precinct"], r["ward_name"] or "n/a",
            "Whole" if r["split_share"] >= _EXACT else pct(r["split_share"]),
            *[num(v, digits) for v in r["allocated_votes"]],
            num(r["allocated_total"], digits), pct(r["district_share"]),
        ])  # fmt: skip
    d = c["district_summary"]
    footer = ["Total", "", "", *[num(v, 1) for v in d["counts"]], num(d["total"], 1), "100.0%"]
    compact = n > 4
    lead = [70, 56, 34] if compact else [96, 82, 44]
    widths = _split_widths(lead, [44, 40] if compact else [52, 46], n)
    head = ["Precinct", "Ward", "Split", *_names(c), "Total", "% Dist."]
    aligns = ["left", "left", _RIGHT, *[_RIGHT] * (n + 2)]
    doc.sub_heading("Precinct-level breakdown")
    doc.table(head, body, widths, aligns, footer, size=6.8 if compact else 7.6)
    doc.paragraph("Votes are allocated by split share; split precincts show one decimal.",
                  7.5, "F3", MUTED)  # fmt: skip
    if len(rows) < len(c["precinct_rows"]):
        gap = len(c["precinct_rows"]) - len(rows)
        doc.paragraph(f"{gap} precinct(s) omitted: this contest was not on their ballot.",
                      7.5, "F3", MUTED)  # fmt: skip


def draw_elections(doc: PdfDoc, dossier: dict[str, Any], manual: dict[str, Any]) -> None:
    """Per contest: heading, source line, district/county/state summary, precinct breakdown."""
    doc.section_heading("ELECTION RESULTS", "Election results")
    for c in dossier["selected_contests"]:
        doc.ensure(110)
        slot = f"{c['slot_label']}: " if c["slot_label"] else ""
        doc.sub_heading(f"{slot}{c['contest_name']}")
        bits = [c["election_label"], f"{c['party']} ballot" if c["party"] else ""]
        bits += ["certified" if c["certified"] else "unofficial"]
        bits += ["boundaries applied retroactively" if c["retroactive"] else ""]
        bits += [f"source: {c['source_file']} (sha256 {c['source_sha256'][:12]})"]
        doc.paragraph(" · ".join(b for b in bits if b), 7.5, "F1", MUTED)
        _summary_table(doc, c, manual)
        for note in c["notes"]:
            doc.paragraph(note, 7.5, "F3", MUTED)
        _precinct_table(doc, c)


def _fmt_key(key: str, v: float | None) -> str:
    if v is None:
        return "n/a"
    if key.endswith("_share"):
        return pct(v)
    return f"${v:,.0f}" if "income" in key or "value" in key else num(v)


def _district_value(d: dict[str, Any], key: str) -> float | None:
    metric = d["demographics"]["metrics"].get(key) or d["housing"]["metrics"].get(key) or {}
    value = d["housing"].get(key)
    return value if value is not None else metric.get("value")


def _ward(doc: PdfDoc, d: dict[str, Any], w: dict[str, Any], manual: dict[str, Any]) -> None:
    doc.ensure(90)
    inside = f"{w['precincts_in_district']} of {w['total_precincts_in_ward']}"
    badge = f" - partial ward ({inside} precincts in district)"
    doc.sub_heading(w["ward_name"] + (badge if w["partial_in_district"] else ""))
    stats = {**w["demographics"], **w["housing"]}
    rows = [
        [label, _fmt_key(key, stats.get(key)), _fmt_key(key, _district_value(d, key))]
        for key, label in _WARD_ROWS
        if stats.get(key) is not None
    ]
    if rows:
        doc.table(
            ["Whole ward", "Ward", "District"],
            rows,
            [260, 134, 134],
            ["left", _RIGHT, _RIGHT],
            size=7.2,
        )
    typed = (manual.get("subareaNotes") or {}).get(f"ward:{w['ward_id']}") or {}
    extras = [("% are female", pct_text(str(typed.get("femaleShare") or "").strip())),
              ("Affordable housing", str(typed.get("affordableHousing") or "").strip()),
              ("Notes", str(typed.get("notes") or "").strip())]  # fmt: skip
    doc.kv_list([(k, v) for k, v in extras if v])
    if w["contests"]:
        crows = [_contest_row(r) for r in w["contests"]]
        head = ["Contest", "Area total", "% of district", "Top choice in area"]
        doc.table(head, crows, [240, 66, 66, 156], ["left", _RIGHT, _RIGHT, "left"], size=7.2)


def _contest_row(r: dict[str, Any]) -> list[str]:
    ranked = [(s, n) for s, n in zip(r["area_shares"], r["choices"], strict=True) if s is not None]
    top = (
        f"{max(ranked)[1]} {pct(max(ranked)[0])}" if ranked and r["area_total"] > 0 else "no votes"
    )
    return [f"{r['contest_name']} ({r['election_label']})", num(r["area_total"]),
            pct(r["total_district_share"]), top]  # fmt: skip


def draw_subareas(doc: PdfDoc, dossier: dict[str, Any], manual: dict[str, Any]) -> None:
    """One block per ward: whole-ward figures against the district, typed notes, contest results."""
    doc.section_heading("SUB-DISTRICT BREAKDOWNS", "Ward summaries")
    wards = dossier["subareas"]["wards"]
    if not wards:
        doc.paragraph("No wards are loaded for this district.", 8.5)
        return
    doc.paragraph("Ward demographics and housing are whole-ward figures; a ward may extend past "
                  "the district. Contest results count only the ward's precincts inside it.",
                  7.5, "F3", MUTED)  # fmt: skip
    for w in wards:
        _ward(doc, dossier, w, manual)
