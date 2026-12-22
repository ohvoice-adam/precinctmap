// Synthetic dossier fixtures shared by dossier tests. Numbers are made up but internally consistent.

import type {
  ContestDossier, DistrictDossier, DossierCatalog, DossierCensusMetric, DossierPropertyMetric,
  PrecinctSubarea, SubareaContestRow, SubareaTurnoutRow, WardSubarea,
} from "./types";

export const SAMPLE_CATALOG: DossierCatalog = {
  districts: [
    {
      feature_id: "9", name: "District 9", boundary_set_id: "columbus-council-districts-2023",
      land_sqmi: 29.74, precinct_count: 2, exact_precincts: 1, split_precincts: 1, ward_count: 1,
    },
    {
      feature_id: "1", name: "District 1", boundary_set_id: "columbus-council-districts-2023",
      land_sqmi: 18.2, precinct_count: 60, exact_precincts: 55, split_precincts: 5, ward_count: 4,
    },
  ],
  census_label: "ACS 2020-2024 5-year", parcel_as_of: "2026-10-21", election_count: 12,
};

function census(
  metric: string, label: string, kind: string, value: number, moe: number | null, universe: string,
  reliable = true,
): DossierCensusMetric {
  return { metric, label, kind, value, n: 1, universe, moe, reliable };
}

function property(
  metric: string, label: string, kind: string, value: number | null, n: number,
): DossierPropertyMetric {
  return { metric, label, kind, value, n, universe: "Class R homes" };
}

const PEOPLE = "Total population";
const HOUSEHOLDS = "Households";
const ADULTS = "Population 25 and over";

const CENSUS_METRICS: Record<string, DossierCensusMetric> = {
  population: census("population", "Total population", "count", 118_400, 2100, PEOPLE),
  population_density: census("population_density", "People per square mile", "density", 3981, null, PEOPLE),
  households: census("households", "Households", "count", 45_200, 900, HOUSEHOLDS),
  white_nh_share: census("white_nh_share", "White, not Hispanic", "share", 0.41, 0.012, PEOPLE),
  black_share: census("black_share", "Black or African American", "share", 0.33, 0.011, PEOPLE),
  hispanic_share: census("hispanic_share", "Hispanic or Latino", "share", 0.09, 0.008, PEOPLE),
  asian_share: census("asian_share", "Asian", "share", 0.06, 0.007, PEOPLE),
  foreign_born_share: census("foreign_born_share", "Foreign born", "share", 0.12, 0.01, PEOPLE),
  noncitizen_share: census("noncitizen_share", "Not a U.S. citizen", "share", 0.04, 0.045, PEOPLE, false),
  bachelors_share: census("bachelors_share", "Bachelor's degree", "share", 0.24, 0.013, ADULTS),
  graduate_share: census("graduate_share", "Graduate degree", "share", 0.15, 0.011, ADULTS),
  median_household_income: census("median_household_income", "Median household income", "currency", 58_300, 2400, HOUSEHOLDS),
  renter_share: census("renter_share", "Renter-occupied", "share", 0.52, 0.016, HOUSEHOLDS),
  owner_occupied_share: census("owner_occupied_share", "Owner-occupied", "share", 0.48, 0.016, HOUSEHOLDS),
};

const BALLOT_SOURCE = "2023-11-07_General_Election_Precinct_Results.xlsx";
const PRIMARY_SOURCE = "2016-03-15_Primary_Election_Precinct_Results.xlsx";
const GENERAL_SOURCE = "2024-11-05_General_Election_Precinct_Results.xlsx";
const SHA_PRIMARY = "a".repeat(64);
const SHA_COUNCIL = "b".repeat(64);

const PRECINCT_A = {
  precinct: "COLUMBUS 01-A", ward_id: "columbus-ward-01", ward_name: "Columbus Ward 01",
  split_share: 1, method: "exact", weight_basis: "nested",
};
const PRECINCT_B = {
  precinct: "COLUMBUS 01-B", ward_id: "columbus-ward-01", ward_name: "Columbus Ward 01",
  split_share: 0.5, method: "allocated", weight_basis: "block_population",
};

