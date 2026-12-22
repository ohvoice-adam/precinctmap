"""Assemble the full council district dossier (`DistrictDossier`) from the section builders.

Read-only. This module only chooses contests, calls the section builders and gathers the source
files behind every number; it computes no results itself. Election dates are ISO strings.
"""

from typing import Any

import duckdb

from precinctmap.dossier.context import district_precincts, district_summary, list_council_districts
from precinctmap.dossier.demographics import district_demographics, district_housing
from precinctmap.dossier.elections import (
    available_contests_for_district,
    contest_breakdown,
    default_dossier_contests,
)
from precinctmap.dossier.representatives import district_representatives
from precinctmap.dossier.subareas import build_subareas
from precinctmap.dossier.turnout import turnout_history
from precinctmap.serve.results import NotFoundError

_HEADER, _REPS, _DEMOGRAPHICS = "header", "representatives", "demographics"
_HOUSING, _VOTERS = "housing", "voters"


def _field(key: str, section: str, label: str, reason: str) -> dict[str, str]:
    return {"key": key, "section": section, "label": label, "reason": reason}


MANUAL_FIELDS: list[dict[str, str]] = [
    _field("prepared_by", _HEADER, "Prepared by", "Who compiled the dossier is not in any data."),
    _field(
        "incumbent_status",
        _REPS,
        "Incumbent status",
        "Whether the incumbent is running again is not in the results files.",
    ),
    _field(
        "term_limit_year",
        _REPS,
        "Term limit year",
        "Term limits come from the city charter, not from a loaded table.",
    ),
    _field(
        "female_share",
        _DEMOGRAPHICS,
        "Female share of population",
        "Sex is not among the loaded ACS tables.",
    ),
    _field(
        "vacant_units_share",
        _HOUSING,
        "Vacant housing units",
        "Vacancy is not in the loaded auditor parcel or ACS tables.",
    ),
    _field(
        "affordable_housing",
        _HOUSING,
        "Affordable housing",
        "Subsidized and affordable units are not in the loaded tables.",
    ),
    _field(
        "party_registration",
        _VOTERS,
        "Party registration",
        "Ohio voters do not register by party; the voter file is not read for it.",
    ),
    _field(
        "state_totals",
        _VOTERS,
        "Statewide contest totals",
        "Only Franklin County results are loaded, so statewide totals must be entered by hand.",
    ),
]


def dossier_catalog(con: duckdb.DuckDBPyConnection) -> dict[str, Any]:
    """Districts plus data vintages for the picker (`DossierCatalog`)."""
    census = con.execute(
        "SELECT label FROM census_releases ORDER BY year_end DESC LIMIT 1"
    ).fetchone()
    parcels = con.execute("SELECT as_of FROM parcel_files WHERE status = 'active'").fetchone()
    count = con.execute("SELECT count(*) FROM elections").fetchone()
    return {
        "districts": list_council_districts(con),
        "census_label": None if census is None else str(census[0]),
        "parcel_as_of": None if parcels is None else parcels[0].isoformat(),
        "election_count": 0 if count is None else int(count[0]),
    }


def _resolve_contests(
    con: duckdb.DuckDBPyConnection, district_id: str, contest_ids: list[str] | None
) -> list[tuple[str, str, str | None]]:
    """`(election_id, contest_id, slot_label)` for the request, defaults when none is named."""
    if not contest_ids:
        return default_dossier_contests(con, district_id)
    wanted = list(dict.fromkeys(contest_ids))
    marks = ", ".join("?" for _ in wanted)
    rows = con.execute(
        f"SELECT contest_id, election_id FROM contests WHERE contest_id IN ({marks})", wanted
    ).fetchall()
    known = {str(c): str(e) for c, e in rows}
    missing = [c for c in wanted if c not in known]
    if missing:
        raise NotFoundError(f"unknown contest {missing[0]!r}")
    return [(known[c], c, None) for c in wanted]


