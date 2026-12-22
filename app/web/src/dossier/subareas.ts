// Sub-district breakdowns: ward cards, precinct cards, and the all-precincts comparison table.

import { compact, el } from "../ui/dom";
import { compareText, fmtInt, fmtMetricValue, fmtPct } from "./format";
import { renderAllPrecinctsTable } from "./subarea-table";
import type {
  DistrictDossier, ManualNotes, PrecinctSubarea, SubareaContestRow,
  SubareaManualNote, SubareaTurnoutRow, WardSubarea,
} from "./types";

type ViewMode = "ward" | "precinct" | "table";
type ManualField = "femaleShare" | "affordableHousing";
type UpdateNote = (noteKey: string, field: ManualField, value: string) => void;

interface SubareaCardData {
  noteKey: string;
  title: string;
  badges: (Node | string)[];
  demographics: Record<string, number | null>;
  housing: Record<string, number | null>;
  turnout: SubareaTurnoutRow[];
  contests: SubareaContestRow[];
}

const SPLIT_EPS = 0.9999;
const DASH = "—";

const DEMO_SPECS: readonly [string, string, string][] = [
  ["Density", "population_density", "density"],
  ["White (non-Hispanic)", "white_nh_share", "share"],
  ["Black (non-Hispanic)", "black_share", "share"],
  ["Hispanic / Latino", "hispanic_share", "share"],
  ["Asian (non-Hispanic)", "asian_share", "share"],
  ["BA+ share", "bachelors_share", "share"],
  ["Foreign-born", "foreign_born_share", "share"],
  ["Non-citizen", "noncitizen_share", "share"],
  ["Median household income", "median_household_income", "currency"],
  ["Below 200% poverty", "low_income_share", "share"],
];

const isNum = (v: number | null | undefined): v is number => typeof v === "number" && Number.isFinite(v);

function ownerOccupied(demo: Record<string, number | null | undefined>): number | null {
  const direct = demo["owner_occupied_share"];
  if (isNum(direct)) return direct;
  const renter = demo["renter_share"];
  return isNum(renter) ? 1 - renter : null;
}

function kvRow(label: string, valueText: string, hint: string): HTMLElement {
  return el(
    "div", { class: "kv-row" },
    el("dt", {}, label),
    el("dd", {}, valueText, hint ? " " : null, hint ? el("span", { class: "comparison-hint" }, hint) : null),
  );
}

function countShareHint(areaVal: number | null | undefined, distVal: number | null | undefined): string {
  if (!isNum(areaVal) || !isNum(distVal) || distVal <= 0) return "";
  return `${fmtPct(areaVal / distVal)} of district (${fmtInt(distVal)})`;
}

function manualRow(
  label: string, value: string, placeholder: string, ariaLabel: string, cls: string,
  onChange: (next: string) => void,
): HTMLElement {
  const input = el("input", { type: "text", class: cls, value, placeholder, "aria-label": ariaLabel });
  input.value = value;
  input.addEventListener("input", () => { onChange(input.value); });
  return el(
    "div", { class: "kv-row" },
    el("dt", {}, label, " ", el("span", { class: "manual-tag" }, "Manual")),
    el("dd", {}, input),
  );
}

