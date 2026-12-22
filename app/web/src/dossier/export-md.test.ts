import { describe, expect, it } from "vitest";
import { renderDossierMarkdown } from "./export-md";
import { SAMPLE_DOSSIER } from "./testdata";
import type { DistrictDossier, ManualNotes } from "./types";
import { emptyManualNotes } from "./types";

function fullManualNotes(): ManualNotes {
  return {
    preparedBy: "Civic Research Team",
    incumbentNotes: "Filed for 2027 reelection",
    termLimitYear: "2031",
    femaleShare: "51.4",
    vacantUnitsShare: "6.5",
    affordableHousing: "1,450 income-restricted units",
    partyRegistration: {
      Democrats: "1,850",
      Republicans: "420",
      Green: "35",
      Libertarian: "20",
      Independent: "110",
      Other: "15",
      Unaffiliated: "1,550",
    },
    stateTotals: {
      "franklin-2016-03-15-primary:dem:president": {
        counts: {
          "franklin-2016-03-15-primary:dem:president:clinton": "600,000",
          "franklin-2016-03-15-primary:dem:president:sanders": "400,000",
        },
        total: "",
        pcts: {},
      },
    },
    repOverrides: {
      county: "At-large countywide seats",
      state_house: "HD-25 covers core neighborhoods",
      state_senate: "SD-15 incumbent term-limited",
      us_house: "CD-3 wholly encompasses District 9",
    },
    subareaNotes: {
      "ward:columbus-ward-01": {
        femaleShare: "52.1",
        affordableHousing: "320 LIHTC units",
        notes: "High-density transit corridor",
      },
    },
  };
}

describe("renderDossierMarkdown with emptyManualNotes()", () => {
  const md = renderDossierMarkdown(SAMPLE_DOSSIER, emptyManualNotes());

  it("includes District 9 title, district geometry summary, and blank manual placeholders", () => {
    expect(md).toContain("Dossier Prepared By:");
    expect(md).toContain("# Columbus City Council District 9");
    expect(md).toContain("- Land area: 29.74 sq mi");
    expect(md).toContain("- Precincts: 2 (1 entirely inside, 1 split)");
    expect(md).toContain("- Wards: 1");
    expect(md).toContain("- Incumbent: Alex Rivera (November 2023 general, 600 votes, 60.0%)");
    expect(md).not.toContain("  - Notes:");
    expect(md).toContain("- Term Limit Year: —");
  });

  it("renders Demographics and Housing single/multi unit breakdowns", () => {
    expect(md).toContain("### Demographics");
    expect(md).toContain("- Total population: 118,400 ±2,100");
    expect(md).toContain("- People per square mile: 3,981 / sq mi");
    expect(md).toContain("- Median household income: $58,300 ±$2,400");
    expect(md).toContain("- White, not Hispanic: 41.0% ±1.2%");
    expect(md).toContain("- Black or African American: 33.0% ±1.1%");
    expect(md).toContain("- % are female: —");
    expect(md).toContain("- Source: ACS 2020-2024 5-year (± at 90% confidence)");

    expect(md).toContain("## HOUSING");
    expect(md).toContain("- Housing Units: 51,000");
    expect(md).toContain("- Vacant Units: —");
    expect(md).toContain("- Single Units: 30,000 (58.8%)");
    expect(md).toContain("- Multi Units: 21,000 (41.2%)");
    expect(md).toContain("  - 2–3 family units: 6,000");
    expect(md).toContain("  - 4+ unit apartment units: 15,000");
    expect(md).toContain("- Affordable Housing: —");
    expect(md).toContain("- Owner-occupied: 48.0% ±1.6%");
    expect(md).toContain("- Likely rentals: 31.0%");
  });

  it("renders Representatives with bulk of district markers and missing-result fallbacks", () => {
    expect(md).toContain("## REPRESENTATIVES");
    expect(md).toContain("  - Franklin County Commissioner: Pat Morgan (58.0%), November 2024 general");
    expect(md).toContain(
      "  - House District 25: 82.0% of district (bulk of district): Dana Cole (70.0%), November 2024 general",
    );
    expect(md).toContain("  - House District 26: 18.0% of district: Lee Park (65.0%), November 2024 general");
    expect(md).not.toContain("House District 26: 18.0% of district (bulk of district)");
    expect(md).toContain(
      "  - Senate District 15: 90.0% of district (bulk of district): Kim Reyes (72.0%), November 2022 general",
    );
    expect(md).toContain("  - Senate District 3: 10.0% of district: no result");
    expect(md).toContain(
      "  - Congressional District 3: 100.0% of district (bulk of district): Jo Bell (68.0%), November 2024 general",
    );
  });

  it("renders Voter Information, primary ballots, and turnout history", () => {
    expect(md).toContain("## VOTER INFORMATION");
    expect(md).toContain("  - Democrats: —");
    expect(md).toContain("  - Unaffiliated: —");
    expect(md).toContain("- Registered Voters: 4,000 (November 2024 general)");
    expect(md).toContain("- Primary Party Ballots (March 2016 primary):");
    expect(md).toContain("  - Democratic ballot: 750");
    expect(md).toContain("  - Republican ballot: 150");
    expect(md).toContain("### Voter Turnout History");
    expect(md).toContain("| November 2024 general | 4,000 | 3,000 | 75.0% | 70.0% | 0.5% |");
    expect(md).toContain("| March 2016 primary | 3,800 | 900 | 23.7% | 25.0% | 0.5% |");
  });

  it("labels county contest summaries as Franklin County and reconciles precinct **Total** rows to District counts", () => {
    expect(md).toContain("### Presidential primary: President of the United States");
    expect(md).toContain("March 2016 primary (certified) · Dem ballot");
    expect(md).toContain("- Note: Boundaries applied retroactively: this election predates the boundary set used.");
    expect(md).toContain("| Level | Hillary Clinton (Dem) | Bernie Sanders (Dem) | Total |");
    expect(md).toContain("| District count | 500 | 250 | 750 |");
    expect(md).toContain("| District % | 66.7% | 33.3% | 100.0% |");
    expect(md).toContain("| Franklin County count | 8,000 | 6,000 | 14,000 |");
    expect(md).toContain("| Franklin County % | 57.1% | 42.9% | 100.0% |");
    // Franklin County totals are never mislabeled or copied into State rows.
    expect(md).toContain("| State count |  |  |  |");
    expect(md).toContain("| State count % |  |  |  |");
    expect(md).not.toContain("| State count | 8,000");

    // Precinct breakdown allocated rows and **Total** matching District counts for both contests.
    expect(md).toContain("| COLUMBUS 01-A | Columbus Ward 01 | Whole | 300 | 200 | 500 | 66.7% |");
    expect(md).toContain("| COLUMBUS 01-B | Columbus Ward 01 | 50.0% | 200.0 | 50.0 | 250.0 | 33.3% |");
    expect(md).toContain("| **Total** |  |  | **500** | **250** | **750** | **100.0%** |");
    expect(md).toContain("| **Total** |  |  | **600** | **400** | **1,000** | **100.0%** |");
  });

  it("renders Ward sub-area breakdowns and Sources with sha256 prefixes", () => {
    expect(md).toContain("## SUB-DISTRICT BREAKDOWNS (WARDS)");
    expect(md).toContain("### Columbus Ward 01");
    expect(md).toContain("- Precincts in district: 2 of 3 (ward only partly in district)");
    expect(md).toContain("- Population: 60,000");
    expect(md).toContain("- Single-unit housing: 70.0% — higher than district (58.8%)");
    expect(md).toContain("- Multi-unit housing: 25.0% — lower than district (41.2%)");
    expect(md).toContain("#### Columbus City Council — November 2023 general");

    expect(md).toContain("## SOURCES & NOTES");
    expect(md).toContain("- Census: ACS 5-year summary files — ACSDT5Y2024.zip");
    expect(md).toContain("- Parcels: Franklin County Auditor parcels — Parcel.csv");
    expect(md).toContain(
      "- Elections: March 2016 primary results — 2016-03-15_Primary_Election_Precinct_Results.xlsx (sha256 aaaaaaaaaaaa)",
    );
    expect(md).toContain("- Note: Overlap shares use 2020 census block population.");
    expect(md).toContain("- Note: Estimates from auditor parcel data.");
  });
});

