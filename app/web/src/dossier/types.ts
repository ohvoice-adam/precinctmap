// Mirrors app/api/models_dossier.py plus client-side manual notes stored in localStorage.

export interface DossierDistrictSummary {
  feature_id: string; name: string; boundary_set_id: string; land_sqmi: number | null;
  precinct_count: number; exact_precincts: number; split_precincts: number; ward_count: number;
}

export interface DossierCatalog {
  districts: DossierDistrictSummary[];
  census_label: string | null; parcel_as_of: string | null; election_count: number;
}

interface MetricBase { metric: string; label: string; kind: string; value: number | null; n: number }
export interface DossierCensusMetric extends MetricBase { universe: string; moe: number | null; reliable: boolean }
export interface DossierPropertyMetric extends MetricBase { universe: string | null }

interface MeasureSection { available: boolean; as_of: string | null; source_file: string | null; notes: string[] }
export interface DossierDemographics extends MeasureSection {
  release_label: string | null; metrics: Record<string, DossierCensusMetric>;
}

export interface DossierGradeCount { grade: string; parcels: number }

export interface DossierHousing extends MeasureSection {
  registration_election: string | null;
  total_units: number | null; single_units: number | null; single_unit_share: number | null;
  two_three_family_units: number | null; apartment_units: number | null;
  multi_units: number | null; multi_unit_share: number | null; vacant_units_share: number | null;
  metrics: Record<string, DossierPropertyMetric>; grades: DossierGradeCount[];
}

interface RepWinner {
  election_label: string; election_date: string; votes: number; share: number | null; source_file: string;
}

export interface IncumbentInfo extends RepWinner {
  name: string; election_id: string; contest_name: string; unopposed: boolean;
}

export interface OverlappingDistrictRep {
  district_id: string; district_name: string; share_of_district: number | null; is_bulk: boolean; basis: string;
  winner: string | null; election_label: string | null; election_date: string | null;
  votes: number | null; share: number | null; source_file: string | null;
}

export interface CountyLegislatorRep extends RepWinner { seat: string; winner: string }

export interface DossierRepresentatives {
  incumbent: IncumbentInfo | null;
  county_legislators: CountyLegislatorRep[];
  state_house: OverlappingDistrictRep[]; state_senate: OverlappingDistrictRep[]; us_house: OverlappingDistrictRep[];
  notes: string[];
}

export interface TurnoutPartySummary {
  party: string; label: string;
  ballots: number | null; of_registered: number | null; of_ballots: number | null;
}

interface ElectionRef { election_id: string; election_date: string; election_type: string }
interface TurnoutCounts { registered: number | null; ballots_cast: number | null; turnout: number | null }
interface PrecinctRef {
  precinct: string; ward_id: string | null; ward_name: string | null;
  split_share: number; method: string; weight_basis: string;
}
interface WardRef {
  ward_id: string; ward_name: string;
  precincts_in_district: number; total_precincts_in_ward: number; partial_in_district: boolean;
}

export interface TurnoutElectionRow extends ElectionRef, TurnoutCounts {
  label: string; certified: boolean; retroactive: boolean; method: string | null;
  county_registered: number | null; county_ballots_cast: number | null;
  county_turnout: number | null; district_share_of_county_ballots: number | null;
  parties: TurnoutPartySummary[]; source_file: string;
}

export interface PrecinctTurnoutRow extends PrecinctRef, TurnoutCounts {
  allocated_registered: number | null; allocated_ballots: number | null;
}

export interface DossierTurnout {
  latest_election_id: string | null; latest_election_label: string | null; latest_registered: number | null;
  elections: TurnoutElectionRow[]; latest_precincts: PrecinctTurnoutRow[];
}

export interface DossierChoice { choice_id: string; name: string; party: string | null; kind: string }
export interface ContestDistrictSummary { counts: number[]; shares: (number | null)[]; total: number }
export interface ContestCountySummary extends ContestDistrictSummary {
  district_share_of_county: number | null; other_counties: string[];
}

export interface ContestPrecinctRow extends PrecinctRef {
  on_ballot: boolean; raw_votes: number[]; allocated_votes: number[]; shares: (number | null)[];
  raw_total: number; allocated_total: number; district_share: number | null;
}

export interface ContestWardRow extends WardRef {
  votes: number[]; shares: (number | null)[]; total: number;
  candidate_district_shares: (number | null)[]; total_district_share: number | null;
}

export interface ContestDossier extends ElectionRef {
  slot_label: string | null; election_label: string; certified: boolean;
  contest_id: string; contest_name: string; party: string | null; contest_type: string;
  retroactive: boolean; method: string | null; source_file: string; source_sha256: string; notes: string[];
  choices: DossierChoice[];
  district_summary: ContestDistrictSummary; county_summary: ContestCountySummary;
  precinct_rows: ContestPrecinctRow[]; ward_rows: ContestWardRow[];
}

export interface AvailableContestItem {
  contest_id: string; name: string; party: string | null; type: string; selected: boolean;
}

export interface AvailableElectionGroup extends ElectionRef {
  election_label: string; certified: boolean; contests: AvailableContestItem[];
}

export interface SubareaTurnoutRow extends ElectionRef, TurnoutCounts {
  label: string; district_share_of_ballots: number | null;
}

export interface SubareaContestRow {
  contest_id: string; contest_name: string; election_label: string; choices: string[];
  area_counts: number[]; area_shares: (number | null)[]; area_total: number;
  district_counts: number[]; district_shares: (number | null)[]; district_total: number;
  candidate_district_shares: (number | null)[]; total_district_share: number | null;
}

