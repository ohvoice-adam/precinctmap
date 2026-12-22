"""Shared lookups for the council district dossier: boundary sets, precincts, wards.

All queries are read-only. Precinct and council sets default to the latest boundary set (open
validity window first, then the newest `valid_from`); callers pass explicit set ids to pin an
election date.
"""

from typing import Any

import duckdb

from precinctmap.serve.results import NotFoundError


def safe_pct(part: float | None, whole: float | None, digits: int = 4) -> float | None:
    """`part / whole` rounded to `digits`, or None when either is missing or `whole` is zero."""
    if part is None or whole is None or whole == 0:
        return None
    return round(part / whole, digits)


def round_val(val: float | None, digits: int = 2) -> float | None:
    """`val` as a float rounded to `digits`, or None."""
    return None if val is None else round(float(val), digits)


def latest_boundary_set(con: duckdb.DuckDBPyConnection, geography: str) -> str | None:
    """Id of the current boundary set for `geography` (open-ended first, then newest), or None."""
    row = con.execute(
        "SELECT boundary_set_id FROM boundary_sets WHERE geography = ?"
        " ORDER BY valid_to IS NULL DESC, valid_from DESC LIMIT 1",
        [geography],
    ).fetchone()
    return None if row is None else str(row[0])


def precinct_ward_map(
    con: duckdb.DuckDBPyConnection, precinct_set_id: str
) -> dict[str, tuple[str, str, int]]:
    """Precinct name -> (ward feature_id, ward name, precincts in that ward).

    Uses the ward set derived from `precinct_set_id`; every precinct nests in one ward.
    Returns {} when that precinct set has no ward set.
    """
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


def district_precincts(
    con: duckdb.DuckDBPyConnection,
    district_id: str,
    precinct_set_id: str | None = None,
    council_set_id: str | None = None,
) -> list[dict[str, Any]]:
    """Precincts that contribute to one council district, sorted by name.

    Each row carries the crosswalk's split share, method and weight basis, plus the precinct's
    ward (None when the precinct set has no ward set). Sets default to the latest ones.
    """
    precinct_set_id = precinct_set_id or latest_boundary_set(con, "precinct")
    council_set_id = council_set_id or latest_boundary_set(con, "council_district")
    if precinct_set_id is None or council_set_id is None:
        return []
    rows = con.execute(
        "SELECT precinct_name, split_share, method, weight_basis, pop_share, area_share"
        " FROM precinct_crosswalk WHERE precinct_set_id = ? AND target_set_id = ?"
        " AND feature_id = ? ORDER BY precinct_name",
        [precinct_set_id, council_set_id, district_id],
    ).fetchall()
    wards = precinct_ward_map(con, precinct_set_id)
    out: list[dict[str, Any]] = []
    for name, split, method, basis, pop, area in rows:
        ward_id, ward_name, ward_total = wards.get(str(name), (None, None, None))
        out.append(
            {
                "precinct": str(name),
                "split_share": round(float(split), 4),
                "method": str(method),
                "weight_basis": str(basis),
                "pop_share": None if pop is None else float(pop),
                "area_share": float(area),
                "ward_id": ward_id,
                "ward_name": ward_name,
                "ward_total_precincts": ward_total,
            }
        )
    return out


def _order(feature_id: str) -> tuple[int, int, str]:
    """Numeric ids first by value, then anything else lexicographically."""
    return (0, int(feature_id), feature_id) if feature_id.isdigit() else (1, 0, feature_id)


def _precinct_counts(
    con: duckdb.DuckDBPyConnection, precinct_set_id: str | None, council_set_id: str
) -> dict[str, tuple[int, int, int, int]]:
    """District -> (precincts, exact, split, wards) from the precinct -> council crosswalk."""
    if precinct_set_id is None:
        return {}
    rows = con.execute(
        "SELECT feature_id, precinct_name, method FROM precinct_crosswalk"
        " WHERE precinct_set_id = ? AND target_set_id = ?",
        [precinct_set_id, council_set_id],
    ).fetchall()
    wards = precinct_ward_map(con, precinct_set_id)
    seen: dict[str, dict[str, str]] = {}
    ward_ids: dict[str, set[str]] = {}
    for fid, precinct, method in rows:
        seen.setdefault(str(fid), {})[str(precinct)] = str(method)
        if str(precinct) in wards:
            ward_ids.setdefault(str(fid), set()).add(wards[str(precinct)][0])
    return {
        fid: (
            len(methods),
            sum(m == "exact" for m in methods.values()),
            sum(m != "exact" for m in methods.values()),
            len(ward_ids.get(fid, ())),
        )
        for fid, methods in seen.items()
    }


def list_council_districts(con: duckdb.DuckDBPyConnection) -> list[dict[str, Any]]:
    """Every district of the latest council set, in numeric order (`DossierDistrictSummary`).

    Land area is each district's own polygon minus water (`area_land`); `exact_precincts` nest
    in the district, `split_precincts` are allocated. [] when no council set is loaded.
    """
    council_set = latest_boundary_set(con, "council_district")
    if council_set is None:
        return []
    features = con.execute(
        "SELECT f.feature_id, f.name, l.land_sqmi FROM features f LEFT JOIN area_land l"
        " ON l.boundary_set_id = f.boundary_set_id AND l.feature_id = f.feature_id"
        " WHERE f.boundary_set_id = ?",
        [council_set],
    ).fetchall()
    counts = _precinct_counts(con, latest_boundary_set(con, "precinct"), council_set)
    out: list[dict[str, Any]] = []
    for fid, name, land in sorted(features, key=lambda r: _order(str(r[0]))):
        total, exact, split, wards = counts.get(str(fid), (0, 0, 0, 0))
        out.append(
            {
                "feature_id": str(fid),
                "name": str(name),
                "boundary_set_id": council_set,
                "land_sqmi": round_val(land, 3),
                "precinct_count": total,
                "exact_precincts": exact,
                "split_precincts": split,
                "ward_count": wards,
            }
        )
    return out


def district_summary(con: duckdb.DuckDBPyConnection, district_id: str) -> dict[str, Any]:
    """One `DossierDistrictSummary`; NotFoundError when there is no such council district."""
    if latest_boundary_set(con, "council_district") is None:
        raise NotFoundError("no council district boundary set is loaded")
    for district in list_council_districts(con):
        if district["feature_id"] == district_id:
            return district
    raise NotFoundError(f"unknown council district {district_id!r}")
