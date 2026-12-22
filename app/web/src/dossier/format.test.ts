import { beforeEach, describe, expect, it } from "vitest";
import { parseDossierParams } from "./api";
import {
  compareText, defuseCsvCell, fmtCurrency, fmtDec, fmtDensity, fmtInt, fmtMetricValue, fmtMoe, fmtPct,
  fmtShareWithMoe,
} from "./format";
import { PARTY_REGISTRATION_KEYS, emptyManualNotes, loadManualNotes, saveManualNotes } from "./types";
import { SAMPLE_CATALOG, SAMPLE_DOSSIER } from "./testdata";

const DASH = "—";

describe("fmtInt", () => {
  it("rounds and groups thousands", () => {
    expect(fmtInt(1234567.6)).toBe("1,234,568");
    expect(fmtInt(0)).toBe("0");
    expect(fmtInt(-1500)).toBe("-1,500");
  });
  it("shows a dash for missing or non-finite values", () => {
    expect(fmtInt(null)).toBe(DASH);
    expect(fmtInt(undefined)).toBe(DASH);
    expect(fmtInt(Number.NaN)).toBe(DASH);
    expect(fmtInt(Number.POSITIVE_INFINITY)).toBe(DASH);
  });
});

describe("fmtDec", () => {
  it("defaults to one digit and pads zeros", () => {
    expect(fmtDec(3)).toBe("3.0");
    expect(fmtDec(1234.56)).toBe("1,234.6");
  });
  it("honors the digits argument", () => {
    expect(fmtDec(2.345, 2)).toBe("2.35");
    expect(fmtDec(2.5, 0)).toBe("3");
  });
  it("shows a dash for missing values", () => {
    expect(fmtDec(null)).toBe(DASH);
    expect(fmtDec(undefined, 2)).toBe(DASH);
  });
});

describe("fmtPct", () => {
  it("formats a fraction as a percent", () => {
    expect(fmtPct(0.4123)).toBe("41.2%");
    expect(fmtPct(1)).toBe("100.0%");
    expect(fmtPct(0)).toBe("0.0%");
  });
  it("honors digits", () => {
    expect(fmtPct(0.4123, 0)).toBe("41%");
    expect(fmtPct(0.41234, 2)).toBe("41.23%");
  });
  it("shows a dash for missing values", () => {
    expect(fmtPct(null)).toBe(DASH);
    expect(fmtPct(Number.NaN)).toBe(DASH);
  });
});

describe("fmtCurrency", () => {
  it("formats dollars", () => {
    expect(fmtCurrency(58_300.4)).toBe("$58,300");
    expect(fmtCurrency(0)).toBe("$0");
  });
  it("puts the minus sign before the dollar sign", () => {
    expect(fmtCurrency(-12_500)).toBe("-$12,500");
  });
  it("shows a dash for missing values", () => {
    expect(fmtCurrency(null)).toBe(DASH);
    expect(fmtCurrency(undefined)).toBe(DASH);
  });
});

describe("fmtDensity", () => {
  it("formats people per square mile", () => {
    expect(fmtDensity(3981.4)).toBe("3,981 / sq mi");
  });
  it("shows a dash for missing values", () => {
    expect(fmtDensity(null)).toBe(DASH);
  });
});

describe("fmtMoe", () => {
  it("formats share margins as percent points", () => {
    expect(fmtMoe(0.012, "share")).toBe("±1.2%");
    expect(fmtMoe(-0.012, "share")).toBe("±1.2%");
  });
  it("formats currency margins", () => {
    expect(fmtMoe(2400, "currency")).toBe("±$2,400");
    expect(fmtMoe(1200.4, "currency_delta")).toBe("±$1,200");
  });
  it("formats score and ratio margins with two decimals", () => {
    expect(fmtMoe(0.456, "score")).toBe("±0.46");
    expect(fmtMoe(1.2, "ratio")).toBe("±1.20");
  });
  it("formats counts and densities as rounded integers", () => {
    expect(fmtMoe(2100.4, "count")).toBe("±2,100");
    expect(fmtMoe(55, "density")).toBe("±55");
  });
  it("returns an empty string when there is no margin", () => {
    expect(fmtMoe(null, "share")).toBe("");
    expect(fmtMoe(undefined, "count")).toBe("");
    expect(fmtMoe(Number.NaN, "count")).toBe("");
  });
});