function renderDemographicsBlock(
  card: SubareaCardData, dossier: DistrictDossier, note: SubareaManualNote, onUpdate: UpdateNote,
): HTMLElement {
  const dm = dossier.demographics.metrics;
  const distPop = dm["population"]?.value ?? null;
  const distRenter = dm["renter_share"]?.value;
  const distOwner = dm["owner_occupied_share"]?.value ?? (isNum(distRenter) ? 1 - distRenter : null);
  const areaOwner = ownerOccupied(card.demographics);

  const rows: HTMLElement[] = [
    kvRow("Population", fmtInt(card.demographics["population"]), countShareHint(card.demographics["population"], distPop)),
    ...DEMO_SPECS.map(([label, key, kind]) => {
      const av = card.demographics[key] ?? null;
      const dv = dm[key]?.value ?? null;
      return kvRow(label, fmtMetricValue(av, kind), compareText(av, dv, kind));
    }),
    kvRow("Owner-occupied", fmtPct(areaOwner), compareText(areaOwner, distOwner, "share")),
    manualRow(
      "% Female", note.femaleShare ?? "", "e.g. 51.2%", `${card.title} % Female`,
      "manual-input manual-input-num", (v) => { onUpdate(card.noteKey, "femaleShare", v); },
    ),
  ];
  return el("div", { class: "subarea-block" }, el("h4", {}, "Demographics"), el("dl", { class: "kv-list" }, ...rows));
}

function renderHousingBlock(
  card: SubareaCardData, dossier: DistrictDossier, note: SubareaManualNote, onUpdate: UpdateNote,
): HTMLElement {
  const dh = dossier.housing;
  const areaUnits = card.housing["housing_units"] ?? card.housing["total_units"] ?? null;
  const distUnits = dh.total_units ?? dh.metrics["housing_units"]?.value ?? null;
  const areaSingle = card.housing["single_unit_share"] ?? null;
  const areaMulti = card.housing["multi_unit_share"] ?? null;
  const areaRental = card.housing["likely_rental_unit_share"] ?? null;
  const distRental = dh.metrics["likely_rental_unit_share"]?.value ?? null;
  const areaValue = card.housing["median_total_value"] ?? null;
  const distValue = dh.metrics["median_total_value"]?.value ?? null;

  const rows: HTMLElement[] = [
    kvRow("Housing units", fmtInt(areaUnits), countShareHint(areaUnits, distUnits)),
    kvRow("Single units %", fmtPct(areaSingle), compareText(areaSingle, dh.single_unit_share, "share")),
    kvRow("Multi units %", fmtPct(areaMulti), compareText(areaMulti, dh.multi_unit_share, "share")),
    kvRow("Likely rental units %", fmtPct(areaRental), compareText(areaRental, distRental, "share")),
    kvRow("Median total home value", fmtMetricValue(areaValue, "currency"), compareText(areaValue, distValue, "currency")),
    manualRow(
      "Affordable housing", note.affordableHousing ?? "", "Add units or notes…",
      `${card.title} affordable housing`, "manual-input manual-input-inline",
      (v) => { onUpdate(card.noteKey, "affordableHousing", v); },
    ),
  ];
  return el("div", { class: "subarea-block" }, el("h4", {}, "Housing"), el("dl", { class: "kv-list" }, ...rows));
}

function renderTurnoutTable(rows: readonly SubareaTurnoutRow[]): HTMLElement {
  if (rows.length === 0) return el("p", { class: "section-note" }, "No turnout history available for this area.");
  const head = el("thead", {}, el(
    "tr", {},
    el("th", { scope: "col" }, "Election"),
    el("th", { scope: "col", class: "num" }, "Registered"),
    el("th", { scope: "col", class: "num" }, "Ballots Cast"),
    el("th", { scope: "col", class: "num" }, "Turnout %"),
    el("th", { scope: "col", class: "num" }, "% of District Ballots"),
  ));
  const bodyRows = rows.map((r) => el(
    "tr", {},
    el("th", { scope: "row" }, r.label),
    el("td", { class: "num" }, fmtInt(r.registered)),
    el("td", { class: "num" }, fmtInt(r.ballots_cast)),
    el("td", { class: "num" }, fmtPct(r.turnout)),
    el("td", { class: "num" }, fmtPct(r.district_share_of_ballots)),
  ));
  return el("div", { class: "table-wrap" }, el("table", { class: "dossier-table" }, head, el("tbody", {}, ...bodyRows)));
}

function metricTableRow(label: string, values: readonly string[], total: string): HTMLTableRowElement {
  return el("tr", {}, el("th", { scope: "row" }, label), ...values.map((v) => el("td", { class: "num" }, v)), el("td", { class: "num" }, total));
}

