// Markdown export of the district dossier: the auto-filled report plus every manual edit.

import { compareText, fmtDec, fmtInt, fmtMetricValue, fmtMoe, fmtPct } from "./format";
import type {
  ContestDossier, DistrictDossier, DossierCensusMetric, DossierPropertyMetric, ManualNotes,
  OverlappingDistrictRep, StateTotalEntry, SubareaContestRow, WardSubarea,
} from "./types";
import { PARTY_REGISTRATION_KEYS } from "./types";

const DASH = "—";
type Metric = DossierCensusMetric | DossierPropertyMetric;

const DEMO_KEYS = [
  "population", "households", "population_density", "median_household_income", "young_adult_share",
  "never_married_share", "bachelors_share", "graduate_share", "white_nh_share", "black_share",
  "hispanic_share", "asian_share", "foreign_born_share", "noncitizen_share", "renter_share",
  "owner_occupied_share", "rent_burdened_share", "low_income_share", "transit_walk_bike_share",
  "work_from_home_share",
];
const HOUSING_KEYS = [
  "likely_rental_share", "likely_rental_unit_share", "llc_owned_share", "median_building_value",
  "median_total_value", "mean_grade_score", "registered_voters", "registered_voters_per_sqmi",
  "registered_voters_per_unit",
];

const cell = (s: string): string => s.replace(/\|/g, "\\|").replace(/\s*\n\s*/g, " ").trim();
const row = (cells: readonly string[]): string => `| ${cells.map(cell).join(" | ")} |`;
const bullet = (label: string, value: string, depth = 0): string => `${"  ".repeat(depth)}- ${label}: ${value}`;
const orDash = (s: string | null | undefined): string => (s?.trim() ? s.trim() : DASH);

function table(head: readonly string[], rows: readonly (readonly string[])[]): string[] {
  return [row(head), row(head.map(() => "---")), ...rows.map(row), ""];
}

