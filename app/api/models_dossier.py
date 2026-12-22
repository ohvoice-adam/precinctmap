"""Response models for the Columbus City Council district dossier API."""

from pydantic import BaseModel

from app.api.models import Choice, Turnout, TurnoutParty

DossierChoice = Choice
TurnoutPartySummary = TurnoutParty


class DossierDistrictSummary(BaseModel):
    feature_id: str
    name: str
    boundary_set_id: str
    land_sqmi: float | None
    precinct_count: int
    exact_precincts: int
    split_precincts: int
    ward_count: int


class DossierCatalog(BaseModel):
    districts: list[DossierDistrictSummary]
    census_label: str | None
    parcel_as_of: str | None
    election_count: int


class _MetricBase(BaseModel):
    metric: str
    label: str
    kind: str
    value: float | None
    n: int


class DossierCensusMetric(_MetricBase):
    universe: str
    moe: float | None
    reliable: bool


class DossierPropertyMetric(_MetricBase):
    universe: str | None


class _MeasureSection(BaseModel):
    available: bool
    as_of: str | None
    source_file: str | None
    notes: list[str]


class DossierDemographics(_MeasureSection):
    release_label: str | None
    metrics: dict[str, DossierCensusMetric]


class DossierGradeCount(BaseModel):
    grade: str
    parcels: int


class DossierHousing(_MeasureSection):
    registration_election: str | None
    total_units: float | None
    single_units: float | None
    single_unit_share: float | None
    two_three_family_units: float | None
    apartment_units: float | None
    multi_units: float | None
    multi_unit_share: float | None
    vacant_units_share: float | None
    metrics: dict[str, DossierPropertyMetric]
    grades: list[DossierGradeCount]


class _RepWinner(BaseModel):
    election_label: str
    election_date: str
    votes: float
    share: float | None
    source_file: str


class IncumbentInfo(_RepWinner):
    name: str
    election_id: str
    contest_name: str
    unopposed: bool


class OverlappingDistrictRep(BaseModel):
    district_id: str
    district_name: str
    share_of_district: float | None
    is_bulk: bool
    basis: str
    winner: str | None
    election_label: str | None
    election_date: str | None
    votes: float | None
    share: float | None
    source_file: str | None


class CountyLegislatorRep(_RepWinner):
    seat: str
    winner: str


class DossierRepresentatives(BaseModel):
    incumbent: IncumbentInfo | None
    county_legislators: list[CountyLegislatorRep]
    state_house: list[OverlappingDistrictRep]
    state_senate: list[OverlappingDistrictRep]
    us_house: list[OverlappingDistrictRep]
    notes: list[str]


class _ElectionRef(BaseModel):
    election_id: str
    election_date: str
    election_type: str


class _PrecinctRef(BaseModel):
    precinct: str
    ward_id: str | None
    ward_name: str | None
    split_share: float
    method: str
    weight_basis: str


class _WardRef(BaseModel):
    ward_id: str
    ward_name: str
    precincts_in_district: int
    total_precincts_in_ward: int
    partial_in_district: bool


class TurnoutElectionRow(_ElectionRef, Turnout):
    label: str
    certified: bool
    retroactive: bool
    method: str | None
    county_registered: float | None
    county_ballots_cast: float | None
    county_turnout: float | None
    district_share_of_county_ballots: float | None
    parties: list[TurnoutPartySummary]
    source_file: str


class PrecinctTurnoutRow(_PrecinctRef, Turnout):
    allocated_registered: float | None
    allocated_ballots: float | None


class DossierTurnout(BaseModel):
    latest_election_id: str | None
    latest_election_label: str | None
    latest_registered: float | None
    elections: list[TurnoutElectionRow]
    latest_precincts: list[PrecinctTurnoutRow]


class ContestDistrictSummary(BaseModel):
    counts: list[float]
    shares: list[float | None]
    total: float


class ContestCountySummary(ContestDistrictSummary):
    district_share_of_county: float | None
    other_counties: list[str]


class ContestPrecinctRow(_PrecinctRef):
    on_ballot: bool
    raw_votes: list[float]
    allocated_votes: list[float]
    shares: list[float | None]
    raw_total: float
    allocated_total: float
    district_share: float | None


class ContestWardRow(_WardRef):
    votes: list[float]
    shares: list[float | None]
    total: float
    candidate_district_shares: list[float | None]
    total_district_share: float | None


class ContestDossier(_ElectionRef):
    slot_label: str | None
    election_label: str
    certified: bool
    contest_id: str
    contest_name: str
    party: str | None
    contest_type: str
    retroactive: bool
    method: str | None
    source_file: str
    source_sha256: str
    notes: list[str]
    choices: list[DossierChoice]
    district_summary: ContestDistrictSummary
    county_summary: ContestCountySummary
    precinct_rows: list[ContestPrecinctRow]
    ward_rows: list[ContestWardRow]


class AvailableContestItem(BaseModel):
    contest_id: str
    name: str
    party: str | None
    type: str
    selected: bool


class AvailableElectionGroup(_ElectionRef):
    election_label: str
    certified: bool
    contests: list[AvailableContestItem]


class SubareaTurnoutRow(_ElectionRef, Turnout):
    label: str
    district_share_of_ballots: float | None


class SubareaContestRow(BaseModel):
    contest_id: str
    contest_name: str
    election_label: str
    choices: list[str]
    area_counts: list[float]
    area_shares: list[float | None]
    area_total: float
    district_counts: list[float]
    district_shares: list[float | None]
    district_total: float
    candidate_district_shares: list[float | None]
    total_district_share: float | None


class _SubareaBody(BaseModel):
    demographics: dict[str, float | None]
    housing: dict[str, float | None]
    turnout: list[SubareaTurnoutRow]
    contests: list[SubareaContestRow]


class WardSubarea(_WardRef, _SubareaBody):
    precincts: list[str]


class PrecinctSubarea(_PrecinctRef, _SubareaBody):
    latest_registered: float | None
    latest_ballots: float | None
    latest_turnout: float | None


class DossierSubareas(BaseModel):
    wards: list[WardSubarea]
    precincts: list[PrecinctSubarea]


class ManualFieldSpec(BaseModel):
    key: str
    section: str
    label: str
    reason: str


class DossierSource(BaseModel):
    category: str
    label: str
    filename: str
    sha256: str | None


class DistrictDossier(BaseModel):
    district: DossierDistrictSummary
    demographics: DossierDemographics
    housing: DossierHousing
    representatives: DossierRepresentatives
    turnout: DossierTurnout
    selected_contests: list[ContestDossier]
    available_contests: list[AvailableElectionGroup]
    subareas: DossierSubareas
    manual_fields: list[ManualFieldSpec]
    sources: list[DossierSource]