def _election_files(
    selected: list[dict[str, Any]],
    turnout: dict[str, Any],
    reps: dict[str, Any],
) -> dict[str, str]:
    """Result file name -> election label for every file the dossier's numbers come from."""
    names = {c["source_file"]: c["election_label"] for c in selected}
    for e in turnout["elections"]:
        names.setdefault(e["source_file"], e["label"])
    winners = [reps["incumbent"], *reps["county_legislators"]]
    for key in ("state_house", "state_senate", "us_house"):
        winners.extend(reps[key])
    for w in winners:
        if w and w.get("source_file"):
            names.setdefault(w["source_file"], w["election_label"])
    return {k: v for k, v in names.items() if k}


def _sha_lookup(
    con: duckdb.DuckDBPyConnection, selected: list[dict[str, Any]], files: dict[str, str]
) -> dict[str, str]:
    """File name -> sha256: known from the contests, the rest from active `source_files`."""
    shas = {c["source_file"]: c["source_sha256"] for c in selected}
    missing = [f for f in files if f not in shas]
    if missing:
        marks = ", ".join("?" for _ in missing)
        rows = con.execute(
            f"SELECT filename, sha256 FROM source_files WHERE status = 'active'"
            f" AND filename IN ({marks})",
            missing,
        ).fetchall()
        shas.update({str(f): str(s) for f, s in rows})
    return shas


def _sources(
    con: duckdb.DuckDBPyConnection,
    demographics: dict[str, Any],
    selected: list[dict[str, Any]],
    turnout: dict[str, Any],
    reps: dict[str, Any],
) -> list[dict[str, Any]]:
    """Deduplicated sources: census release, active parcel file, then election result files."""
    out: list[dict[str, Any]] = []
    if demographics["available"]:
        label = f"Demographics: {demographics['release_label']}"
        out.append(
            {
                "category": "census",
                "label": label,
                "filename": demographics["source_file"],
                "sha256": None,
            }
        )
    parcel = con.execute(
        "SELECT filename, file_id, as_of FROM parcel_files WHERE status = 'active'"
    ).fetchone()
    if parcel is not None:
        label = f"Housing: auditor parcel file as of {parcel[2].isoformat()}"
        out.append(
            {"category": "parcels", "label": label, "filename": parcel[0], "sha256": parcel[1]}
        )
    files = _election_files(selected, turnout, reps)
    shas = _sha_lookup(con, selected, files)
    seen: set[tuple[str, str | None]] = set()
    for filename, election in files.items():
        key = (filename, shas.get(filename))
        if key not in seen:
            seen.add(key)
            label = f"Election results: {election}"
            out.append(
                {"category": "results", "label": label, "filename": filename, "sha256": key[1]}
            )
    return out


def build_dossier(
    con: duckdb.DuckDBPyConnection, district_id: str, contest_ids: list[str] | None = None
) -> dict[str, Any]:
    """The whole dossier for council district `district_id` (`DistrictDossier`).

    `contest_ids` picks the contests to break down; None or empty uses the standard set.
    Raises NotFoundError for an unknown district or contest. Contests use the council and
    precinct sets each election was built on; the other sections use the latest data loaded
    (newest ACS release, active parcel file, most recent winners).
    """
    district = district_summary(con, district_id)
    chosen = _resolve_contests(con, district_id, contest_ids)
    selected = [contest_breakdown(con, district_id, e, c, s) for e, c, s in chosen]
    demographics = district_demographics(con, district_id)
    representatives = district_representatives(con, district_id)
    turnout = turnout_history(con, district_id)
    precincts = district_precincts(con, district_id)
    return {
        "district": district,
        "demographics": demographics,
        "housing": district_housing(con, district_id),
        "representatives": representatives,
        "turnout": turnout,
        "selected_contests": selected,
        "available_contests": available_contests_for_district(
            con, district_id, {c for _, c, _ in chosen}
        ),
        "subareas": build_subareas(con, district_id, precincts, selected, turnout),
        "manual_fields": MANUAL_FIELDS,
        "sources": _sources(con, demographics, selected, turnout, representatives),
    }
