// Dossier report overview: header, background research, demographics, housing, and representatives.

import { compact, el } from "../ui/dom";
import {
  fmtCurrency, fmtDec, fmtDensity, fmtInt, fmtMetricValue, fmtMoe, fmtPct, fmtShareWithMoe,
} from "./format";
import type {
  CountyLegislatorRep, DistrictDossier, DossierCensusMetric, DossierDemographics,
  DossierGradeCount, DossierHousing, DossierRepresentatives, ManualNotes, OverlappingDistrictRep,
} from "./types";

type ManualUpdater = (patch: Partial<ManualNotes>) => void;

function manualField(
  value: string, placeholder: string, ariaLabel: string, tagText: string,
  onInput: (val: string) => void, extraClass = "manual-input-inline",
): HTMLElement {
  const input = el("input", {
    type: "text", class: `manual-input ${extraClass}`.trim(), value, placeholder, "aria-label": ariaLabel,
  });
  input.value = value;
  input.addEventListener("input", () => { onInput(input.value); });
  return el("span", { class: "manual-field" }, input, el("span", { class: "manual-tag" }, tagText));
}

function kvRow(label: string, ...values: (Node | string | null | undefined)[]): HTMLElement {
  return el("div", { class: "kv-row" }, el("dt", {}, label), el("dd", {}, ...compact(...values)));
}

function winnerSummary(label: string | null, votes: number | null, share: number | null): string {
  const parts: string[] = [];
  if (label) parts.push(label);
  if (votes !== null) parts.push(`${fmtInt(votes)} votes${share !== null ? ` (${fmtPct(share)})` : ""}`);
  return parts.join(" · ");
}

function renderNotes(notes: readonly string[], sourceFile: string | null, asOf?: string | null): HTMLElement[] {
  const out = notes.map((note) => el("p", { class: "section-note" }, note));
  if (sourceFile) out.push(el("p", { class: "section-note" }, `Source: ${sourceFile}${asOf ? ` (as of ${asOf})` : ""}`));
  return out;
}

function factCard(label: string, value: string, sub?: string | null): HTMLElement {
  return el("div", { class: "fact-card" }, ...compact(
    el("span", { class: "fact-label" }, label),
    el("span", { class: "fact-value" }, value),
    sub ? el("span", { class: "fact-sub" }, sub) : null,
  ));
}

function renderHeader(dossier: DistrictDossier, manual: ManualNotes, update: ManualUpdater): HTMLElement {
  const d = dossier.district;
  const preparedField = manualField(
    manual.preparedBy, "Your name or organization", "Dossier prepared by", "Manual",
    (preparedBy) => { update({ preparedBy }); },
  );
  const preparedRow = el("div", { class: "prepared-by-row" },
    el("span", { class: "manual-field" }, el("span", {}, "Dossier Prepared By:"), preparedField),
  );
  const landVal = d.land_sqmi !== null ? `${fmtDec(d.land_sqmi, 2)} sq mi` : "—";
  const facts = el("div", { class: "quick-facts" },
    factCard("Land area", landVal),
    factCard("Precincts", fmtInt(d.precinct_count), `${d.exact_precincts} exact, ${d.split_precincts} split`),
    factCard("Wards", fmtInt(d.ward_count)),
    factCard("Registered voters", fmtInt(dossier.turnout.latest_registered), dossier.turnout.latest_election_label),
  );
  return el("header", { class: "dossier-header" },
    preparedRow, el("h1", { class: "dossier-title" }, `Columbus City Council ${d.name}`), facts,
  );
}

