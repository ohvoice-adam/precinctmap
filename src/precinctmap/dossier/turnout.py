"""Turnout history for one Columbus council district, plus the lookups the dossier shares.

Read-only. District figures come from `geo_turnout` (weighted like votes), county figures from
`precinct_turnout` party `ALL` (Franklin County only), the precinct trace from
`geo_contributions`. Shares are fractions rounded to 4 places; counts are rounded to 2.
`precinct_set_for` and `ward_map` pick the precinct set an election was built on and its derived
ward set, so a precinct's ward is always the one from that election's own boundaries.
"""

from typing import Any

import duckdb

from precinctmap.serve.turnout import PARTY_LABELS

Wards = dict[str, tuple[str, str, int]]


def safe_pct(part: float | None, whole: float | None, digits: int = 4) -> float | None:
    """`part / whole` as a fraction rounded to `digits`, or None when `whole` is 0 or missing."""
    if part is None or whole is None or whole == 0:
        return None
    return round(part / whole, digits)


def precinct_set_for(con: duckdb.DuckDBPyConnection, election_id: str) -> str | None:
    """Precinct boundary set an election's results were built on (else the set valid then)."""
    row = con.execute(
        "SELECT boundary_set_id FROM geo_results WHERE election_id = ? AND geography = 'precinct'"
        " LIMIT 1",
        [election_id],
    ).fetchone()
    if row is None:
        row = con.execute(
            "SELECT b.boundary_set_id FROM boundary_sets b, elections e WHERE e.election_id = ?"
            " AND b.geography = 'precinct' AND b.valid_from <= e.election_date"
            " AND (b.valid_to IS NULL OR b.valid_to > e.election_date)"
            " ORDER BY b.valid_from DESC LIMIT 1",
            [election_id],
        ).fetchone()
    return None if row is None else str(row[0])


def ward_map(con: duckdb.DuckDBPyConnection, precinct_set_id: str | None) -> Wards:
    """Precinct name -> (ward feature_id, ward name, precincts in that ward).

    From the ward set derived from `precinct_set_id` and the precinct crosswalk (wards always
    nest); {} when there is no precinct set or no ward set.
    """
    if precinct_set_id is None:
        return {}
    ward = con.execute(
        "SELECT boundary_set_id FROM boundary_sets WHERE geography = 'ward' AND derived_from = ?"
        " ORDER BY valid_from DESC LIMIT 1",
        [precinct_set_id],
    ).fetchone()
    if ward is None:
        return {}
    rows = con.execute(
        "SELECT x.precinct_name, x.feature_id, f.name,"
        " count(*) OVER (PARTITION BY x.feature_id) FROM precinct_crosswalk x"
        " JOIN features f ON f.boundary_set_id = x.target_set_id AND f.feature_id = x.feature_id"
        " WHERE x.precinct_set_id = ? AND x.target_set_id = ?",
        [precinct_set_id, str(ward[0])],
    ).fetchall()
    return {str(p): (str(w), str(n), int(c)) for p, w, n, c in rows}


def summary(by_choice: dict[str, float], ids: list[str]) -> dict[str, Any]:
    counts = [float(by_choice.get(i, 0.0)) for i in ids]
    total = sum(counts)
    return {
        "counts": [round(c, 2) for c in counts],
        "shares": [safe_pct(c, total) for c in counts],
        "total": round(total, 2),
    }


def county_summary(
    con: duckdb.DuckDBPyConnection, election_id: str, contest_id: str, ids: list[str]
) -> dict[str, Any]:
    """Franklin County precinct totals; other counties' parts of joint contests are only named."""
    votes = con.execute(
        "SELECT choice_id, sum(votes) FROM precinct_results WHERE election_id = ?"
        " AND contest_id = ? GROUP BY choice_id",
        [election_id, contest_id],
    ).fetchall()
    others = con.execute(
        "SELECT DISTINCT county_name FROM out_of_county_results WHERE election_id = ?"
        " AND contest_id = ? ORDER BY county_name",
        [election_id, contest_id],
    ).fetchall()
    return {
        **summary({str(c): float(v) for c, v in votes}, ids),
        "district_share_of_county": None,
        "other_counties": [str(o) for (o,) in others],
    }


