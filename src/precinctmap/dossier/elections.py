"""Dossier contests for one Columbus council district: defaults, the full list, one breakdown.

All queries are read-only and use materialized tables only: `geo_results` and `geo_contributions`
for the district, `precinct_results` for the Franklin County total. A district's precinct rows,
allocated by `split_share`, add back to the district's `geo_results` counts (rule 4).
Shares are fractions rounded to 4 places; vote counts are rounded to 2. Election dates are
ISO strings. The council set for an election is the one its `geo_results` rows were built on.
"""

import re
from datetime import date
from typing import Any, NamedTuple

import duckdb

from precinctmap.dossier.turnout import (
    county_summary,
    precinct_set_for,
    safe_pct,
    summary,
    ward_map,
    ward_rows,
)
from precinctmap.serve.labels import FRANKLIN_ONLY, RETROACTIVE_COUNCIL
from precinctmap.serve.results import NotFoundError, contest_info, geo_set


class _Row(NamedTuple):
    election_id: str
    contest_id: str
    name: str
    party: str | None
    jurisdiction: str | None
    contest_type: str
    election_type: str
    election_date: date
    label: str
    certified: bool


class _Slot(NamedTuple):
    """A standard dossier contest: filters on the election, the contest name and Columbus."""

    label: str
    kind: str | None  # election_type
    words: tuple[str, ...]  # lowercase fragments the contest name must contain
    party: str | None = None
    years: tuple[int, int] = (0, 9999)
    columbus: bool = False
    own_district: bool = False
    prefer_all: bool = False  # a contest over every district beats a single district's


def _dem(label: str, words: tuple[str, ...], years: tuple[int, int] = (0, 9999)) -> _Slot:
    return _Slot(label, "primary", words, "Dem", years, prefer_all=words[0] == "delegates")


_SLOTS = (
    _dem("Presidential Primary (2016 Dem)", ("delegates", "at-large"), (2016, 2016)),
    _dem("Presidential Primary (Latest Dem)", ("delegates", "at-large"), (2017, 9999)),
    _dem("Governor Primary (Dem)", ("governor",)),
    _dem("Attorney General Primary (Dem)", ("attorney general",)),
    _Slot("Governor General", "general", ("governor",)),
    _Slot("Attorney General General", "general", ("attorney general",)),
    _Slot("Presidential General", "general", ("president and vice president",)),
    _Slot(
        "Columbus City Council District {}",
        None,
        ("member of council",),
        columbus=True,
        own_district=True,
    ),
    _Slot("Columbus Mayor", None, ("mayor",), columbus=True),
)
_LIEUTENANT = re.compile(r"\s*(lt\.?|lieutenant)\b")


def _matches(r: _Row, s: _Slot, district: re.Pattern[str]) -> bool:
    name = r.name.lower()
    return (
        (s.kind is None or r.election_type == s.kind)
        and (s.party is None or r.party == s.party)
        and s.years[0] <= r.election_date.year <= s.years[1]
        and all(w in name for w in s.words)
        and not _LIEUTENANT.match(name)  # "Lt. Governor" alone is not the governor's race
        and (not s.columbus or "columbus" in f"{name} {(r.jurisdiction or '').lower()}")
        and (not s.own_district or district.search(name) is not None)
    )


def _all_districts_first(r: _Row) -> int:
    """0 for a contest over every district (or no district), 1 for a single district's."""
    return 0 if "district" not in r.name.lower() or "all districts" in r.name.lower() else 1


def _district_rows(con: duckdb.DuckDBPyConnection, district_id: str) -> list[_Row]:
    """Contests with council-district rows for the district, newest election first."""
    rows = con.execute(
        "SELECT c.election_id, c.contest_id, c.name_display, c.party, c.jurisdiction,"
        " c.contest_type, e.election_type, e.election_date, e.label, e.certified"
        " FROM contests c JOIN elections e USING (election_id)"
        " WHERE EXISTS (SELECT 1 FROM geo_results g WHERE g.contest_id = c.contest_id"
        " AND g.geography = 'council_district' AND g.feature_id = ?)"
        " ORDER BY e.election_date DESC, c.source_ordinal, c.contest_id",
        [district_id],
    ).fetchall()
    return [_Row(*r) for r in rows]


def default_dossier_contests(
    con: duckdb.DuckDBPyConnection, district_id: str
) -> list[tuple[str, str, str | None]]:
    """Ordered `(election_id, contest_id, slot_label)` for the district's standard contests.

    Slots are the Democratic presidential primaries, governor and attorney general (primary and
    general), president, the district's council race and the mayor, each the newest election with
    rows for this district (`geography = 'council_district'`). A store with none of these falls
    back to its three newest contests, with `slot_label` None. Each contest appears once.
    """
    rows = _district_rows(con, district_id)
    district = re.compile(rf"\bdistrict\s+{re.escape(district_id.lower())}\b")
    picked: dict[str, tuple[str, str, str | None]] = {}
    for slot in _SLOTS:
        found = [r for r in rows if _matches(r, slot, district)]
        if found:  # rows are newest first, so min() keeps the latest among equals
            best = min(found, key=_all_districts_first if slot.prefer_all else lambda _r: 0)
            label = slot.label.format(district_id)
            picked.setdefault(best.contest_id, (best.election_id, best.contest_id, label))
    return list(picked.values()) or [(r.election_id, r.contest_id, None) for r in rows[:3]]