function renderContestTable(c: SubareaContestRow): HTMLElement {
  const head = el("thead", {}, el(
    "tr", {},
    el("th", { scope: "col" }, "Metric"),
    ...c.choices.map((ch) => el("th", { scope: "col", class: "num" }, ch)),
    el("th", { scope: "col", class: "num" }, "Total"),
  ));
  const body = el(
    "tbody", {},
    metricTableRow("Area count", c.choices.map((_, i) => fmtInt(c.area_counts[i])), fmtInt(c.area_total)),
    metricTableRow("Area %", c.choices.map((_, i) => fmtPct(c.area_shares[i])), c.area_total > 0 ? "100.0%" : DASH),
    metricTableRow("District count", c.choices.map((_, i) => fmtInt(c.district_counts[i])), fmtInt(c.district_total)),
    metricTableRow("District %", c.choices.map((_, i) => fmtPct(c.district_shares[i])), c.district_total > 0 ? "100.0%" : DASH),
    metricTableRow("District Share %", c.choices.map((_, i) => fmtPct(c.candidate_district_shares[i])), fmtPct(c.total_district_share)),
  );
  return el(
    "div", { class: "subarea-block" },
    el("h5", {}, `${c.contest_name} (${c.election_label})`),
    el("div", { class: "table-wrap" }, el("table", { class: "dossier-table" }, head, body)),
  );
}

function renderSubareaCard(
  card: SubareaCardData, dossier: DistrictDossier, manual: ManualNotes, onUpdate: UpdateNote,
): HTMLDetailsElement {
  const note = manual.subareaNotes[card.noteKey] ?? {};
  const summary = el("summary", { class: "subarea-summary" }, el("strong", {}, card.title), el("span", { class: "badge-row" }, ...card.badges));
  const grid = el(
    "div", { class: "subarea-grid" },
    renderDemographicsBlock(card, dossier, note, onUpdate),
    renderHousingBlock(card, dossier, note, onUpdate),
  );
  const voter = el("div", { class: "subarea-block" }, el("h4", {}, "Voter information"), renderTurnoutTable(card.turnout), ...card.contests.map(renderContestTable));
  return el("details", { class: "subarea-card" }, summary, el("div", { class: "subarea-body" }, grid, voter));
}

function wardToCard(w: WardSubarea): SubareaCardData {
  const countLabel = `${w.precincts_in_district} ${w.precincts_in_district === 1 ? "precinct" : "precincts"}`;
  const badges = compact(
    el("span", { class: "badge" }, countLabel),
    w.partial_in_district ? el("span", { class: "partial-badge" }, `Partial ward (${w.precincts_in_district}/${w.total_precincts_in_ward})`) : null,
  );
  return { noteKey: `ward:${w.ward_id}`, title: w.ward_name, badges, demographics: w.demographics, housing: w.housing, turnout: w.turnout, contests: w.contests };
}

function precinctToCard(p: PrecinctSubarea): SubareaCardData {
  const badges = compact(
    p.ward_name ? el("span", { class: "badge" }, p.ward_name) : null,
    p.split_share < SPLIT_EPS ? el("span", { class: "split-badge" }, `${fmtPct(p.split_share)} split`) : null,
  );
  return { noteKey: `precinct:${p.precinct}`, title: p.precinct, badges, demographics: p.demographics, housing: p.housing, turnout: p.turnout, contests: p.contests };
}

function filterCards(dossier: DistrictDossier, mode: "ward" | "precinct", query: string): SubareaCardData[] {
  const q = query.trim().toLowerCase();
  if (mode === "ward") {
    return dossier.subareas.wards
      .filter((w) => !q || w.ward_name.toLowerCase().includes(q) || w.precincts.some((p) => p.toLowerCase().includes(q)))
      .map(wardToCard);
  }
  return dossier.subareas.precincts
    .filter((p) => !q || p.precinct.toLowerCase().includes(q) || (p.ward_name ?? "").toLowerCase().includes(q))
    .map(precinctToCard);
}