const PRIMARY_CONTEST: ContestDossier = {
  election_id: "franklin-2016-03-15-primary", election_date: "2016-03-15", election_type: "primary",
  slot_label: "Presidential primary", election_label: "March 2016 primary", certified: true,
  contest_id: "franklin-2016-03-15-primary:dem:president", contest_name: "President of the United States",
  party: "Dem", contest_type: "candidate", retroactive: true, method: "mixed",
  source_file: PRIMARY_SOURCE, source_sha256: SHA_PRIMARY,
  notes: ["District boundaries applied retroactively."],
  choices: [
    { choice_id: "franklin-2016-03-15-primary:dem:president:clinton", name: "Hillary Clinton", party: "Dem", kind: "candidate" },
    { choice_id: "franklin-2016-03-15-primary:dem:president:sanders", name: "Bernie Sanders", party: "Dem", kind: "candidate" },
  ],
  district_summary: { counts: [500, 250], shares: [0.6667, 0.3333], total: 750 },
  county_summary: {
    counts: [8000, 6000], shares: [0.5714, 0.4286], total: 14_000,
    district_share_of_county: 0.0536, other_counties: [],
  },
  precinct_rows: [
    {
      ...PRECINCT_A, on_ballot: true, raw_votes: [300, 200], allocated_votes: [300, 200],
      shares: [0.6, 0.4], raw_total: 500, allocated_total: 500, district_share: 0.6667,
    },
    {
      ...PRECINCT_B, on_ballot: true, raw_votes: [400, 100], allocated_votes: [200, 50],
      shares: [0.8, 0.2], raw_total: 500, allocated_total: 250, district_share: 0.3333,
    },
  ],
  ward_rows: [],
};

const COUNCIL_CONTEST: ContestDossier = {
  election_id: "franklin-2023-11-07-general", election_date: "2023-11-07", election_type: "general",
  slot_label: null, election_label: "November 2023 general", certified: true,
  contest_id: "franklin-2023-11-07-general:np:columbus-city-council", contest_name: "Columbus City Council",
  party: null, contest_type: "candidate", retroactive: false, method: "mixed",
  source_file: BALLOT_SOURCE, source_sha256: SHA_COUNCIL, notes: [],
  choices: [
    { choice_id: "franklin-2023-11-07-general:np:columbus-city-council:smith", name: "Jordan Smith", party: null, kind: "candidate" },
    { choice_id: "franklin-2023-11-07-general:np:columbus-city-council:lee", name: "Casey Lee", party: null, kind: "candidate" },
  ],
  district_summary: { counts: [600, 400], shares: [0.6, 0.4], total: 1000 },
  county_summary: {
    counts: [600, 400], shares: [0.6, 0.4], total: 1000, district_share_of_county: 1, other_counties: [],
  },
  precinct_rows: [
    {
      ...PRECINCT_A, on_ballot: true, raw_votes: [350, 250], allocated_votes: [350, 250],
      shares: [0.5833, 0.4167], raw_total: 600, allocated_total: 600, district_share: 1,
    },
    {
      ...PRECINCT_B, on_ballot: true, raw_votes: [500, 300], allocated_votes: [250, 150],
      shares: [0.625, 0.375], raw_total: 800, allocated_total: 400, district_share: 0.5,
    },
  ],
  ward_rows: [
    {
      ward_id: "columbus-ward-01", ward_name: "Columbus Ward 01",
      precincts_in_district: 2, total_precincts_in_ward: 3, partial_in_district: true,
      votes: [850, 550], shares: [0.6071, 0.3929], total: 1400,
      candidate_district_shares: [0.7059, 0.7273], total_district_share: 0.7143,
    },
  ],
};

function turnoutRow(
  election_id: string, election_date: string, election_type: string, label: string,
  registered: number, ballots: number, turnout: number,
): SubareaTurnoutRow {
  return {
    election_id, election_date, election_type, label, registered, ballots_cast: ballots,
    turnout, district_share_of_ballots: 0.5,
  };
}

function contestRow(contest: ContestDossier, area: number[], areaTotal: number): SubareaContestRow {
  return {
    contest_id: contest.contest_id, contest_name: contest.contest_name, election_label: contest.election_label,
    choices: contest.choices.map((c) => c.name),
    area_counts: area, area_shares: area.map((v) => v / areaTotal), area_total: areaTotal,
    district_counts: contest.district_summary.counts, district_shares: contest.district_summary.shares,
    district_total: contest.district_summary.total,
    candidate_district_shares: area.map((v, i) => v / (contest.district_summary.counts[i] ?? 1)),
    total_district_share: areaTotal / contest.district_summary.total,
  };
}

const SUBAREA_DEMOGRAPHICS = { population: 60_000, white_nh_share: 0.45, median_household_income: 61_000 };
const SUBAREA_HOUSING = { total_units: 5100, single_unit_share: 0.7, multi_unit_share: 0.25 };
const LATEST_TURNOUT = turnoutRow("franklin-2024-11-05-general", "2024-11-05", "general", "November 2024 general", 4000, 3000, 0.75);
const SUBAREA_TURNOUT = [LATEST_TURNOUT];