def available_contests_for_district(
    con: duckdb.DuckDBPyConnection, district_id: str, selected_ids: set[str]
) -> list[dict[str, Any]]:
    """Every contest with results for the district, grouped by election (newest first)."""
    groups: dict[str, dict[str, Any]] = {}
    for r in _district_rows(con, district_id):
        group = groups.setdefault(
            r.election_id,
            {
                "election_id": r.election_id,
                "election_label": r.label,
                "election_date": r.election_date.isoformat(),
                "election_type": r.election_type,
                "certified": bool(r.certified),
                "contests": [],
            },
        )
        group["contests"].append(
            {
                "contest_id": r.contest_id,
                "name": r.name,
                "party": r.party,
                "type": r.contest_type,
                "selected": r.contest_id in selected_ids,
            }
        )
    return list(groups.values())


def _district_votes(
    con: duckdb.DuckDBPyConnection, district_id: str, election_id: str, contest_id: str
) -> tuple[dict[str, float], str | None]:
    """The district's votes by choice (geo_results) and how they were built (exact/allocated)."""
    rows = con.execute(
        "SELECT choice_id, votes, method FROM geo_results WHERE election_id = ?"
        " AND contest_id = ? AND geography = 'council_district' AND feature_id = ?",
        [election_id, contest_id, district_id],
    ).fetchall()
    return {str(c): float(v) for c, v, _ in rows}, (str(rows[0][2]) if rows else None)


def _precinct_rows(
    con: duckdb.DuckDBPyConnection,
    district_id: str,
    election_id: str,
    contest_id: str,
    ids: list[str],
) -> list[dict[str, Any]]:
    """The district's precincts with raw votes per valid choice; ward and shares come later."""
    votes: dict[str, dict[str, int]] = {}
    for prec, choice, v in con.execute(
        "SELECT precinct_name, choice_id, votes FROM precinct_results"
        " WHERE election_id = ? AND contest_id = ?",
        [election_id, contest_id],
    ).fetchall():
        votes.setdefault(str(prec), {})[str(choice)] = int(v)
    rows = con.execute(
        "SELECT precinct_name, split_share, method, weight_basis FROM geo_contributions"
        " WHERE election_id = ? AND geography = 'council_district' AND feature_id = ?"
        " ORDER BY precinct_name",
        [election_id, district_id],
    ).fetchall()
    out = []
    for name, split, method, basis in rows:
        raw = [votes.get(str(name), {}).get(i, 0) for i in ids]
        alloc = [v * float(split) for v in raw]
        out.append(
            {
                "precinct": str(name),
                "split_share": round(float(split), 4),
                "method": str(method),
                "weight_basis": str(basis),
                "on_ballot": str(name) in votes,
                "raw_votes": raw,
                "allocated_votes": [round(a, 2) for a in alloc],
                "shares": [safe_pct(v, sum(raw)) for v in raw],
                "raw_total": sum(raw),
                "allocated_total": round(sum(alloc), 2),
            }
        )
    return out


def _election_header(
    con: duckdb.DuckDBPyConnection, election_id: str
) -> tuple[dict[str, Any], bool]:
    """Election fields for the dossier and whether the council map is applied retroactively."""
    meta = con.execute(
        "SELECT label, election_date, election_type, certified FROM elections"
        " WHERE election_id = ?",
        [election_id],
    ).fetchone()
    if meta is None:
        raise NotFoundError(f"no election {election_id!r}")
    try:
        retro = geo_set(con, election_id, "council_district")[1]
    except NotFoundError:  # no council results for the election: nothing to call retroactive
        retro = False
    return {
        "election_id": election_id,
        "election_label": meta[0],
        "election_date": meta[1].isoformat(),
        "election_type": meta[2],
        "certified": bool(meta[3]),
    }, retro


def contest_breakdown(
    con: duckdb.DuckDBPyConnection,
    district_id: str,
    election_id: str,
    contest_id: str,
    slot_label: str | None = None,
) -> dict[str, Any]:
    """One contest in one council district: totals, county context, precincts and wards.

    Raises NotFoundError when the contest is not in the election. Precinct votes are Franklin
    County's, allocated by `split_share`; the district counts come from `geo_results`.
    """
    info = contest_info(con, election_id, contest_id)
    header, retro = _election_header(con, election_id)
    choices = [c for c in info["choices"] if c["counts"]]
    ids = [c["choice_id"] for c in choices]
    by_choice, method = _district_votes(con, district_id, election_id, contest_id)
    district = summary(by_choice, ids)
    county = county_summary(con, election_id, contest_id, ids)
    county["district_share_of_county"] = safe_pct(district["total"], county["total"])
    wards = ward_map(con, precinct_set_for(con, election_id))
    precincts = _precinct_rows(con, district_id, election_id, contest_id, ids)
    for row in precincts:
        ward = wards.get(row["precinct"])
        row["ward_id"], row["ward_name"] = (ward[0], ward[1]) if ward else (None, None)
        row["district_share"] = safe_pct(row["allocated_total"], district["total"])
    return {
        "slot_label": slot_label,
        **header,
        "contest_id": contest_id,
        "contest_name": info["name"],
        "party": info["party"],
        "contest_type": info["type"],
        "retroactive": retro,
        "method": method,
        "source_file": info["source_file"],
        "source_sha256": info["file_id"],
        "notes": [FRANKLIN_ONLY, *([RETROACTIVE_COUNCIL] if retro else [])],
        "choices": [{k: c[k] for k in ("choice_id", "name", "party", "kind")} for c in choices],
        "district_summary": district,
        "county_summary": county,
        "precinct_rows": precincts,
        "ward_rows": ward_rows(precincts, wards, [by_choice.get(i, 0.0) for i in ids]),
    }