interface SubareaBody {
  demographics: Record<string, number | null>; housing: Record<string, number | null>;
  turnout: SubareaTurnoutRow[]; contests: SubareaContestRow[];
}

export interface WardSubarea extends WardRef, SubareaBody { precincts: string[] }
export interface PrecinctSubarea extends PrecinctRef, SubareaBody {
  latest_registered: number | null; latest_ballots: number | null; latest_turnout: number | null;
}

export interface DossierSubareas { wards: WardSubarea[]; precincts: PrecinctSubarea[] }
export interface ManualFieldSpec { key: string; section: string; label: string; reason: string }
export interface DossierSource { category: string; label: string; filename: string; sha256: string | null }

export interface DistrictDossier {
  district: DossierDistrictSummary;
  demographics: DossierDemographics; housing: DossierHousing; representatives: DossierRepresentatives;
  turnout: DossierTurnout;
  selected_contests: ContestDossier[]; available_contests: AvailableElectionGroup[];
  subareas: DossierSubareas; manual_fields: ManualFieldSpec[]; sources: DossierSource[];
}

export interface StateTotalEntry { counts: Record<string, string>; total: string; pcts: Record<string, string> }
export interface SubareaManualNote { femaleShare?: string; affordableHousing?: string; notes?: string }

export interface ManualNotes {
  preparedBy: string; incumbentNotes: string; termLimitYear: string;
  femaleShare: string; vacantUnitsShare: string; affordableHousing: string;
  partyRegistration: Record<string, string>;
  stateTotals: Record<string, StateTotalEntry>;
  repOverrides: Record<string, string>;
  subareaNotes: Record<string, SubareaManualNote>;
}

export const PARTY_REGISTRATION_KEYS = [
  "Democrats", "Republicans", "Green", "Libertarian", "Independent", "Other", "Unaffiliated",
] as const;

const STORAGE_PREFIX = "precinctmap:dossier:manual:";

export function emptyManualNotes(): ManualNotes {
  const partyRegistration: Record<string, string> = {};
  for (const key of PARTY_REGISTRATION_KEYS) partyRegistration[key] = "";
  return {
    preparedBy: "", incumbentNotes: "", termLimitYear: "",
    femaleShare: "", vacantUnitsShare: "", affordableHousing: "",
    partyRegistration, stateTotals: {}, repOverrides: {}, subareaNotes: {},
  };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function strRecord(v: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!isRecord(v)) return out;
  for (const [k, val] of Object.entries(v)) {
    if (typeof val === "string") out[k] = val;
  }
  return out;
}

function parseStateTotals(v: unknown): Record<string, StateTotalEntry> {
  const out: Record<string, StateTotalEntry> = {};
  if (!isRecord(v)) return out;
  for (const [k, val] of Object.entries(v)) {
    if (!isRecord(val)) continue;
    out[k] = { counts: strRecord(val.counts), total: str(val.total), pcts: strRecord(val.pcts) };
  }
  return out;
}

function parseSubareaNotes(v: unknown): Record<string, SubareaManualNote> {
  const out: Record<string, SubareaManualNote> = {};
  if (!isRecord(v)) return out;
  for (const [k, val] of Object.entries(v)) {
    if (!isRecord(val)) continue;
    const note: SubareaManualNote = {};
    if (typeof val.femaleShare === "string") note.femaleShare = val.femaleShare;
    if (typeof val.affordableHousing === "string") note.affordableHousing = val.affordableHousing;
    if (typeof val.notes === "string") note.notes = val.notes;
    out[k] = note;
  }
  return out;
}

export function loadManualNotes(districtId: string): ManualNotes {
  const base = emptyManualNotes();
  try {
    const rawText = window.localStorage.getItem(`${STORAGE_PREFIX}${districtId}`);
    if (!rawText) return base;
    const raw: unknown = JSON.parse(rawText);
    if (!isRecord(raw)) return base;
    return {
      preparedBy: str(raw.preparedBy),
      incumbentNotes: str(raw.incumbentNotes),
      termLimitYear: str(raw.termLimitYear),
      femaleShare: str(raw.femaleShare),
      vacantUnitsShare: str(raw.vacantUnitsShare),
      affordableHousing: str(raw.affordableHousing),
      partyRegistration: { ...base.partyRegistration, ...strRecord(raw.partyRegistration) },
      stateTotals: parseStateTotals(raw.stateTotals),
      repOverrides: strRecord(raw.repOverrides),
      subareaNotes: parseSubareaNotes(raw.subareaNotes),
    };
  } catch {
    return base;
  }
}

export function saveManualNotes(districtId: string, notes: ManualNotes): void {
  try {
    window.localStorage.setItem(`${STORAGE_PREFIX}${districtId}`, JSON.stringify(notes));
  } catch {
    // ignore storage quota or privacy-mode failures
  }
}

export interface MapDistrictProps { feature_id: string; name: string }
export interface MapPrecinctProps {
  feature_id: string; name: string; ward_id: string | null; ward_name: string | null;
  split_share: number; method: string; weight_basis: string;
}
export interface MapWardProps {
  feature_id: string; name: string; precincts_in_district: number;
  total_precincts_in_ward: number; partial_in_district: boolean;
}
export interface DossierMapData {
  district_id: string;
  district_name: string;
  bounds: [number, number, number, number];
  district: GeoJSON.Feature<GeoJSON.Geometry, MapDistrictProps>;
  other_districts: GeoJSON.FeatureCollection<GeoJSON.Geometry, MapDistrictProps>;
  precincts: GeoJSON.FeatureCollection<GeoJSON.Geometry, MapPrecinctProps>;
  wards: GeoJSON.FeatureCollection<GeoJSON.Geometry, MapWardProps>;
  county: GeoJSON.FeatureCollection;
}
