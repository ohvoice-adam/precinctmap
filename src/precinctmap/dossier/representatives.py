"""Who represents a Columbus council district, from results already in the store.

Council incumbent, county commissioners, and the Ohio House, Ohio Senate and U.S. House districts
overlapping the district, each with its latest Franklin County winner (precinct results only,
shares exclude over/under votes). Overlaps: residential parcels if loaded, else the crosswalks;
U.S. House: allocated votes. Read-only. Answers "who won", not "who serves now".
"""

import re
from collections.abc import Callable
from typing import Any

import duckdb

from precinctmap.ingest.model import NON_VOTE_KINDS

NOTE = (
    "Derived from the latest election results and boundary overlaps in the store; verify current "
    "officeholders for appointments, resignations, or term status. Congressional and legislative "
    "vote totals reflect Franklin County precincts only."
)
_SKIP_KINDS = frozenset({*NON_VOTE_KINDS, "write_in", "withdrawn", "no_petition"})
_NOISE = 0.005  # overlaps below this share of the district are dropped (unless the only one)
_OFFICES = {
    "state_house": ("House", "state representative"),
    "state_senate": ("Senate", "state senator"),
}
_CONGRESS = "representative to congress"
_NO_WINNER: dict[str, Any] = dict.fromkeys(
    ("winner", "election_label", "election_date", "votes", "share", "source_file")
)
_CONTEST_SQL = (
    "SELECT c.contest_id, c.name_display, e.election_id, e.label, e.election_date, f.filename"
    " FROM contests c JOIN elections e USING (election_id)"
    " JOIN source_files f ON f.file_id = c.file_id WHERE f.status = 'active'"
)


def _ordinal(n: int) -> str:
    suffix = "th" if 11 <= n % 100 <= 13 else {1: "st", 2: "nd", 3: "rd"}.get(n % 10, "th")
    return f"{n}{suffix}"


def _share(votes: float, total: float) -> float | None:
    return round(votes / total, 4) if total > 0 else None


def _pick(rows: list[tuple[str, str, Any]]) -> tuple[str, float, float, int] | None:
    """(winner, votes, valid votes, real candidates) from (name, choice_kind, votes) rows."""
    valid = [(n, k, float(v)) for n, k, v in rows if k not in NON_VOTE_KINDS]
    real = [r for r in valid if r[1] not in _SKIP_KINDS]
    pool = real or valid
    if not pool:
        return None
    name, _, votes = max(pool, key=lambda r: r[2])
    return name, votes, sum(r[2] for r in valid), len(real)


def _winner(con: duckdb.DuckDBPyConnection, contest_id: str) -> dict[str, Any]:
    """Franklin County winner of one contest (summed precinct results); Nones if none."""
    rows = con.execute(
        "SELECT ch.name_display, ch.choice_kind, sum(r.votes) FROM precinct_results r"
        " JOIN choices ch ON ch.choice_id = r.choice_id WHERE r.contest_id = ?"
        " GROUP BY ch.choice_id, ch.name_display, ch.choice_kind",
        [contest_id],
    ).fetchall()
    meta = con.execute(_CONTEST_SQL + " AND c.contest_id = ?", [contest_id]).fetchone()
    picked = _pick(rows)
    if picked is None or meta is None:
        return dict(_NO_WINNER)
    name, votes, total, _ = picked
    return {
        "winner": name,
        "election_label": meta[3],
        "election_date": meta[4].isoformat(),
        "votes": round(votes, 2),
        "share": _share(votes, total),
        "source_file": meta[5],
    }


def _incumbent(con: duckdb.DuckDBPyConnection, district_id: str) -> dict[str, Any] | None:
    """Latest winner of this district's council contest, from the district's own results."""
    pattern = re.compile(rf"\bdistrict\s+{re.escape(district_id)}\b")
    rows = con.execute(
        _CONTEST_SQL + " AND lower(c.name_display) LIKE '%council%' AND EXISTS ("
        "SELECT 1 FROM geo_results r WHERE r.contest_id = c.contest_id"
        " AND r.geography = 'council_district' AND r.feature_id = ?)"
        " ORDER BY e.election_date DESC, c.source_ordinal",
        [district_id],
    ).fetchall()
    hits = [r for r in rows if pattern.search(r[1].lower())]
    hits.sort(key=lambda r: "columbus" not in r[1].lower())  # stable: newest first within
    if not hits:
        return None
    contest_id, name, election_id, label, date, filename = hits[0]
    picked = _pick(
        con.execute(
            "SELECT ch.name_display, ch.choice_kind, r.votes FROM geo_results r"
            " JOIN choices ch ON ch.choice_id = r.choice_id WHERE r.contest_id = ?"
            " AND r.geography = 'council_district' AND r.feature_id = ?",
            [contest_id, district_id],
        ).fetchall()
    )
    if picked is None:
        return None
    winner, votes, total, candidates = picked
    return {
        "name": winner,
        "election_id": election_id,
        "election_label": label,
        "election_date": date.isoformat(),
        "contest_name": name,
        "votes": round(votes, 2),
        "share": _share(votes, total),
        "unopposed": candidates == 1,
        "source_file": filename,
    }


