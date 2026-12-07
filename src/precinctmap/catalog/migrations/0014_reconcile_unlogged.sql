-- Votes left unassigned by precincts that no log explains (not a results-only precinct in
-- unmatched_precincts, not a no_overlap precinct in crosswalk_log). Any amount fails `ok`.

ALTER TABLE geo_reconciliation ADD COLUMN unlogged DOUBLE DEFAULT 0;
