"""Ward and precinct subareas of one council district for the dossier.

Read-only. Demographics and housing come from two batched queries per geography
(`batch_area_demographics`, `batch_area_housing`), turnout from one batched query per source
(`geo_turnout` for wards, `precinct_turnout` for precincts), and contest figures from the rows
`contest_breakdown` already built, so the number of queries does not grow with the subarea count.
A ward's or precinct's turnout is its whole-area figure; the district share is measured against
the district's ballots in the same election. Shares are fractions rounded to 4 places.
"""

from collections.abc import Callable
from typing import Any

import duckdb

from precinctmap.dossier.context import round_val, safe_pct
from precinctmap.dossier.demographics import batch_area_demographics, batch_area_housing

_PRECINCT_SQL = (
    "SELECT precinct_name, election_id, registered, ballots_cast FROM precinct_turnout"
    " WHERE party = 'ALL' AND precinct_name IN ({a}) AND election_id IN ({b})"
)


def _turnout_entry(
    e: dict[str, Any], reg: float | None, bal: float | None, eff: float | None
) -> dict[str, Any]:
    return {
        "election_id": e["election_id"],
        "label": e["label"],
        "election_date": e["election_date"],
        "election_type": e["election_type"],
        "registered": round_val(reg),
        "ballots_cast": round_val(bal),
        "turnout": safe_pct(bal, reg),
        "district_share_of_ballots": safe_pct(eff, e["ballots_cast"]),
    }


def _sum_turnout(
    rows: list[dict[str, Any]], by_p_e: dict[tuple[str, str], dict[str, Any]], e: dict[str, Any]
) -> dict[str, Any] | None:
    eid = e["election_id"]
    regs = [
        float(h["registered"]) * float(p["split_share"])
        for p in rows
        if (h := by_p_e.get((p["precinct"], eid))) and h["registered"] is not None
    ]
    bals = [
        float(h["ballots_cast"]) * float(p["split_share"])
        for p in rows
        if (h := by_p_e.get((p["precinct"], eid))) and h["ballots_cast"] is not None
    ]
    if not regs and not bals:
        return None
    reg, bal = (sum(regs) if regs else None), (sum(bals) if bals else None)
    return _turnout_entry(e, reg, bal, bal)


def _ward_turnout_from_precincts(
    precincts: list[dict[str, Any]],
    precinct_turnout: dict[str, list[dict[str, Any]]],
    elections: list[dict[str, Any]],
) -> dict[str, list[dict[str, Any]]]:
    """Sum in-district precinct turnout weighted by split share per ward and election."""
    members: dict[str, list[dict[str, Any]]] = {}
    for p in precincts:
        if p["ward_id"] is not None:
            members.setdefault(str(p["ward_id"]), []).append(p)
    ordered = sorted(elections, key=lambda e: e["election_date"], reverse=True)
    by_p_e = {(n, r["election_id"]): r for n, rs in precinct_turnout.items() for r in rs}
    return {
        wid: items
        for wid, rows in members.items()
        if (items := [x for e in ordered if (x := _sum_turnout(rows, by_p_e, e)) is not None])
    }


def _turnout_by_area(
    con: duckdb.DuckDBPyConnection,
    sql: str,
    ids: list[str],
    elections: list[dict[str, Any]],
    split_shares: dict[str, float] | None = None,
) -> dict[str, list[dict[str, Any]]]:
    """Area id -> turnout rows (newest election first), one query for every area and election."""
    if not ids or not elections:
        return {}
    marks = ", ".join("?" for _ in ids), ", ".join("?" for _ in elections)
    found: dict[tuple[str, str], tuple[Any, Any]] = {
        (str(a), str(e)): (reg, bal)
        for a, e, reg, bal in con.execute(
            sql.format(a=marks[0], b=marks[1]), [*ids, *(e["election_id"] for e in elections)]
        ).fetchall()
    }
    ordered = sorted(elections, key=lambda e: e["election_date"], reverse=True)
    out: dict[str, list[dict[str, Any]]] = {}
    for area in ids:
        for e in ordered:
            hit = found.get((area, e["election_id"]))
            if hit is not None:
                reg, bal = hit
                eff = (
                    None
                    if bal is None
                    else float(bal) * (split_shares.get(area, 1.0) if split_shares else 1.0)
                )
                out.setdefault(area, []).append(_turnout_entry(e, reg, bal, eff))
    return out


def _contest_row(
    contest: dict[str, Any],
    shares: list[float | None],
    counts: list[float],
    total: float,
    candidate_shares: list[float | None],
    total_share: float | None,
) -> dict[str, Any]:
    district = contest["district_summary"]
    return {
        "contest_id": contest["contest_id"],
        "contest_name": contest["contest_name"],
        "election_label": contest["election_label"],
        "choices": [c["name"] for c in contest["choices"]],
        "area_counts": counts,
        "area_shares": shares,
        "area_total": total,
        "district_counts": district["counts"],
        "district_shares": district["shares"],
        "district_total": district["total"],
        "candidate_district_shares": candidate_shares,
        "total_district_share": total_share,
    }


def _ward_contest(contest: dict[str, Any], r: dict[str, Any]) -> dict[str, Any]:
    return _contest_row(
        contest,
        r["shares"],
        r["votes"],
        r["total"],
        r["candidate_district_shares"],
        r["total_district_share"],
    )