/** A number typed by hand ("1,200", "45.5"); null when empty or not a non-negative number. */
function parseNum(s: string | undefined): number | null {
  const t = (s ?? "").replace(/[,\s%]/g, "");
  if (t === "") return null;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** Manual percentages: a bare number gets a % sign, anything else is kept as typed. */
function pctText(s: string | null | undefined): string {
  const t = s?.trim() ?? "";
  if (t === "") return DASH;
  return /^\d+(\.\d+)?$/.test(t) ? `${t}%` : t;
}

function metricText(m: Metric | undefined): string {
  if (!m) return DASH;
  const moe = "moe" in m ? fmtMoe(m.moe, m.kind) : "";
  return `${fmtMetricValue(m.value, m.kind)}${moe ? ` ${moe}` : ""}`;
}

function metricBullets(metrics: Record<string, Metric>, keys: readonly string[]): string[] {
  const out: string[] = [];
  for (const k of keys) {
    const m = metrics[k];
    if (m) out.push(bullet(m.label, metricText(m)));
  }
  return out;
}

function header(d: DistrictDossier, manual: ManualNotes): string[] {
  const s = d.district;
  return [
    `Dossier Prepared By: ${manual.preparedBy.trim()}`, "", `# Columbus City Council ${s.name}`, "",
    bullet("Land area", `${fmtDec(s.land_sqmi, 2)} sq mi`),
    bullet("Precincts", `${fmtInt(s.precinct_count)} (${fmtInt(s.exact_precincts)} entirely inside, ${fmtInt(s.split_precincts)} split)`),
    bullet("Wards", fmtInt(s.ward_count)), "",
  ];
}

function representation(d: DistrictDossier, manual: ManualNotes): string[] {
  const inc = d.representatives.incumbent;
  const who = inc
    ? `${inc.name} (${inc.election_label}, ${fmtInt(inc.votes)} votes${inc.share === null ? "" : `, ${fmtPct(inc.share)}`}${inc.unopposed ? ", unopposed" : ""})`
    : DASH;
  return [
    "### Representation", "", bullet("Incumbent", who),
    ...(manual.incumbentNotes.trim() ? [bullet("Notes", manual.incumbentNotes.trim(), 1)] : []),
    bullet("Term Limit Year", manual.termLimitYear.trim() || DASH), "",
  ];
}

function demographics(d: DistrictDossier, manual: ManualNotes): string[] {
  const dm = d.demographics;
  const body = dm.available
    ? metricBullets(dm.metrics, DEMO_KEYS)
    : [bullet("ACS demographics", "not loaded")];
  const src = dm.release_label ? [bullet("Source", `${dm.release_label} (± at 90% confidence)`)] : [];
  return ["### Demographics", "", ...body, bullet("% are female", pctText(manual.femaleShare)), ...src, ""];
}

function housing(d: DistrictDossier, manual: ManualNotes): string[] {
  const h = d.housing;
  const vacant = manual.vacantUnitsShare.trim() ? pctText(manual.vacantUnitsShare) : fmtPct(h.vacant_units_share);
  const owner = d.demographics.metrics["owner_occupied_share"];
  return [
    "## HOUSING", "",
    bullet("Housing Units", fmtInt(h.total_units)),
    bullet("Vacant Units", vacant),
    bullet("Single Units", `${fmtInt(h.single_units)} (${fmtPct(h.single_unit_share)})`),
    bullet("Multi Units", `${fmtInt(h.multi_units)} (${fmtPct(h.multi_unit_share)})`),
    bullet("2–3 family units", fmtInt(h.two_three_family_units), 1),
    bullet("4+ unit apartment units", fmtInt(h.apartment_units), 1),
    bullet("Affordable Housing", orDash(manual.affordableHousing)),
    ...(owner ? [bullet(owner.label, metricText(owner))] : []),
    ...metricBullets(h.metrics, HOUSING_KEYS), "",
  ];
}

function repLine(r: OverlappingDistrictRep): string {
  const win = r.winner ? `${r.winner}${r.share === null ? "" : ` (${fmtPct(r.share)})`}, ${r.election_label ?? ""}` : "no result";
  const bulk = r.is_bulk ? " (bulk of district)" : "";
  return bullet(r.district_name, `${fmtPct(r.share_of_district)} of district${bulk}: ${win}`, 1);
}

/** One representative group; a hand-typed override or note (`repOverrides[group]`) goes under it. */
function repGroup(title: string, group: string, lines: readonly string[], manual: ManualNotes): string[] {
  const note = manual.repOverrides[group]?.trim();
  return [`- ${title}:`, ...(lines.length > 0 ? lines : [bullet("Not available", DASH, 1)]), ...(note ? [bullet("Notes", note, 1)] : [])];
}

function representatives(d: DistrictDossier, manual: ManualNotes): string[] {
  const r = d.representatives;
  const county = r.county_legislators.map((c) =>
    bullet(c.seat, `${c.winner}${c.share === null ? "" : ` (${fmtPct(c.share)})`}, ${c.election_label}`, 1));
  return [
    "## REPRESENTATIVES", "",
    ...repGroup("County Legislators", "county", county, manual),
    ...repGroup("OH State House", "state_house", r.state_house.map(repLine), manual),
    ...repGroup("OH Senate", "state_senate", r.state_senate.map(repLine), manual),
    ...repGroup("US House of Representatives", "us_house", r.us_house.map(repLine), manual),
    ...r.notes.map((n) => `- Note: ${n}`), "",
  ];
}

function voterInfo(d: DistrictDossier, manual: ManualNotes): string[] {
  const t = d.turnout;
  const primary = t.elections.find((e) => e.election_type === "primary" && e.parties.length > 0);
  const ballots = primary
    ? primary.parties.map((p) => bullet(p.label, fmtInt(p.ballots), 1))
    : [bullet("Not available", DASH, 1)];
  const reg = PARTY_REGISTRATION_KEYS.map((k) => bullet(k, orDash(manual.partyRegistration[k]), 1));
  const history = t.elections.map((e) => [
    e.label, fmtInt(e.registered), fmtInt(e.ballots_cast), fmtPct(e.turnout), fmtPct(e.county_turnout),
    fmtPct(e.district_share_of_county_ballots),
  ]);
  return [
    "## VOTER INFORMATION", "",
    "- Party Registration:", ...reg,
    bullet("Registered Voters", `${fmtInt(t.latest_registered)}${t.latest_election_label ? ` (${t.latest_election_label})` : ""}`),
    `- Primary Party Ballots${primary ? ` (${primary.label})` : ""}:`, ...ballots, "",
    "### Voter Turnout History", "",
    ...table(["Election", "Registered", "Ballots cast", "District turnout", "County turnout", "District share of county ballots"], history),
  ];
}

function stateCells(c: ContestDossier, e: StateTotalEntry | undefined): { counts: string[]; pcts: string[]; total: string } {
  const entered = c.choices.map((ch) => parseNum(e?.counts[ch.choice_id]));
  const sum = entered.every((n) => n !== null) ? entered.reduce<number>((a, n) => a + n, 0) : null;
  const total = parseNum(e?.total) ?? sum;
  const pcts = c.choices.map((ch, i) => {
    const n = entered[i];
    if (n !== null && n !== undefined && total !== null && total > 0) return fmtPct(n / total);
    return e?.pcts[ch.choice_id]?.trim() ?? "";
  });
  return { counts: c.choices.map((ch) => e?.counts[ch.choice_id]?.trim() ?? ""), pcts, total: total === null ? (e?.total.trim() ?? "") : fmtInt(total) };
}

function summaryTable(c: ContestDossier, manual: ManualNotes): string[] {
  const dist = c.district_summary;
  const cty = c.county_summary;
  const st = stateCells(c, manual.stateTotals[c.contest_id]);
  const names = c.choices.map((ch) => (ch.party ? `${ch.name} (${ch.party})` : ch.name));
  const pctRow = (label: string, shares: readonly (number | null)[], total: number): string[] =>
    [label, ...shares.map((s) => fmtPct(s)), total > 0 ? "100.0%" : DASH];
  return table(["Level", ...names, "Total"], [
    ["District count", ...dist.counts.map(fmtInt), fmtInt(dist.total)],
    pctRow("District %", dist.shares, dist.total),
    ["Franklin County count", ...cty.counts.map(fmtInt), fmtInt(cty.total)],
    pctRow("Franklin County %", cty.shares, cty.total),
    ["State count", ...st.counts, st.total],
    ["State count %", ...st.pcts, st.pcts.some((p) => p !== "") ? "100.0%" : ""],
  ]);
}

function precinctTable(c: ContestDossier): string[] {
  const rows = c.precinct_rows.filter((r) => r.on_ballot);
  const sums = c.choices.map((_, i) => rows.reduce((a, r) => a + (r.allocated_votes[i] ?? 0), 0));
  const body = rows.map((r) => [
    r.precinct, r.ward_name ?? DASH, r.split_share < 0.9999 ? fmtPct(r.split_share) : "Whole",
    ...c.choices.map((_, i) => fmtDec(r.allocated_votes[i], r.method === "exact" ? 0 : 1)),
    fmtDec(r.allocated_total, r.method === "exact" ? 0 : 1), fmtPct(r.district_share),
  ]);
  const total = ["**Total**", "", "", ...sums.map((n) => `**${fmtInt(n)}**`), `**${fmtInt(sums.reduce((a, n) => a + n, 0))}**`, "**100.0%**"];
  const off = c.precinct_rows.length - rows.length;
  return [
    ...table(["Precinct", "Ward", "Split", ...c.choices.map((ch) => ch.name), "Total", "% of District"], [...body, total]),
    ...(off > 0 ? [`_${off} precinct(s) in the district were not on this ballot and are omitted._`, ""] : []),
    "_Split precincts are shown as allocated votes (by 2020 census block population); totals reconcile with the District count._", "",
  ];
}

function contestSection(c: ContestDossier, manual: ManualNotes): string[] {
  const notes = [
    ...(c.retroactive ? ["Boundaries applied retroactively: this election predates the boundary set used."] : []),
    ...c.notes,
  ];
  return [
    `### ${c.slot_label ? `${c.slot_label}: ` : ""}${c.contest_name}`, "",
    `${c.election_label}${c.certified ? " (certified)" : ""}${c.party ? ` · ${c.party} ballot` : ""}`, "",
    ...notes.map((n) => `- Note: ${n}`), ...(notes.length > 0 ? [""] : []),
    ...summaryTable(c, manual),
    "_State counts are entered by hand; the State count % is calculated from them._", "",
    `#### Precinct breakdown`, "", ...precinctTable(c),
    `Source: ${c.source_file} (sha256 ${c.source_sha256.slice(0, 12)})`, "",
  ];
}

function wardBullets(w: WardSubarea, d: DistrictDossier, manual: ManualNotes): string[] {
  const dm = d.demographics.metrics;
  const note = manual.subareaNotes[`ward:${w.ward_id}`];
  const dens = compareText(w.demographics["population_density"], dm["population_density"]?.value, "density");
  const single = compareText(w.housing["single_unit_share"], d.housing.single_unit_share, "share");
  const multi = compareText(w.housing["multi_unit_share"], d.housing.multi_unit_share, "share");
  const line = (label: string, v: number | null | undefined, kind: string, cmp: string): string =>
    bullet(label, `${fmtMetricValue(v, kind)}${cmp ? ` — ${cmp}` : ""}`);
  return [
    `- Precincts in district: ${w.precincts_in_district} of ${w.total_precincts_in_ward}${w.partial_in_district ? " (ward only partly in district)" : ""}`,
    line("Population", w.demographics["population"], "count", ""),
    line("Density", w.demographics["population_density"], "density", dens),
    line("Single-unit housing", w.housing["single_unit_share"], "share", single),
    line("Multi-unit housing", w.housing["multi_unit_share"], "share", multi),
    ...(note?.femaleShare?.trim() ? [bullet("% are female", pctText(note.femaleShare))] : []),
    ...(note?.affordableHousing?.trim() ? [bullet("Affordable Housing", note.affordableHousing.trim())] : []),
    ...(note?.notes?.trim() ? [bullet("Notes", note.notes.trim())] : []), "",
  ];
}

function wardContest(c: SubareaContestRow): string[] {
  const rows = c.choices.map((n, i) => [
    n, fmtInt(c.area_counts[i]), fmtPct(c.area_shares[i]), fmtInt(c.district_counts[i]),
    fmtPct(c.district_shares[i]), fmtPct(c.candidate_district_shares[i]),
  ]);
  rows.push(["**Total**", fmtInt(c.area_total), c.area_total > 0 ? "100.0%" : DASH, fmtInt(c.district_total),
    c.district_total > 0 ? "100.0%" : DASH, fmtPct(c.total_district_share)]);
  const head = ["Choice", "Area count", "Area %", "District count", "District %", "District Share %"];
  return [`#### ${c.contest_name} — ${c.election_label}`, "", ...table(head, rows)];
}

function wardSection(w: WardSubarea, d: DistrictDossier, manual: ManualNotes): string[] {
  return [`### ${w.ward_name}`, "", ...wardBullets(w, d, manual), ...w.contests.flatMap(wardContest)];
}

function sources(d: DistrictDossier): string[] {
  const lines = d.sources.map((s) => bullet(s.category, `${s.label} — ${s.filename}${s.sha256 ? ` (sha256 ${s.sha256.slice(0, 12)})` : ""}`));
  const notes = [...d.representatives.notes, ...d.demographics.notes, ...d.housing.notes];
  return ["## SOURCES & NOTES", "", ...lines, ...notes.map((n) => `- Note: ${n}`), ""];
}

export function renderDossierMarkdown(dossier: DistrictDossier, manual: ManualNotes): string {
  const contests = dossier.selected_contests.flatMap((c) => contestSection(c, manual));
  const wards = dossier.subareas.wards.flatMap((w) => wardSection(w, dossier, manual));
  return [
    ...header(dossier, manual), "## BACKGROUND RESEARCH", "",
    ...representation(dossier, manual), ...demographics(dossier, manual),
    ...housing(dossier, manual), ...representatives(dossier, manual), ...voterInfo(dossier, manual),
    "## ELECTION RESULTS", "", ...contests,
    "## SUB-DISTRICT BREAKDOWNS (WARDS)", "", ...wards, ...sources(dossier),
  ].join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
}