function buildTabs(active: ViewMode, onSelect: (mode: ViewMode) => void): HTMLElement {
  const items: readonly [ViewMode, string][] = [["ward", "By Ward"], ["precinct", "By Precinct"], ["table", "All-Precincts Table"]];
  return el(
    "div", { class: "subarea-tabs", role: "tablist", "aria-label": "Sub-district view" },
    ...items.map(([mode, label]) => {
      const selected = mode === active;
      const btn = el("button", { type: "button", role: "tab", class: selected ? "active" : undefined, "aria-selected": selected ? "true" : "false" }, label);
      btn.addEventListener("click", () => { onSelect(mode); });
      return btn;
    }),
  );
}

function setAllDetailsOpen(container: HTMLElement, open: boolean): void {
  for (const node of container.querySelectorAll("details.subarea-card")) {
    if (node instanceof HTMLDetailsElement) node.open = open;
  }
}

function buildExpandControls(content: HTMLElement): HTMLElement {
  const expandBtn = el("button", { type: "button", class: "btn btn-quiet" }, "Expand all");
  const collapseBtn = el("button", { type: "button", class: "btn btn-quiet" }, "Collapse all");
  expandBtn.addEventListener("click", () => { setAllDetailsOpen(content, true); });
  collapseBtn.addEventListener("click", () => { setAllDetailsOpen(content, false); });
  return el("div", { class: "badge-row" }, expandBtn, collapseBtn);
}

export function renderSubareasSection(
  dossier: DistrictDossier, manual: ManualNotes, onManualChange: (next: ManualNotes) => void,
): HTMLElement {
  let mode: ViewMode = "ward";
  let query = "";
  let latestManual = manual;

  const updateNote: UpdateNote = (noteKey, field, value) => {
    const nextNote: SubareaManualNote = { ...(latestManual.subareaNotes[noteKey] ?? {}), [field]: value };
    latestManual = { ...latestManual, subareaNotes: { ...latestManual.subareaNotes, [noteKey]: nextNote } };
    onManualChange(latestManual);
  };

  const tabsHost = el("div");
  const search = el("input", { type: "search", class: "subarea-search", placeholder: "Filter wards or precincts…", "aria-label": "Filter sub-district cards" });
  const content = el("div", { class: "subarea-list" });
  const expandGroup = buildExpandControls(content);

  const renderContent = (): void => {
    const currentMode = mode;
    tabsHost.replaceChildren(buildTabs(currentMode, (next) => { mode = next; renderContent(); }));
    search.hidden = currentMode === "table";
    expandGroup.hidden = currentMode === "table";
    if (currentMode === "table") { content.replaceChildren(renderAllPrecinctsTable(dossier)); return; }
    search.placeholder = currentMode === "ward" ? "Filter wards or precincts…" : "Filter precincts or wards…";
    const cards = filterCards(dossier, currentMode, query);
    content.replaceChildren(
      ...(cards.length === 0 ? [el("p", { class: "section-note" }, "No matching areas found.")] : cards.map((c) => renderSubareaCard(c, dossier, latestManual, updateNote))),
    );
  };

  search.addEventListener("input", () => { query = search.value; renderContent(); });
  renderContent();

  return el(
    "section", { class: "dossier-section" },
    el("p", { class: "section-eyebrow" }, "Wards & precincts"),
    el("h2", { class: "section-title" }, "Sub-district breakdowns"),
    el("p", { class: "section-note" }, "Columbus wards group precincts into neighborhood-scale areas. Partial wards show only their in-district precincts; split precincts reflect district-allocated voter totals."),
    el("div", { class: "subarea-controls" }, tabsHost, search, expandGroup),
    content,
  );
}