def _precinct_contest(contest: dict[str, Any], r: dict[str, Any]) -> dict[str, Any]:
    district = contest["district_summary"]["counts"]
    return _contest_row(
        contest,
        r["shares"],
        r["allocated_votes"],
        r["allocated_total"],
        [safe_pct(v, d) for v, d in zip(r["allocated_votes"], district, strict=True)],
        r["district_share"],
    )


def _contest_index(
    contests: list[dict[str, Any]],
    rows_key: str,
    id_key: str,
    build: Callable[[dict[str, Any], dict[str, Any]], dict[str, Any]],
) -> dict[str, list[dict[str, Any]]]:
    """Area id -> one `SubareaContestRow` per selected contest that has a row for the area."""
    out: dict[str, list[dict[str, Any]]] = {}
    for contest in contests:
        for r in contest[rows_key]:
            out.setdefault(str(r[id_key]), []).append(build(contest, r))
    return out


def _ward_subareas(
    precincts: list[dict[str, Any]],
    demographics: dict[str, dict[str, float | None]],
    housing: dict[str, dict[str, float | None]],
    turnout: dict[str, list[dict[str, Any]]],
    contests: dict[str, list[dict[str, Any]]],
) -> list[dict[str, Any]]:
    members: dict[str, list[dict[str, Any]]] = {}
    for p in precincts:
        if p["ward_id"] is not None:
            members.setdefault(p["ward_id"], []).append(p)
    out = []
    for ward_id in sorted(members):
        rows = members[ward_id]
        whole = rows[0]["ward_total_precincts"] or len(rows)
        out.append(
            {
                "ward_id": ward_id,
                "ward_name": rows[0]["ward_name"],
                "precincts_in_district": len(rows),
                "total_precincts_in_ward": whole,
                "partial_in_district": len(rows) < whole,
                "precincts": sorted(r["precinct"] for r in rows),
                "demographics": demographics.get(ward_id, {}),
                "housing": housing.get(ward_id, {}),
                "turnout": turnout.get(ward_id, []),
                "contests": contests.get(ward_id, []),
            }
        )
    return out


def _latest_figures(
    name: str,
    latest_id: str | None,
    latest: dict[str, dict[str, Any]],
    rows: list[dict[str, Any]],
) -> tuple[float | None, float | None, float | None]:
    """(registered, ballots, turnout) for the newest election: the trace row, else turnout rows."""
    if name in latest:
        t = latest[name]
        return t["registered"], t["ballots_cast"], t["turnout"]
    for r in rows:
        if r["election_id"] == latest_id:
            return r["registered"], r["ballots_cast"], r["turnout"]
    return None, None, None


def _precinct_subareas(
    precincts: list[dict[str, Any]],
    demographics: dict[str, dict[str, float | None]],
    housing: dict[str, dict[str, float | None]],
    turnout: dict[str, list[dict[str, Any]]],
    contests: dict[str, list[dict[str, Any]]],
    turnout_data: dict[str, Any],
) -> list[dict[str, Any]]:
    latest = {t["precinct"]: t for t in turnout_data.get("latest_precincts", [])}
    latest_id = turnout_data.get("latest_election_id")
    out = []
    for p in sorted(precincts, key=lambda r: r["precinct"]):
        name = p["precinct"]
        reg, bal, rate = _latest_figures(name, latest_id, latest, turnout.get(name, []))
        out.append(
            {
                "precinct": name,
                "ward_id": p["ward_id"],
                "ward_name": p["ward_name"],
                "split_share": p["split_share"],
                "method": p["method"],
                "weight_basis": p["weight_basis"],
                "demographics": demographics.get(name, {}),
                "housing": housing.get(name, {}),
                "latest_registered": reg,
                "latest_ballots": bal,
                "latest_turnout": rate,
                "turnout": turnout.get(name, []),
                "contests": contests.get(name, []),
            }
        )
    return out


def build_subareas(
    con: duckdb.DuckDBPyConnection,
    district_id: str,
    precincts: list[dict[str, Any]],
    selected_contests: list[dict[str, Any]],
    turnout_data: dict[str, Any],
) -> dict[str, Any]:
    """Wards and precincts of council district `district_id` (`DossierSubareas`).

    `precincts` is `district_precincts` output, `selected_contests` the `contest_breakdown` dicts
    and `turnout_data` the `turnout_history` dict. Demographics and housing are the latest census
    release and active parcel file, batched per geography; turnout covers every election in
    `turnout_data["elections"]`, newest first. Areas with no statistic get empty dicts or lists.
    """
    del district_id  # the district's own figures arrive through the arguments
    ward_ids = sorted({p["ward_id"] for p in precincts if p["ward_id"] is not None})
    names = sorted(p["precinct"] for p in precincts)
    elections = turnout_data.get("elections", [])
    splits = {p["precinct"]: float(p["split_share"]) for p in precincts}
    precinct_turnout = _turnout_by_area(con, _PRECINCT_SQL, names, elections, splits)
    ward_turnout = _ward_turnout_from_precincts(precincts, precinct_turnout, elections)
    ward_contests = _contest_index(selected_contests, "ward_rows", "ward_id", _ward_contest)
    precinct_contests = _contest_index(
        selected_contests, "precinct_rows", "precinct", _precinct_contest
    )
    return {
        "wards": _ward_subareas(
            precincts,
            batch_area_demographics(con, "ward", ward_ids),
            batch_area_housing(con, "ward", ward_ids),
            ward_turnout,
            ward_contests,
        ),
        "precincts": _precinct_subareas(
            precincts,
            batch_area_demographics(con, "precinct", names),
            batch_area_housing(con, "precinct", names),
            precinct_turnout,
            precinct_contests,
            turnout_data,
        ),
    }