const WARD_SUBAREA: WardSubarea = {
  ward_id: "columbus-ward-01", ward_name: "Columbus Ward 01",
  precincts_in_district: 2, total_precincts_in_ward: 3, partial_in_district: true,
  precincts: ["COLUMBUS 01-A", "COLUMBUS 01-B"],
  demographics: SUBAREA_DEMOGRAPHICS, housing: SUBAREA_HOUSING, turnout: SUBAREA_TURNOUT,
  contests: [contestRow(COUNCIL_CONTEST, [850, 550], 1400)],
};

const PRECINCT_SUBAREAS: PrecinctSubarea[] = [
  {
    ...PRECINCT_A, latest_registered: 2400, latest_ballots: 1800, latest_turnout: 0.75,
    demographics: { population: 35_000, white_nh_share: 0.4, median_household_income: 55_000 },
    housing: { total_units: 3000, single_unit_share: 0.6, multi_unit_share: 0.35 },
    turnout: SUBAREA_TURNOUT, contests: [contestRow(COUNCIL_CONTEST, [350, 250], 600)],
  },
  {
    ...PRECINCT_B, latest_registered: 1600, latest_ballots: 1200, latest_turnout: 0.75,
    demographics: { population: 25_000, white_nh_share: 0.5, median_household_income: null },
    housing: { total_units: 2100, single_unit_share: 0.8, multi_unit_share: 0.1 },
    turnout: SUBAREA_TURNOUT, contests: [contestRow(COUNCIL_CONTEST, [250, 150], 400)],
  },
];