describe("fmtMetricValue", () => {
  it("dispatches by kind", () => {
    expect(fmtMetricValue(0.41, "share")).toBe("41.0%");
    expect(fmtMetricValue(58_300, "currency")).toBe("$58,300");
    expect(fmtMetricValue(3981, "density")).toBe("3,981 / sq mi");
    expect(fmtMetricValue(1.234, "score")).toBe("1.23");
    expect(fmtMetricValue(1.236, "ratio")).toBe("1.24");
    expect(fmtMetricValue(118_400, "count")).toBe("118,400");
  });
  it("signs currency deltas", () => {
    expect(fmtMetricValue(4200, "currency_delta")).toBe("+$4,200");
    expect(fmtMetricValue(-4200, "currency_delta")).toBe("-$4,200");
    expect(fmtMetricValue(0, "currency_delta")).toBe("+$0");
  });
  it("falls back to integers for unknown kinds", () => {
    expect(fmtMetricValue(1234.5, "mystery")).toBe("1,235");
  });
  it("shows a dash for missing values", () => {
    expect(fmtMetricValue(null, "share")).toBe(DASH);
    expect(fmtMetricValue(undefined, "currency")).toBe(DASH);
  });
});

describe("fmtShareWithMoe", () => {
  it("appends the margin", () => {
    expect(fmtShareWithMoe(0.41, 0.012)).toBe("41.0% ±1.2%");
  });
  it("omits the margin when absent", () => {
    expect(fmtShareWithMoe(0.41, null)).toBe("41.0%");
    expect(fmtShareWithMoe(0.41, undefined)).toBe("41.0%");
  });
  it("shows a dash when the share is missing", () => {
    expect(fmtShareWithMoe(null, 0.012)).toBe(DASH);
  });
});

describe("compareText", () => {
  it("says higher when the area exceeds the district", () => {
    expect(compareText(0.5, 0.4, "share")).toBe("higher than district (40.0%)");
  });
  it("says lower when the area is below the district", () => {
    expect(compareText(52_000, 58_300, "currency")).toBe("lower than district ($58,300)");
  });
  it("says same when equal", () => {
    expect(compareText(0.4, 0.4, "share")).toBe("same as district (40.0%)");
  });
  it("says same when the values differ only below display precision", () => {
    expect(compareText(0.40001, 0.4, "share")).toBe("same as district (40.0%)");
  });
  it("returns an empty string when either side is missing", () => {
    expect(compareText(null, 0.4, "share")).toBe("");
    expect(compareText(0.4, null, "share")).toBe("");
    expect(compareText(undefined, undefined, "share")).toBe("");
  });
});

describe("defuseCsvCell", () => {
  it.each(["=SUM(A1)", "+1+1", "@cmd", "\tcmd", "\rcmd", "-cmd", "- 1"])("prefixes %j", (value) => {
    expect(defuseCsvCell(value)).toBe(`'${value}`);
  });
  it.each(["-12.5", "-$12,500", "-.5", "-3"])("leaves negative number %j alone", (value) => {
    expect(defuseCsvCell(value)).toBe(value);
  });
  it.each(["", "Columbus Ward 01", "41.0%", "a=b", "12", "'quoted"])("leaves %j alone", (value) => {
    expect(defuseCsvCell(value)).toBe(value);
  });
});

describe("parseDossierParams", () => {
  it("handles an empty query", () => {
    expect(parseDossierParams("")).toEqual({ district: null, contests: [] });
    expect(parseDossierParams("?")).toEqual({ district: null, contests: [] });
  });
  it("reads the district alone", () => {
    expect(parseDossierParams("?district=9")).toEqual({ district: "9", contests: [] });
  });
  it("treats a blank district as none", () => {
    expect(parseDossierParams("?district=%20%20")).toEqual({ district: null, contests: [] });
  });
  it("splits contests on commas and trims whitespace and empties", () => {
    const parsed = parseDossierParams("?district=9&contests=a%3Ab%2C%20c%20%2C%2C%20d%3Ae");
    expect(parsed).toEqual({ district: "9", contests: ["a:b", "c", "d:e"] });
  });
  it("merges repeated contests parameters", () => {
    expect(parseDossierParams("?district=1&contests=a,b&contests=c")).toEqual({
      district: "1", contests: ["a", "b", "c"],
    });
  });
  it("drops contests made only of separators", () => {
    expect(parseDossierParams("?contests=,%20,")).toEqual({ district: null, contests: [] });
  });
});