function renderRepresentationBlock(
  reps: DossierRepresentatives, manual: ManualNotes, update: ManualUpdater,
): HTMLElement[] {
  const inc = reps.incumbent;
  const parts: (Node | string | null)[] = inc
    ? [
        el("strong", {}, inc.name),
        el("span", { class: "badge" }, winnerSummary(inc.election_label, inc.votes, inc.share)),
        inc.unopposed ? el("span", { class: "unopposed-badge" }, "Unopposed") : null,
      ]
    : [el("span", { class: "rep-meta" }, "No council election result in store")];
  parts.push(manualField(
    manual.incumbentNotes, "Add status (e.g. not running for reelection)",
    "Incumbent status notes", "Manual", (incumbentNotes) => { update({ incumbentNotes }); },
  ));
  const termLimit = manualField(
    manual.termLimitYear, "Enter year", "Term limit year", "Not in store — enter manually",
    (termLimitYear) => { update({ termLimitYear }); }, "manual-input-inline manual-input-num",
  );
  return [
    el("h3", { class: "subsection-title" }, "The district — representation"),
    el("dl", { class: "kv-list" },
      kvRow("Current incumbent", el("span", { class: "badge-row" }, ...compact(...parts))),
      kvRow("Term limit year", termLimit),
    ),
  ];
}

function renderDemographicsTable(metrics: Record<string, DossierCensusMetric>): HTMLElement {
  const rows = Object.values(metrics).map((m) => el("tr", {},
    el("th", { scope: "row" }, m.label),
    el("td", { class: "num" }, fmtMetricValue(m.value, m.kind)),
    el("td", { class: "num" }, fmtMoe(m.moe, m.kind) || "—"),
    el("td", { class: "num" }, fmtInt(m.n)),
    el("td", {}, m.reliable ? "Reliable" : el("span", { class: "stat-unreliable" }, "High MOE")),
  ));
  const head = el("tr", {},
    el("th", {}, "Metric"), el("th", { class: "num" }, "Value"),
    el("th", { class: "num" }, "± (90% confidence)"), el("th", { class: "num" }, "Base (n)"), el("th", {}, "Reliability"),
  );
  const table = el("table", { class: "dossier-table" }, el("thead", {}, head), el("tbody", {}, ...rows));
  return el("details", { class: "precinct-details" },
    el("summary", {}, "Full ACS demographic profile"),
    el("div", { class: "table-wrap" }, table),
  );
}

function renderDemographicsBlock(
  demo: DossierDemographics, manual: ManualNotes, update: ManualUpdater,
): HTMLElement[] {
  const heading = el("h3", { class: "subsection-title" }, "Demographics");
  if (!demo.available) {
    return [heading, el("div", { class: "status-banner" }, "No ACS demographic release is loaded in the store.")];
  }
  const m = demo.metrics;
  const popMoe = fmtMoe(m.population?.moe, "count");
  const popText = popMoe ? `${fmtInt(m.population?.value)} ${popMoe}` : fmtInt(m.population?.value);
  const raceLine = [
    `White ${fmtPct(m.white_nh_share?.value)}`, `Black ${fmtPct(m.black_share?.value)}`,
    `Hispanic ${fmtPct(m.hispanic_share?.value)}`, `Asian ${fmtPct(m.asian_share?.value)}`,
  ].join(", ");
  const female = manualField(
    manual.femaleShare, "Enter %", "Percent female", "Not in store — enter manually",
    (femaleShare) => { update({ femaleShare }); }, "manual-input-inline manual-input-num",
  );
  const list = el("dl", { class: "kv-list" },
    kvRow("Population", popText),
    kvRow("Density", fmtDensity(m.population_density?.value)),
    kvRow("% are female", female),
    kvRow("% below 200% of the poverty line", fmtShareWithMoe(m.low_income_share?.value, m.low_income_share?.moe)),
    kvRow("% born outside US", fmtShareWithMoe(m.foreign_born_share?.value, m.foreign_born_share?.moe)),
    kvRow("White, Black, Hispanic, Asian", raceLine),
    kvRow("% obtained BA or higher degree", fmtShareWithMoe(m.bachelors_share?.value, m.bachelors_share?.moe)),
  );
  return [heading, list, renderDemographicsTable(m), ...renderNotes(demo.notes, demo.source_file, demo.as_of)];
}

function statCard(
  label: string, value: string, meta?: string | null, moe?: string, unreliable = false,
): HTMLElement {
  return el("div", { class: unreliable ? "stat-card stat-unreliable" : "stat-card" }, ...compact(
    el("span", { class: "stat-label" }, label),
    el("span", { class: "stat-value" }, value),
    moe ? el("span", { class: "stat-moe" }, `${moe} (90% confidence)`) : null,
    meta ? el("span", { class: "stat-meta" }, meta) : null,
    unreliable ? el("span", { class: "stat-unreliable" }, "High MOE") : null,
  ));
}