export const SAMPLE_DOSSIER: DistrictDossier = {
  district: SAMPLE_CATALOG.districts[0] ?? {
    feature_id: "9", name: "District 9", boundary_set_id: "columbus-council-districts-2023",
    land_sqmi: 29.74, precinct_count: 2, exact_precincts: 1, split_precincts: 1, ward_count: 1,
  },
  demographics: {
    available: true, as_of: "2026-10-21", source_file: "ACSDT5Y2024.zip", notes: [],
    release_label: "ACS 2020-2024 5-year", metrics: CENSUS_METRICS,
  },
  housing: {
    available: true, as_of: "2026-10-21", source_file: "Parcel.csv", notes: ["Estimates from auditor parcel data."],
    registration_election: "franklin-2024-11-05-general",
    total_units: 51_000, single_units: 30_000, single_unit_share: 0.588,
    two_three_family_units: 6000, apartment_units: 15_000, multi_units: 21_000, multi_unit_share: 0.412,
    vacant_units_share: null,
    metrics: {
      median_value: property("median_value", "Median building value", "currency", 164_000, 28_000),
      likely_rental_share: property("likely_rental_share", "Likely rentals", "share", 0.31, 51_000),
    },
    grades: [{ grade: "C", parcels: 12_000 }, { grade: "D", parcels: 9000 }],
  },
  representatives: {
    incumbent: {
      name: "Alex Rivera", election_id: "franklin-2023-11-07-general", contest_name: "Columbus City Council",
      unopposed: false, election_label: "November 2023 general", election_date: "2023-11-07",
      votes: 600, share: 0.6, source_file: BALLOT_SOURCE,
    },
    county_legislators: [
      {
        seat: "Franklin County Commissioner", winner: "Pat Morgan", election_label: "November 2024 general",
        election_date: "2024-11-05", votes: 90_000, share: 0.58, source_file: GENERAL_SOURCE,
      },
      {
        seat: "Franklin County Sheriff", winner: "Sam Ortiz", election_label: "November 2024 general",
        election_date: "2024-11-05", votes: 88_000, share: 0.56, source_file: GENERAL_SOURCE,
      },
    ],
    state_house: [
      {
        district_id: "25", district_name: "House District 25", share_of_district: 0.82, is_bulk: true,
        basis: "block population", winner: "Dana Cole", election_label: "November 2024 general",
        election_date: "2024-11-05", votes: 30_000, share: 0.7, source_file: GENERAL_SOURCE,
      },
      {
        district_id: "26", district_name: "House District 26", share_of_district: 0.18, is_bulk: false,
        basis: "block population", winner: "Lee Park", election_label: "November 2024 general",
        election_date: "2024-11-05", votes: 28_000, share: 0.65, source_file: GENERAL_SOURCE,
      },
    ],
    state_senate: [
      {
        district_id: "15", district_name: "Senate District 15", share_of_district: 0.9, is_bulk: true,
        basis: "block population", winner: "Kim Reyes", election_label: "November 2022 general",
        election_date: "2022-11-08", votes: 60_000, share: 0.72, source_file: GENERAL_SOURCE,
      },
      {
        district_id: "3", district_name: "Senate District 3", share_of_district: 0.1, is_bulk: false,
        basis: "block population", winner: null, election_label: null, election_date: null,
        votes: null, share: null, source_file: null,
      },
    ],
    us_house: [
      {
        district_id: "3", district_name: "Congressional District 3", share_of_district: 1, is_bulk: true,
        basis: "block population", winner: "Jo Bell", election_label: "November 2024 general",
        election_date: "2024-11-05", votes: 200_000, share: 0.68, source_file: GENERAL_SOURCE,
      },
    ],
    notes: ["Overlap shares use 2020 census block population."],
  },
  turnout: {
    latest_election_id: "franklin-2024-11-05-general", latest_election_label: "November 2024 general",
    latest_registered: 4000,
    elections: [
      {
        election_id: "franklin-2024-11-05-general", election_date: "2024-11-05", election_type: "general",
        registered: 4000, ballots_cast: 3000, turnout: 0.75, label: "November 2024 general",
        certified: true, retroactive: false, method: "mixed",
        county_registered: 800_000, county_ballots_cast: 560_000, county_turnout: 0.7,
        district_share_of_county_ballots: 0.0054, parties: [], source_file: GENERAL_SOURCE,
      },
      {
        election_id: "franklin-2016-03-15-primary", election_date: "2016-03-15", election_type: "primary",
        registered: 3800, ballots_cast: 900, turnout: 0.237, label: "March 2016 primary",
        certified: true, retroactive: true, method: "mixed",
        county_registered: 760_000, county_ballots_cast: 190_000, county_turnout: 0.25,
        district_share_of_county_ballots: 0.0047, source_file: PRIMARY_SOURCE,
        parties: [
          { party: "Dem", label: "Democratic ballot", ballots: 750, of_registered: 0.197, of_ballots: 0.833 },
          { party: "Rep", label: "Republican ballot", ballots: 150, of_registered: 0.039, of_ballots: 0.167 },
        ],
      },
    ],
    latest_precincts: [
      { ...PRECINCT_A, registered: 2400, ballots_cast: 1800, turnout: 0.75, allocated_registered: 2400, allocated_ballots: 1800 },
      { ...PRECINCT_B, registered: 3200, ballots_cast: 2400, turnout: 0.75, allocated_registered: 1600, allocated_ballots: 1200 },
    ],
  },
  selected_contests: [PRIMARY_CONTEST, COUNCIL_CONTEST],
  available_contests: [
    {
      election_id: "franklin-2023-11-07-general", election_date: "2023-11-07", election_type: "general",
      election_label: "November 2023 general", certified: true,
      contests: [
        { contest_id: COUNCIL_CONTEST.contest_id, name: "Columbus City Council", party: null, type: "candidate", selected: true },
        { contest_id: "franklin-2023-11-07-general:np:issue-1", name: "Issue 1", party: null, type: "issue", selected: false },
      ],
    },
    {
      election_id: "franklin-2016-03-15-primary", election_date: "2016-03-15", election_type: "primary",
      election_label: "March 2016 primary", certified: true,
      contests: [
        { contest_id: PRIMARY_CONTEST.contest_id, name: "President of the United States", party: "Dem", type: "candidate", selected: true },
      ],
    },
  ],
  subareas: { wards: [WARD_SUBAREA], precincts: PRECINCT_SUBAREAS },
  manual_fields: [
    { key: "prepared_by", section: "Header", label: "Prepared by", reason: "Not in any data source." },
    { key: "female_share", section: "Demographics", label: "Female share", reason: "Census sex tables are not loaded." },
    { key: "vacant_units_share", section: "Housing", label: "Vacant housing units", reason: "Parcels carry no occupancy." },
  ],
  sources: [
    { category: "Census", label: "ACS 5-year summary files", filename: "ACSDT5Y2024.zip", sha256: null },
    { category: "Parcels", label: "Franklin County Auditor parcels", filename: "Parcel.csv", sha256: null },
    { category: "Elections", label: "March 2016 primary results", filename: PRIMARY_SOURCE, sha256: SHA_PRIMARY },
  ],
};