def ward_rows(
    precincts: list[dict[str, Any]], wards: Wards, district: list[float]
) -> list[dict[str, Any]]:
    """Wards summed from the precinct rows' unrounded allocated votes (raw x split_share), so
    they add back to the district's counts `district`; precincts without a ward are skipped."""
    groups: dict[str, list[dict[str, Any]]] = {}
    for p in precincts:
        if p["ward_id"] is not None:
            groups.setdefault(p["ward_id"], []).append(p)
    out = []
    for ward_id in sorted(groups):
        members = groups[ward_id]
        votes = [
            sum(m["raw_votes"][i] * m["split_share"] for m in members) for i in range(len(district))
        ]
        total = sum(votes)
        whole = wards[members[0]["precinct"]][2]
        out.append(
            {
                "ward_id": ward_id,
                "ward_name": members[0]["ward_name"],
                "precincts_in_district": len(members),
                "total_precincts_in_ward": whole,
                "partial_in_district": len(members) < whole,
                "votes": [round(v, 2) for v in votes],
                "shares": [safe_pct(v, total) for v in votes],
                "total": round(total, 2),
                "candidate_district_shares": [
                    safe_pct(v, d) for v, d in zip(votes, district, strict=True)
                ],
                "total_district_share": safe_pct(total, sum(district)),
            }
        )
    return out


def _r(value: float | None, digits: int = 2) -> float | None:
    return None if value is None else round(float(value), digits)


def _by_election(
    con: duckdb.DuckDBPyConnection, sql: str, params: list[str]
) -> dict[str, list[tuple[Any, ...]]]:
    out: dict[str, list[tuple[Any, ...]]] = {}
    for row in con.execute(sql, params).fetchall():
        out.setdefault(str(row[0]), []).append(tuple(row[1:]))
    return out


def _methods(con: duckdb.DuckDBPyConnection, district_id: str) -> dict[str, str]:
    """Per election: 'exact', 'allocated' or 'mixed' from the district's contributing precincts."""
    rows = con.execute(
        "SELECT election_id, count(*) FILTER (WHERE method = 'exact'),"
        " count(*) FILTER (WHERE method <> 'exact') FROM geo_contributions"
        " WHERE geography = 'council_district' AND feature_id = ? GROUP BY election_id",
        [district_id],
    ).fetchall()
    return {str(e): "mixed" if x and a else ("exact" if x else "allocated") for e, x, a in rows}


def _party_rows(
    parties: list[tuple[Any, ...]], registered: float | None, ballots: float | None
) -> list[dict[str, Any]]:
    order = list(PARTY_LABELS)
    ranked = sorted(parties, key=lambda p: (order.index(p[0]) if p[0] in order else 99, p[0]))
    return [
        {
            "party": str(p),
            "label": PARTY_LABELS.get(str(p), f"{p} ballots"),
            "ballots": _r(b),
            "of_registered": safe_pct(b, registered),
            "of_ballots": safe_pct(b, ballots),
        }
        for p, b in ranked
    ]