describe("renderDossierMarkdown with fully populated ManualNotes", () => {
  const md = renderDossierMarkdown(SAMPLE_DOSSIER, fullManualNotes());

  it("renders all top-level, demographic, housing, and voter manual edits", () => {
    expect(md).toContain("Dossier Prepared By: Civic Research Team");
    expect(md).toContain("  - Notes: Filed for 2027 reelection");
    expect(md).toContain("- Term Limit Year: 2031");
    expect(md).toContain("- % are female: 51.4%");
    expect(md).toContain("- Vacant Units: 6.5%");
    expect(md).toContain("- Affordable Housing: 1,450 income-restricted units");
    expect(md).toContain("  - Democrats: 1,850");
    expect(md).toContain("  - Republicans: 420");
    expect(md).toContain("  - Green: 35");
    expect(md).toContain("  - Libertarian: 20");
    expect(md).toContain("  - Independent: 110");
    expect(md).toContain("  - Other: 15");
    expect(md).toContain("  - Unaffiliated: 1,550");
  });

  it("auto-computes State total and State count % while keeping Franklin County separate", () => {
    expect(md).toContain("| Franklin County count | 8,000 | 6,000 | 14,000 |");
    expect(md).toContain("| State count | 600,000 | 400,000 | 1,000,000 |");
    expect(md).toContain("| State count % | 60.0% | 40.0% | 100.0% |");
  });

  it("renders representative group overrides and ward sub-area manual notes", () => {
    expect(md).toContain("  - Notes: At-large countywide seats");
    expect(md).toContain("  - Notes: HD-25 covers core neighborhoods");
    expect(md).toContain("  - Notes: SD-15 incumbent term-limited");
    expect(md).toContain("  - Notes: CD-3 wholly encompasses District 9");

    expect(md).toContain("- % are female: 52.1%");
    expect(md).toContain("- Affordable Housing: 320 LIHTC units");
    expect(md).toContain("- Notes: High-density transit corridor");
  });

  it("respects an explicit State total denominator and notes omitted off-ballot precincts", () => {
    const cloned: DistrictDossier = structuredClone(SAMPLE_DOSSIER);
    cloned.selected_contests[1]!.precinct_rows[1]!.on_ballot = false;
    const notes = fullManualNotes();
    notes.stateTotals["franklin-2016-03-15-primary:dem:president"] = {
      counts: {
        "franklin-2016-03-15-primary:dem:president:clinton": "600,000",
        "franklin-2016-03-15-primary:dem:president:sanders": "400,000",
      },
      total: "2,000,000",
      pcts: {},
    };
    const customMd = renderDossierMarkdown(cloned, notes);
    expect(customMd).toContain("| State count | 600,000 | 400,000 | 2,000,000 |");
    expect(customMd).toContain("| State count % | 30.0% | 20.0% | 100.0% |");
    expect(customMd).toContain("_1 precinct(s) in the district were not on this ballot and are omitted._");
  });
});