describe("manual notes storage", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("emptyManualNotes has blank fields and one blank slot per party", () => {
    const notes = emptyManualNotes();
    expect(notes.preparedBy).toBe("");
    expect(notes.stateTotals).toEqual({});
    expect(notes.repOverrides).toEqual({});
    expect(notes.subareaNotes).toEqual({});
    expect(Object.keys(notes.partyRegistration)).toEqual([...PARTY_REGISTRATION_KEYS]);
    expect(Object.values(notes.partyRegistration).every((v) => v === "")).toBe(true);
  });

  it("emptyManualNotes returns independent objects", () => {
    const a = emptyManualNotes();
    a.partyRegistration.Democrats = "10";
    expect(emptyManualNotes().partyRegistration.Democrats).toBe("");
  });

  it("returns empty notes when nothing is stored", () => {
    expect(loadManualNotes("9")).toEqual(emptyManualNotes());
  });

  it("round-trips saved notes per district", () => {
    const notes = emptyManualNotes();
    notes.preparedBy = "A. Analyst";
    notes.femaleShare = "51%";
    notes.partyRegistration.Democrats = "12,000";
    notes.stateTotals["2016-primary"] = { counts: { Clinton: "100" }, total: "150", pcts: { Clinton: "66.7%" } };
    notes.repOverrides.state_house = "Dana Cole";
    notes.subareaNotes["COLUMBUS 01-A"] = { femaleShare: "50%", notes: "Near campus" };
    saveManualNotes("9", notes);
    expect(loadManualNotes("9")).toEqual(notes);
    expect(loadManualNotes("1")).toEqual(emptyManualNotes());
  });

  it("recovers from corrupt JSON", () => {
    window.localStorage.setItem("precinctmap:dossier:manual:9", "{not json");
    expect(loadManualNotes("9")).toEqual(emptyManualNotes());
  });

  it("recovers from JSON that is not an object", () => {
    window.localStorage.setItem("precinctmap:dossier:manual:9", "[1,2]");
    expect(loadManualNotes("9")).toEqual(emptyManualNotes());
    window.localStorage.setItem("precinctmap:dossier:manual:9", "42");
    expect(loadManualNotes("9")).toEqual(emptyManualNotes());
  });

  it("ignores fields of the wrong type and keeps every party slot", () => {
    window.localStorage.setItem(
      "precinctmap:dossier:manual:9",
      JSON.stringify({ preparedBy: 5, femaleShare: "51%", partyRegistration: { Green: "30", Bad: 1 } }),
    );
    const notes = loadManualNotes("9");
    expect(notes.preparedBy).toBe("");
    expect(notes.femaleShare).toBe("51%");
    expect(notes.partyRegistration.Green).toBe("30");
    expect(notes.partyRegistration.Democrats).toBe("");
    expect("Bad" in notes.partyRegistration).toBe(false);
  });
});

describe("sample fixtures", () => {
  it("catalog lists districts 9 and 1", () => {
    expect(SAMPLE_CATALOG.districts.map((d) => d.feature_id)).toEqual(["9", "1"]);
  });

  it("dossier district matches the catalog entry", () => {
    expect(SAMPLE_DOSSIER.district).toEqual(SAMPLE_CATALOG.districts[0]);
  });

  it("allocated precinct votes sum to each contest's district counts", () => {
    for (const contest of SAMPLE_DOSSIER.selected_contests) {
      const sums = contest.choices.map((_, i) =>
        contest.precinct_rows.reduce((acc, row) => acc + (row.allocated_votes[i] ?? 0), 0),
      );
      expect(sums).toEqual(contest.district_summary.counts);
    }
  });

  it("flags one unreliable census metric", () => {
    const unreliable = Object.values(SAMPLE_DOSSIER.demographics.metrics).filter((m) => !m.reliable);
    expect(unreliable.map((m) => m.metric)).toEqual(["noncitizen_share"]);
  });
});
