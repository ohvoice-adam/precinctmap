"""Council district demographics and housing for the dossier (ACS estimates, auditor parcels).

Read-only. Census values come from `census_stats`, parcel values from `parcel_stats` and the
parcel table's aggregate unit counts for the active parcel file. No owner or voter data is read.
"""

from typing import Any

import duckdb

from precinctmap.census.tables import BY_ID, MEASURES, Measure, level_of
from precinctmap.dossier.context import round_val, safe_pct
from precinctmap.parcels.areas import assigned_sql
from precinctmap.parcels.voters import REGISTRATION_NOTE, VOTER_IDS
from precinctmap.serve.census import ACS_NOTE, COUNCIL_NOTE, RELIABILITY, TRACT_NOTE
from precinctmap.serve.labels import NOT_IN_COLUMBUS
from precinctmap.serve.property import (
    CATALOG,
    LOOKUP,
    RENTAL,
    UNIVERSE,
    _active,
    _grades,
    _registration,
)

COUNCIL = "council_district"
VACANCY_NOTE = (
    "Vacant housing units are not in the loaded auditor parcel or ACS tables, so a vacancy share"
    " is not available."
)
STRUCTURE_NOTE = (
    "Unit structure: single-unit is a residential parcel other than land use 520/530 or an"
    " apartment building; two- and three-family are land use 520/530; apartments are buildings"
    " classed commercial (land use 401-403). Unit counts are estimates."
)
_STRUCTURE_SQL = (
    "SELECT a.feature_id,"
    " sum(p.units_estimate) FILTER (WHERE NOT coalesce(p.apartment, FALSE)"
    " AND coalesce(p.landuse, '') NOT IN ('520', '530')),"
    " sum(p.units_estimate) FILTER (WHERE NOT coalesce(p.apartment, FALSE)"
    " AND p.landuse IN ('520', '530')),"
    " sum(p.units_estimate) FILTER (WHERE coalesce(p.apartment, FALSE)),"
    " sum(p.units_estimate)"
    " FROM parcels p JOIN ({assigned}) a USING (file_id, pid)"
    " WHERE p.file_id = ? AND p.residential AND a.feature_id IN ({marks}) GROUP BY 1"
)


def _value(v: float | None, kind: str) -> float | None:
    return round_val(v, 4 if kind == "share" else 1)


def _census_metric(m: Measure, value: Any, moe: Any, base: Any, reliable: Any) -> dict[str, Any]:
    return {
        "metric": m.metric,
        "label": m.label,
        "kind": m.kind,
        "universe": m.universe,
        "value": _value(value, m.kind),
        "moe": _value(moe, m.kind),
        "n": round(base or 0),
        "reliable": bool(reliable),
    }


def _with_owner_occupied(metrics: dict[str, dict[str, Any]]) -> None:
    """Add owner-occupied households as the complement of renter households (same MOE and n)."""
    r = metrics.get("renter_share")
    if r is None:
        return
    metrics["owner_occupied_share"] = {
        **r,
        "metric": "owner_occupied_share",
        "label": "Owner-occupied households",
        "kind": "share",
        "universe": "households",
        "value": None if r["value"] is None else round(1.0 - r["value"], 4),
    }


def _latest_release(con: duckdb.DuckDBPyConnection) -> tuple[str, str, Any] | None:
    row = con.execute(
        "SELECT release_id, label, as_of FROM census_releases ORDER BY year_end DESC LIMIT 1"
    ).fetchone()
    return None if row is None else (str(row[0]), str(row[1]), row[2])


def _census_source(con: duckdb.DuckDBPyConnection, release: str, label: str) -> str:
    files = con.execute(
        "SELECT table_id, filename, sha256 FROM census_files WHERE release_id = ?"
        " ORDER BY table_id",
        [release],
    ).fetchall()
    return f"{label} summary file: " + ", ".join(f"{t} ({f}, sha256 {s[:12]})" for t, f, s in files)


def district_demographics(con: duckdb.DuckDBPyConnection, district_id: str) -> dict[str, Any]:
    """ACS demographics for one council district (`DossierDemographics`).

    Latest release only; values are Columbus-precinct blocks inside the district (2020 blocks,
    block-group estimates split by population or housing units). `available` is False when no
    release is loaded or the district has no statistics.
    """
    empty: dict[str, Any] = {
        "available": False,
        "release_label": None,
        "as_of": None,
        "source_file": None,
        "metrics": {},
        "notes": [],
    }
    release = _latest_release(con)
    if release is None:
        return empty
    release_id, label, as_of = release
    rows = {
        r[0]: r[1:]
        for r in con.execute(
            "SELECT metric, value, moe, base, reliable FROM census_stats"
            " WHERE release_id = ? AND geography = ? AND feature_id = ?",
            [release_id, COUNCIL, district_id],
        ).fetchall()
    }
    metrics = {m.metric: _census_metric(m, *rows[m.metric]) for m in MEASURES if m.metric in rows}
    if not metrics:
        return empty | {"release_label": label, "as_of": as_of.isoformat()}
    _with_owner_occupied(metrics)
    notes = [ACS_NOTE, RELIABILITY, NOT_IN_COLUMBUS, COUNCIL_NOTE]
    if any(level_of(BY_ID[k].table) == "tract" for k in metrics if k in BY_ID):
        notes.insert(2, TRACT_NOTE)
    return {
        "available": True,
        "release_label": label,
        "as_of": as_of.isoformat(),
        "source_file": _census_source(con, release_id, label),
        "metrics": metrics,
        "notes": notes,
    }