def _latest_precincts(
    con: duckdb.DuckDBPyConnection, district_id: str, election_id: str
) -> list[dict[str, Any]]:
    wards = ward_map(con, precinct_set_for(con, election_id))
    rows = con.execute(
        "SELECT g.precinct_name, g.split_share, g.method, g.weight_basis, t.registered,"
        " t.ballots_cast FROM geo_contributions g LEFT JOIN precinct_turnout t"
        " ON t.election_id = g.election_id AND t.precinct_name = g.precinct_name"
        " AND t.party = 'ALL' WHERE g.election_id = ? AND g.geography = 'council_district'"
        " AND g.feature_id = ? ORDER BY g.precinct_name",
        [election_id, district_id],
    ).fetchall()
    out = []
    for name, split, method, basis, reg, bal in rows:
        ward = wards.get(str(name))
        out.append(
            {
                "precinct": str(name),
                "ward_id": ward[0] if ward else None,
                "ward_name": ward[1] if ward else None,
                "split_share": round(float(split), 4),
                "method": str(method),
                "weight_basis": str(basis),
                "registered": reg,
                "ballots_cast": bal,
                "turnout": safe_pct(bal, reg),
                "allocated_registered": None if reg is None else round(reg * split, 2),
                "allocated_ballots": None if bal is None else round(bal * split, 2),
            }
        )
    return out


def _election_row(
    row: tuple[Any, ...],
    county: dict[str, tuple[Any, Any]],
    parties: dict[str, list[tuple[Any, ...]]],
    methods: dict[str, str],
) -> dict[str, Any]:
    eid, label, day, kind, certified, reg, bal, retro, source = row
    c_reg, c_bal = county.get(eid, (None, None))
    return {
        "election_id": str(eid),
        "label": label,
        "election_date": day.isoformat(),
        "election_type": kind,
        "certified": bool(certified),
        "registered": _r(reg),
        "ballots_cast": _r(bal),
        "turnout": safe_pct(bal, reg),
        "county_registered": c_reg,
        "county_ballots_cast": c_bal,
        "county_turnout": safe_pct(c_bal, c_reg),
        "district_share_of_county_ballots": safe_pct(bal, c_bal),
        "retroactive": bool(retro),
        "method": methods.get(str(eid)),
        "source_file": source or "",
        "parties": _party_rows(parties.get(str(eid), []), reg, bal),
    }


def turnout_history(con: duckdb.DuckDBPyConnection, district_id: str) -> dict[str, Any]:
    """Turnout in every election with council-district turnout, newest first.

    Each row has the district's registered voters and ballots (allocated where precincts split),
    Franklin County's, the district's share of county ballots, whether the council map is applied
    retroactively, how the district was built, the source file and party ballots. The newest
    election also gets its per-precinct trace in `latest_precincts`.
    """
    rows = con.execute(
        "SELECT e.election_id, e.label, e.election_date, e.election_type, e.certified,"
        " t.registered, t.ballots_cast,"
        " e.election_date < coalesce(b.native_from, DATE '0001-01-01'),"
        " (SELECT any_value(f.filename) FROM precinct_turnout p JOIN source_files f"
        "  ON f.file_id = p.file_id WHERE p.election_id = e.election_id AND p.party = 'ALL')"
        " FROM geo_turnout t JOIN elections e USING (election_id)"
        " JOIN boundary_sets b ON b.boundary_set_id = t.boundary_set_id"
        " WHERE t.geography = 'council_district' AND t.feature_id = ? AND t.party = 'ALL'"
        " ORDER BY e.election_date DESC",
        [district_id],
    ).fetchall()
    county = {
        str(e): (r, b)
        for e, r, b in con.execute(
            "SELECT election_id, sum(registered), sum(ballots_cast) FROM precinct_turnout"
            " WHERE party = 'ALL' GROUP BY election_id"
        ).fetchall()
    }
    parties = _by_election(
        con,
        "SELECT election_id, party, ballots_cast FROM geo_turnout WHERE geography ="
        " 'council_district' AND feature_id = ? AND party <> 'ALL' AND ballots_cast IS NOT NULL",
        [district_id],
    )
    methods = _methods(con, district_id)
    elections = [_election_row(r, county, parties, methods) for r in rows]
    latest = elections[0] if elections else None
    return {
        "latest_election_id": latest["election_id"] if latest else None,
        "latest_election_label": latest["label"] if latest else None,
        "latest_registered": latest["registered"] if latest else None,
        "elections": elections,
        "latest_precincts": (
            _latest_precincts(con, district_id, latest["election_id"]) if latest else []
        ),
    }
