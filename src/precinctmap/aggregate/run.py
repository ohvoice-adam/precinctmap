"""Materialize and reconcile elections (all, or a chosen list)."""

import duckdb

from precinctmap.aggregate.materialize import materialize_election
from precinctmap.aggregate.reconcile import ReconcileSummary, reconcile_election
from precinctmap.parcels.voters import refresh_voter_stats


def election_ids(con: duckdb.DuckDBPyConnection) -> list[str]:
    return [r[0] for r in con.execute("SELECT election_id FROM elections ORDER BY 1").fetchall()]


def rebuild_election(con: duckdb.DuckDBPyConnection, election_id: str) -> list[ReconcileSummary]:
    """Rebuild one election's geo_* rows and reconcile them in a single transaction (rule 4).

    If any total fails to reconcile, everything rolls back: the map keeps serving the previous,
    reconciled results and ReconciliationError carries the failing rows.
    """
    con.execute("BEGIN")
    try:
        summaries = reconcile_election(con, election_id, materialize_election(con, election_id))
        con.execute("COMMIT")
    except Exception:
        con.execute("ROLLBACK")
        raise
    return summaries


def aggregate(
    con: duckdb.DuckDBPyConnection, elections: list[str] | None = None
) -> list[ReconcileSummary]:
    """Rebuild geo_* tables for each election and assert its totals reconcile, then refresh the
    property layer's registered-voter measures (they use the most recent election)."""
    out: list[ReconcileSummary] = []
    for e in elections or election_ids(con):
        out += rebuild_election(con, e)
    refresh_voter_stats(con)  # property's voter measures follow the most recent election
    return out