def _parcel_metrics(
    con: duckdb.DuckDBPyConnection, file_id: str, district_id: str
) -> dict[str, dict[str, Any]]:
    rows = {
        r[0]: (r[1], r[2])
        for r in con.execute(
            "SELECT metric, value, n FROM parcel_stats"
            " WHERE file_id = ? AND geography = ? AND feature_id = ?",
            [file_id, COUNCIL, district_id],
        ).fetchall()
    }
    return {
        m.metric: {
            "metric": m.metric,
            "label": m.label,
            "kind": m.kind,
            "universe": getattr(m, "universe", None),
            "value": round_val(rows[m.metric][0], 4),
            "n": int(rows[m.metric][1]),
        }
        for m in CATALOG
        if m.metric in rows
    }


def _structure(
    con: duckdb.DuckDBPyConnection, file_id: str, geography: str, feature_ids: list[str]
) -> dict[str, dict[str, float | None]]:
    """Per area: estimated housing units by structure type and their shares of all units."""
    sql = _STRUCTURE_SQL.format(
        assigned=assigned_sql(geography), marks=", ".join("?" for _ in feature_ids)
    )
    out: dict[str, dict[str, float | None]] = {}
    for fid, single, two3, apt, total in con.execute(sql, [file_id, *feature_ids]).fetchall():
        multi = (two3 or 0.0) + (apt or 0.0)
        out[str(fid)] = {
            "total_units": round_val(total, 1),
            "single_units": round_val(single or 0.0, 1),
            "two_three_family_units": round_val(two3 or 0.0, 1),
            "apartment_units": round_val(apt or 0.0, 1),
            "multi_units": round_val(multi, 1),
            "single_unit_share": safe_pct(single or 0.0, total),
            "multi_unit_share": safe_pct(multi, total),
        }
    return out


def district_housing(con: duckdb.DuckDBPyConnection, district_id: str) -> dict[str, Any]:
    """Housing and property statistics for one council district (`DossierHousing`).

    From the active auditor parcel file; units are estimates (apartments per census block).
    `vacant_units_share` is always None: vacancy is not in the loaded tables.
    """
    active = _active(con)
    if active is None:
        return {
            "available": False,
            "as_of": None,
            "source_file": None,
            "registration_election": None,
            "vacant_units_share": None,
            "metrics": {},
            "grades": [],
            "notes": [],
        }
    file_id, filename, as_of = active
    metrics = _parcel_metrics(con, file_id, district_id)
    election = _registration(con, file_id)
    units = _structure(con, file_id, COUNCIL, [district_id]).get(district_id, {})
    notes = [UNIVERSE, RENTAL, STRUCTURE_NOTE, VACANCY_NOTE, NOT_IN_COLUMBUS]
    if election and any(k in VOTER_IDS for k in metrics):
        notes.append(f"{REGISTRATION_NOTE} Election used: {election}.")
    return {
        "available": bool(metrics or units),
        "as_of": as_of.isoformat(),
        "source_file": filename,
        "registration_election": election,
        **{
            k: units.get(k)
            for k in (
                "total_units",
                "single_units",
                "single_unit_share",
                "two_three_family_units",
                "apartment_units",
                "multi_units",
                "multi_unit_share",
            )
        },
        "vacant_units_share": None,
        "metrics": metrics,
        "grades": [
            {"grade": g, "parcels": int(n)} for g, n in _grades(con, file_id, COUNCIL, district_id)
        ],
        "notes": notes,
    }


def batch_area_demographics(
    con: duckdb.DuckDBPyConnection, geography: str, feature_ids: list[str]
) -> dict[str, dict[str, float | None]]:
    """Latest-release census values for many areas in one query: feature_id -> metric -> value.

    Includes the derived `owner_occupied_share`. {} for no ids or no release.
    """
    release = _latest_release(con) if feature_ids else None
    if release is None:
        return {}
    marks = ", ".join("?" for _ in feature_ids)
    rows = con.execute(
        "SELECT feature_id, metric, value FROM census_stats"
        f" WHERE release_id = ? AND geography = ? AND feature_id IN ({marks})",
        [release[0], geography, *feature_ids],
    ).fetchall()
    out: dict[str, dict[str, float | None]] = {}
    for fid, metric, value in rows:
        kind = BY_ID[metric].kind if metric in BY_ID else "count"
        out.setdefault(str(fid), {})[str(metric)] = _value(value, kind)
    for values in out.values():
        renter = values.get("renter_share")
        if "renter_share" in values:
            values["owner_occupied_share"] = None if renter is None else round(1.0 - renter, 4)
    return out


def batch_area_housing(
    con: duckdb.DuckDBPyConnection, geography: str, feature_ids: list[str]
) -> dict[str, dict[str, float | None]]:
    """Active-file parcel statistics and unit structure for many areas: feature_id -> metric.

    Every `parcel_stats` metric plus single/two-three-family/apartment/multi units and shares.
    {} for no ids or no active parcel file.
    """
    active = _active(con) if feature_ids else None
    if active is None:
        return {}
    file_id = active[0]
    marks = ", ".join("?" for _ in feature_ids)
    rows = con.execute(
        "SELECT feature_id, metric, value FROM parcel_stats"
        f" WHERE file_id = ? AND geography = ? AND feature_id IN ({marks})",
        [file_id, geography, *feature_ids],
    ).fetchall()
    out: dict[str, dict[str, float | None]] = {}
    for fid, metric, value in rows:
        if metric in LOOKUP:
            out.setdefault(str(fid), {})[str(metric)] = round_val(value, 4)
    for fid, units in _structure(con, file_id, geography, feature_ids).items():
        out.setdefault(fid, {}).update(units)
    return out