def _county_legislators(con: duckdb.DuckDBPyConnection) -> list[dict[str, Any]]:
    """County commissioner seats from the two latest general elections that had them."""
    rows = con.execute(
        _CONTEST_SQL + " AND e.election_type = 'general' AND c.contest_type = 'candidate'"
        " AND lower(c.name_display) LIKE '%county commissioner%'"
        " AND lower(c.name_display) NOT LIKE '%committee%'"
        " ORDER BY e.election_date DESC, c.source_ordinal"
    ).fetchall()
    latest = list(dict.fromkeys(r[2] for r in rows))[:2]
    rows = [r for r in rows if r[2] in latest]
    elections_of: dict[str, set[str]] = {}
    for r in rows:
        elections_of.setdefault(" ".join(r[1].lower().split()), set()).add(r[2])
    seen: set[str] = set()
    seats: list[dict[str, Any]] = []
    for contest_id, name, _, _, date, _ in rows:
        clean = " ".join(name.split())
        staggered = len(elections_of[clean.lower()]) > 1 and not re.search(r"\d", clean)
        seat = f"{clean} ({date.year})" if staggered else clean  # no term date: keep both years
        if seat.lower() not in seen:
            seen.add(seat.lower())
            seats.append({"seat": seat, **_winner(con, contest_id)})
    return seats


def _build(
    shares: dict[str, float],
    basis: str,
    describe: Callable[[str], tuple[str, dict[str, Any]]],
) -> list[dict[str, Any]]:
    """Normalize overlaps to shares of the district, drop noise, rank, and flag the bulk."""
    total = sum(shares.values())
    if total <= 0:
        return []
    ranked = sorted(((k, v / total) for k, v in shares.items()), key=lambda kv: (-kv[1], kv[0]))
    kept = [kv for kv in ranked if kv[1] >= _NOISE] or ranked[:1]
    top = kept[0][1]
    second = kept[1][1] if len(kept) > 1 else 0.0
    bulk = len(kept) == 1 or top >= 0.5 or (top > 0.45 and top > 1.5 * second)
    out = []
    for i, (key, share) in enumerate(kept):
        name, winner = describe(key)
        out.append(
            {
                "district_id": key,
                "district_name": name,
                "share_of_district": round(share, 4),
                "is_bulk": bulk and i == 0,
                "basis": basis,
                **winner,
            }
        )
    return out


def _latest_set(con: duckdb.DuckDBPyConnection, geography: str) -> str | None:
    row = con.execute(
        "SELECT boundary_set_id FROM boundary_sets WHERE geography = ?"
        " ORDER BY valid_from DESC, loaded_at DESC LIMIT 1",
        [geography],
    ).fetchone()
    return str(row[0]) if row else None


def _parcel_overlap(
    con: duckdb.DuckDBPyConnection, geo: str, district_id: str
) -> list[tuple[Any, ...]]:
    """(set id, feature id, residential parcels) in the district, newest active parcel file."""
    return con.execute(
        f"SELECT a.{geo}_set_id, a.{geo}, count(*) AS n FROM parcel_assignments a"
        " JOIN parcels p ON p.file_id = a.file_id AND p.pid = a.pid"
        " WHERE a.file_id = (SELECT file_id FROM parcel_files WHERE status = 'active'"
        " ORDER BY as_of DESC, ingested_at DESC LIMIT 1)"
        f" AND a.council_district = ? AND a.{geo} IS NOT NULL AND p.residential"
        " GROUP BY 1, 2 ORDER BY n DESC, 2",
        [district_id],
    ).fetchall()


def _crosswalk_overlap(
    con: duckdb.DuckDBPyConnection, geo: str, district_id: str
) -> tuple[dict[str, float], str | None]:
    """Precinct-level overlap: sum of council split share x target split share per precinct."""
    precinct, council, target = (_latest_set(con, g) for g in ("precinct", "council_district", geo))
    if precinct is None or council is None or target is None:
        return {}, None
    rows = con.execute(
        "SELECT l.feature_id, sum(c.split_share * l.split_share) FROM precinct_crosswalk c"
        " JOIN precinct_crosswalk l ON l.precinct_set_id = c.precinct_set_id"
        " AND l.precinct_name = c.precinct_name"
        " WHERE c.precinct_set_id = ? AND c.target_set_id = ? AND l.target_set_id = ?"
        " AND c.feature_id = ? GROUP BY 1",
        [precinct, council, target, district_id],
    ).fetchall()
    return {str(f): float(s) for f, s in rows}, target