function renderHousingCards(housing: DossierHousing, demo: DossierDemographics): HTMLElement {
  const ownerOcc = demo.metrics.owner_occupied_share;
  const hm = housing.metrics;
  const nMeta = (n: number | undefined): string | null => (n !== undefined ? `n = ${fmtInt(n)} parcels` : null);
  return el("div", { class: "stat-grid" },
    statCard(
      "Owner-occupied %", fmtPct(ownerOcc?.value),
      ownerOcc ? `ACS (n = ${fmtInt(ownerOcc.n)} households)` : "ACS unavailable",
      fmtMoe(ownerOcc?.moe, "share"), ownerOcc ? !ownerOcc.reliable : false,
    ),
    statCard("Likely rental units %", fmtPct(hm.likely_rental_unit_share?.value), nMeta(hm.likely_rental_unit_share?.n)),
    statCard("LLC-owned %", fmtPct(hm.llc_owned_share?.value), nMeta(hm.llc_owned_share?.n)),
    statCard("Median building value", fmtCurrency(hm.median_building_value?.value), nMeta(hm.median_building_value?.n)),
    statCard("Median total value", fmtCurrency(hm.median_total_value?.value), nMeta(hm.median_total_value?.n)),
    statCard("Grade D or E %", fmtPct(hm.grade_d_or_below_share?.value), nMeta(hm.grade_d_or_below_share?.n)),
  );
}

function renderGradesDetails(grades: readonly DossierGradeCount[]): HTMLElement | null {
  if (grades.length === 0) return null;
  const total = grades.reduce((sum, g) => sum + g.parcels, 0);
  const head = el("tr", {}, el("th", {}, "Grade"), el("th", { class: "num" }, "Parcels"), el("th", { class: "num" }, "Share"));
  const rows = grades.map((g) => el("tr", {},
    el("th", { scope: "row" }, g.grade),
    el("td", { class: "num" }, fmtInt(g.parcels)),
    el("td", { class: "num" }, total > 0 ? fmtPct(g.parcels / total) : "—"),
  ));
  const table = el("table", { class: "dossier-table" }, el("thead", {}, head), el("tbody", {}, ...rows));
  return el("details", { class: "precinct-details" },
    el("summary", {}, `Construction grade counts (${grades.length} grades)`),
    el("div", { class: "table-wrap" }, table),
  );
}

function renderHousingSection(
  housing: DossierHousing, demo: DossierDemographics, manual: ManualNotes, update: ManualUpdater,
): HTMLElement {
  const head = [el("p", { class: "section-eyebrow" }, "Parcel & ACS context"), el("h2", { class: "section-title" }, "Housing")];
  if (!housing.available) {
    return el("section", { class: "dossier-section" }, ...head, el("div", { class: "status-banner" }, "No auditor parcel housing data is loaded in the store."));
  }
  const vacant = manualField(
    manual.vacantUnitsShare, "Enter % or count", "Vacant units", "Not in store — enter manually",
    (vacantUnitsShare) => { update({ vacantUnitsShare }); }, "manual-input-inline manual-input-num",
  );
  const affordable = manualField(
    manual.affordableHousing, "Enter units or notes", "Affordable housing", "Not in store — enter manually",
    (affordableHousing) => { update({ affordableHousing }); },
  );
  const singleText = `${fmtPct(housing.single_unit_share)} (${fmtInt(housing.single_units)} units)`;
  const multiText = `${fmtPct(housing.multi_unit_share)} (${fmtInt(housing.multi_units)} units: ${fmtInt(housing.two_three_family_units)} 2–3 family, ${fmtInt(housing.apartment_units)} 4+ apartment)`;
  const list = el("dl", { class: "kv-list" },
    kvRow("Housing units", fmtInt(housing.total_units)),
    kvRow("Vacant units", vacant),
    kvRow("Single units", singleText),
    kvRow("Multi units", multiText),
    kvRow("Affordable housing", affordable),
  );
  return el("section", { class: "dossier-section" }, ...compact(
    ...head, list, renderHousingCards(housing, demo), renderGradesDetails(housing.grades),
    ...renderNotes(housing.notes, housing.source_file, housing.as_of),
  ));
}