def _state_districts(
    con: duckdb.DuckDBPyConnection, geo: str, district_id: str
) -> list[dict[str, Any]]:
    rows = _parcel_overlap(con, geo, district_id)
    if rows:
        shares, set_id = {str(f): float(n) for _, f, n in rows}, rows[0][0]
        basis = "residential_parcels"
    else:
        (shares, set_id), basis = _crosswalk_overlap(con, geo, district_id), "precinct_crosswalk"
    label, needle = _OFFICES[geo]
    contests = con.execute(
        "SELECT c.contest_id, lower(c.name_display) FROM contests c"
        " JOIN elections e USING (election_id) JOIN source_files f ON f.file_id = c.file_id"
        " WHERE f.status = 'active' AND e.election_type = 'general'"
        " AND lower(c.name_display) LIKE ? ORDER BY e.election_date DESC, c.source_ordinal",
        [f"%{needle}%"],
    ).fetchall()

    def describe(fid: str) -> tuple[str, dict[str, Any]]:
        number = int(fid) if fid.isdigit() else None
        shown = str(number) if number is not None else fid
        feat = con.execute(
            "SELECT name FROM features WHERE boundary_set_id = ? AND feature_id = ?",
            [set_id, fid],
        ).fetchone()
        name = str(feat[0]) if feat and feat[0] else f"{label} District {shown}"
        pattern = re.compile(rf"{needle}.*\b{_ordinal(number)}\b") if number else None
        found = next((c for c, n in contests if pattern and pattern.search(n)), None)
        return name, _winner(con, found) if found else dict(_NO_WINNER)

    return _build(shares, basis, describe)


def _us_house(con: duckdb.DuckDBPyConnection, district_id: str) -> list[dict[str, Any]]:
    """Congressional districts by allocated votes cast inside the council district."""
    latest = con.execute(
        "SELECT e.election_id FROM contests c JOIN elections e USING (election_id)"
        " WHERE e.election_type = 'general' AND lower(c.name_display) LIKE ?"
        " ORDER BY e.election_date DESC LIMIT 1",
        [f"%{_CONGRESS}%"],
    ).fetchone()
    if latest is None:
        return []
    rows = con.execute(
        "SELECT c.contest_id, c.name_display, sum(r.votes * g.split_share)"
        " FROM geo_contributions g JOIN precinct_results r ON r.election_id = g.election_id"
        " AND r.precinct_name = g.precinct_name JOIN contests c ON c.contest_id = r.contest_id"
        " JOIN choices ch ON ch.choice_id = r.choice_id WHERE g.election_id = ?"
        " AND g.geography = 'council_district' AND g.feature_id = ?"
        " AND lower(c.name_display) LIKE ? AND NOT list_contains(?, ch.choice_kind) GROUP BY 1, 2",
        [latest[0], district_id, f"%{_CONGRESS}%", sorted(NON_VOTE_KINDS)],
    ).fetchall()
    shares: dict[str, float] = {}
    contest_of: dict[str, tuple[str, str]] = {}
    for contest_id, name, votes in rows:
        m = re.search(r"(\d+)(?:st|nd|rd|th)\b", name)
        key = str(int(m.group(1))) if m else name
        shares[key] = shares.get(key, 0.0) + float(votes or 0)
        contest_of.setdefault(key, (contest_id, name))

    def describe(key: str) -> tuple[str, dict[str, Any]]:
        contest_id, name = contest_of[key]
        label = f"{_ordinal(int(key))} Congressional District" if key.isdigit() else name
        return label, _winner(con, contest_id)

    return _build(shares, "allocated_votes", describe)


def district_representatives(con: duckdb.DuckDBPyConnection, district_id: str) -> dict[str, Any]:
    """Representatives for one Columbus council district (`feature_id`), latest results.

    Election-date assumption: each office uses its most recent election in the store; overlaps
    use the newest parcel file, else the latest boundary sets. Shares are fractions (0 to 1).
    """
    return {
        "incumbent": _incumbent(con, district_id),
        "county_legislators": _county_legislators(con),
        "state_house": _state_districts(con, "state_house", district_id),
        "state_senate": _state_districts(con, "state_senate", district_id),
        "us_house": _us_house(con, district_id),
        "notes": [NOTE],
    }