function renderCountyCard(
  items: readonly CountyLegislatorRep[], override: string, onOverride: (val: string) => void,
): HTMLElement {
  const body = items.length > 0
    ? el("ul", { class: "rep-list" }, ...items.map((r) => el("li", { class: "rep-row" },
        el("span", {}, el("strong", {}, r.winner), el("div", { class: "rep-meta" }, r.seat)),
        el("span", { class: "rep-meta" }, winnerSummary(r.election_label, r.votes, r.share)),
      )))
    : el("p", { class: "rep-meta" }, "No county commissioner results in store.");
  return el("div", { class: "rep-card" }, el("h3", {}, "County legislators"), body,
    manualField(override, "Override or notes…", "County legislators notes", "Manual", onOverride),
  );
}

function renderOverlapCard(
  title: string, items: readonly OverlappingDistrictRep[], override: string, onOverride: (val: string) => void,
): HTMLElement {
  const body = items.length > 0
    ? el("ul", { class: "rep-list" }, ...items.map((r) => {
        const left = el("span", { class: "badge-row" }, ...compact(
          el("strong", {}, r.district_name),
          el("span", { class: "rep-meta" }, `${fmtPct(r.share_of_district)} of district`),
          r.is_bulk ? el("span", { class: "bulk-badge" }, "Bulk of district") : null,
        ));
        const summary = winnerSummary(r.election_label, r.votes, r.share);
        const right = r.winner ? (summary ? `${r.winner} · ${summary}` : r.winner) : "No election result in store";
        return el("li", { class: "rep-row" }, left, el("span", { class: "rep-meta" }, right));
      }))
    : el("p", { class: "rep-meta" }, `No overlapping ${title} districts in store.`);
  return el("div", { class: "rep-card" }, el("h3", {}, title), body,
    manualField(override, "Override or notes…", `${title} notes`, "Manual", onOverride),
  );
}

function renderRepresentativesSection(
  reps: DossierRepresentatives, manual: ManualNotes, updateRep: (key: string, value: string) => void,
): HTMLElement {
  const ov = (key: string): string => manual.repOverrides[key] ?? "";
  const grid = el("div", { class: "rep-grid" },
    renderCountyCard(reps.county_legislators, ov("county"), (v) => { updateRep("county", v); }),
    renderOverlapCard("OH State House", reps.state_house, ov("state_house"), (v) => { updateRep("state_house", v); }),
    renderOverlapCard("OH Senate", reps.state_senate, ov("state_senate"), (v) => { updateRep("state_senate", v); }),
    renderOverlapCard("US House of Representatives", reps.us_house, ov("us_house"), (v) => { updateRep("us_house", v); }),
  );
  return el("section", { class: "dossier-section" },
    el("p", { class: "section-eyebrow" }, "Overlapping districts"),
    el("h2", { class: "section-title" }, "Representatives"),
    grid,
    ...renderNotes(reps.notes, null),
  );
}

export function renderOverview(
  dossier: DistrictDossier,
  manual: ManualNotes,
  onManualChange: (next: ManualNotes) => void,
  mapSlot?: HTMLElement | null,
): HTMLElement {
  let current = manual;
  const update: ManualUpdater = (patch) => { current = { ...current, ...patch }; onManualChange(current); };
  const updateRep = (key: string, value: string): void => {
    current = { ...current, repOverrides: { ...current.repOverrides, [key]: value } };
    onManualChange(current);
  };
  const background = el("section", { class: "dossier-section" },
    el("p", { class: "section-eyebrow" }, "Overview"),
    el("h2", { class: "section-title" }, "Background research"),
    ...renderRepresentationBlock(dossier.representatives, manual, update),
    ...renderDemographicsBlock(dossier.demographics, manual, update),
  );
  return el("div", { class: "dossier-overview", style: "display:contents" }, ...compact(
    renderHeader(dossier, manual, update),
    mapSlot,
    background,
    renderHousingSection(dossier.housing, dossier.demographics, manual, update),
    renderRepresentativesSection(dossier.representatives, manual, updateRep),
  ));
}
