// Election Results dossier section: summary comparison table with manual state totals and sortable precinct breakdown.

import { compact, el } from "../ui/dom";
import { fmtDec, fmtInt, fmtPct } from "./format";
import type {
  ContestDossier, ContestPrecinctRow, DistrictDossier, DossierChoice, ManualNotes, StateTotalEntry,
} from "./types";

export { renderVoterInfo } from "./voter-info";

type VoteMode = "allocated" | "raw";
type PrecinctSortKey = "precinct" | "ward" | "split" | "total" | "district_share" | number;
interface PrecinctSort { key: PrecinctSortKey; desc: boolean }

const collator = new Intl.Collator("en-US", { numeric: true, sensitivity: "base" });
const choiceHeader = (ch: DossierChoice, contestParty: string | null): string =>
  ch.party && ch.party !== contestParty ? `${ch.name} (${ch.party})` : ch.name;
const fmtFlexVotes = (v: number): string => {
  const r = Math.round(v * 100) / 100;
  return Number.isInteger(r) ? fmtInt(r) : fmtDec(r, 1);
};

function parseNonNeg(raw: string | undefined): number | null {
  const cleaned = (raw ?? "").trim().replace(/,/g, "");
  const n = cleaned === "" ? Number.NaN : Number(cleaned);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function formatSplitBadge(splitShare: number, weightBasis: string): string {
  const basis = weightBasis.toLowerCase();
  return basis.includes("pop") ? `${fmtPct(splitShare)} pop` : basis.includes("area") ? `${fmtPct(splitShare)} area` : fmtPct(splitShare);
}

function formatMethodLabel(method: string): string {
  return method === "exact" ? "Exact precincts" : method === "allocated" ? "Allocated precincts" : method === "mixed" ? "Mixed (exact + split)" : method;
}

function computeStatePcts(
  choices: readonly DossierChoice[],
  entry: StateTotalEntry,
): { choicePcts: string[]; totalPct: string } {
  const parsed = choices.map((ch) => parseNonNeg(entry.counts[ch.choice_id]));
  const choiceSum = parsed.reduce<number>((acc, val) => acc + (val ?? 0), 0);
  const manualTotal = parseNonNeg(entry.total);
  const denom = manualTotal !== null && manualTotal > 0 ? manualTotal : choiceSum;
  if (parsed.some((val) => val !== null) && choiceSum > 0 && denom > 0) {
    const choicePcts = parsed.map((val) => (val !== null ? fmtPct(val / denom) : "—"));
    return { choicePcts, totalPct: fmtPct(choiceSum / denom) };
  }
  const choicePcts = choices.map((ch) => {
    const saved = entry.pcts[ch.choice_id]?.trim() ?? "";
    return saved !== "" ? saved : "—";
  });
  return { choicePcts, totalPct: "—" };
}

function makeStateNumInput(value: string, label: string, onInput: (val: string) => void): HTMLInputElement {
  const input = el("input", { type: "text", inputmode: "numeric", class: "manual-input manual-input-num", value, placeholder: "Enter manually", "aria-label": label });
  input.addEventListener("input", () => { onInput(input.value); });
  return input;
}

function buildStateSummaryRows(
  contest: ContestDossier,
  getManual: () => ManualNotes,
  setManual: (next: ManualNotes) => void,
): [HTMLTableRowElement, HTMLTableRowElement] {
  const pctCells = contest.choices.map(() => el("td", { class: "num" }, "—"));
  const totalPctCell = el("td", { class: "num" }, "—");
  const getEntry = (): StateTotalEntry =>
    getManual().stateTotals[contest.contest_id] ?? { counts: {}, total: "", pcts: {} };
  const applyPcts = (entry: StateTotalEntry): void => {
    const { choicePcts, totalPct } = computeStatePcts(contest.choices, entry);
    pctCells.forEach((cell, idx) => { cell.textContent = choicePcts[idx] ?? "—"; });
    totalPctCell.textContent = totalPct;
  };
  const saveEntry = (updater: (prev: StateTotalEntry) => StateTotalEntry): void => {
    const cur = getManual();
    const nextEntry = updater(getEntry());
    applyPcts(nextEntry);
    setManual({ ...cur, stateTotals: { ...cur.stateTotals, [contest.contest_id]: nextEntry } });
  };

  const initial = getEntry();
  applyPcts(initial);
  const countCells = contest.choices.map((ch) => el("td", { class: "num" },
    makeStateNumInput(initial.counts[ch.choice_id] ?? "", `State count for ${ch.name}`, (val) => {
      saveEntry((prev) => ({ ...prev, counts: { ...prev.counts, [ch.choice_id]: val } }));
    })));
  const totalCell = el("td", { class: "num" },
    makeStateNumInput(initial.total, `State count total for ${contest.contest_name}`, (val) => {
      saveEntry((prev) => ({ ...prev, total: val }));
    }));
  const labelTh = el("th", { scope: "row" }, "State count ", el("span", { class: "manual-tag" }, "Enter manually"));
  return [
    el("tr", {}, labelTh, ...countCells, totalCell),
    el("tr", {}, el("th", { scope: "row" }, "State count %"), ...pctCells, totalPctCell),
  ];
}

function renderSummaryTable(
  contest: ContestDossier,
  getManual: () => ManualNotes,
  setManual: (next: ManualNotes) => void,
): HTMLElement {
  const dist = contest.district_summary;
  const cty = contest.county_summary;
  const [stateCountRow, statePctRow] = buildStateSummaryRows(contest, getManual, setManual);
  const countRow = (label: string, counts: readonly number[], total: number): HTMLTableRowElement =>
    el("tr", {}, el("th", { scope: "row" }, label),
      ...contest.choices.map((_, idx) => el("td", { class: "num" }, fmtInt(counts[idx]))),
      el("td", { class: "num" }, fmtInt(total)));
  const shareRow = (label: string, shares: readonly (number | null)[], total: number): HTMLTableRowElement =>
    el("tr", {}, el("th", { scope: "row" }, label),
      ...contest.choices.map((_, idx) => el("td", { class: "num" }, fmtPct(shares[idx]))),
      el("td", { class: "num" }, total > 0 ? "100.0%" : "—"));
  const headRow = el("tr", {}, el("th", { scope: "col" }, "Level"),
    ...contest.choices.map((ch) => el("th", { scope: "col", class: "num" }, choiceHeader(ch, contest.party))),
    el("th", { scope: "col", class: "num" }, "Total"));
  const tbody = el("tbody", {},
    countRow("District count", dist.counts, dist.total), shareRow("District %", dist.shares, dist.total),
    countRow("Franklin County count", cty.counts, cty.total), shareRow("Franklin County %", cty.shares, cty.total),
    stateCountRow, statePctRow);
  const otherNote = cty.other_counties.length > 0
    ? el("p", { class: "section-note" }, `Franklin County precincts only; this contest also spans ${cty.other_counties.join(", ")}.`)
    : null;
  return el("div", {}, el("div", { class: "table-wrap" }, el("table", { class: "dossier-table" }, el("thead", {}, headRow), tbody)), otherNote);
}

function renderContestHeader(contest: ContestDossier): HTMLElement {
  const badges = el("span", { class: "badge-row" }, ...compact(
    contest.party ? el("span", { class: "badge" }, `${contest.party} ballot`) : null,
    !contest.certified ? el("span", { class: "unofficial-badge" }, "Unofficial") : null,
    contest.retroactive ? el("span", { class: "retro-badge" }, "Retroactive") : null,
    contest.method ? el("span", { class: "badge" }, formatMethodLabel(contest.method)) : null));
  const sha = contest.source_sha256 !== "" ? contest.source_sha256.slice(0, 12) : "";
  const provenance = el("div", { class: "contest-meta" },
    el("span", {}, contest.source_file), sha !== "" ? el("code", { class: "source-sha" }, sha) : null);
  const left = el("div", {},
    contest.slot_label ? el("span", { class: "contest-slot" }, contest.slot_label) : null,
    el("h3", {}, contest.contest_name),
    el("div", { class: "contest-meta" }, el("span", {}, contest.election_label), badges),
    ...contest.notes.map((note) => el("p", { class: "section-note" }, note)));
  return el("div", { class: "contest-header" }, left, provenance);
}

function numericSortValue(row: ContestPrecinctRow, key: PrecinctSortKey, mode: VoteMode): number | null {
  if (typeof key === "number") return !row.on_ballot ? null : ((mode === "allocated" ? row.allocated_votes[key] : row.raw_votes[key]) ?? 0);
  if (key === "split") return row.split_share;
  if (key === "total") return !row.on_ballot ? null : mode === "allocated" ? row.allocated_total : row.raw_total;
  return key === "district_share" && row.on_ballot ? row.district_share : null;
}

function sortPrecinctRows(rows: readonly ContestPrecinctRow[], sort: PrecinctSort, mode: VoteMode): ContestPrecinctRow[] {
  const dir = sort.desc ? -1 : 1;
  const byPrecinct = (a: ContestPrecinctRow, b: ContestPrecinctRow): number => collator.compare(a.precinct, b.precinct);
  return [...rows].sort((a, b) => {
    if (sort.key === "precinct") return dir * byPrecinct(a, b);
    if (sort.key === "ward") {
      if (a.ward_name === null || b.ward_name === null) return a.ward_name === b.ward_name ? byPrecinct(a, b) : a.ward_name === null ? 1 : -1;
      const cmp = collator.compare(a.ward_name, b.ward_name);
      return cmp === 0 ? byPrecinct(a, b) : dir * cmp;
    }
    const va = numericSortValue(a, sort.key, mode);
    const vb = numericSortValue(b, sort.key, mode);
    if (va === null || vb === null) return va === vb ? byPrecinct(a, b) : va === null ? 1 : -1;
    return va === vb ? byPrecinct(a, b) : dir * (va - vb);
  });
}

function renderPrecinctHead(contest: ContestDossier, sort: PrecinctSort, onSort: (key: PrecinctSortKey) => void): HTMLTableSectionElement {
  const makeTh = (key: PrecinctSortKey, label: string, numeric: boolean): HTMLTableCellElement => {
    const active = sort.key === key;
    const btn = el("button", { type: "button", class: active ? "sort-btn active" : "sort-btn" },
      label, el("span", { "aria-hidden": "true" }, active ? (sort.desc ? "▼" : "▲") : ""));
    btn.addEventListener("click", () => { onSort(key); });
    const ariaSort = active ? (sort.desc ? "descending" : "ascending") : undefined;
    return el("th", { scope: "col", class: numeric ? "num" : undefined, "aria-sort": ariaSort }, btn);
  };
  return el("thead", {}, el("tr", {},
    makeTh("precinct", "Precinct", false), makeTh("ward", "Ward", false), makeTh("split", "Split", true),
    ...contest.choices.map((ch, idx) => makeTh(idx, ch.name, true)),
    makeTh("total", "Total", true), makeTh("district_share", "% of District", true)));
}

function renderPrecinctBodyRow(row: ContestPrecinctRow, choiceCount: number, mode: VoteMode): HTMLTableRowElement {
  const isSplit = row.split_share < 0.9999 || row.method !== "exact";
  const splitNode = isSplit ? el("span", { class: "split-badge" }, formatSplitBadge(row.split_share, row.weight_basis)) : "100%";
  const choiceCells = Array.from({ length: choiceCount }, (_, i) => {
    if (!row.on_ballot) return el("td", { class: "num" }, "—");
    if (mode === "raw") return el("td", { class: "num" }, fmtInt(row.raw_votes[i] ?? 0));
    const val = row.allocated_votes[i] ?? 0;
    return el("td", { class: "num" }, isSplit ? fmtDec(val, 1) : fmtInt(val));
  });
  const totalText = !row.on_ballot ? "—" : mode === "raw" ? fmtInt(row.raw_total) : isSplit ? fmtDec(row.allocated_total, 1) : fmtInt(row.allocated_total);
  return el("tr", { class: isSplit ? "row-allocated" : undefined },
    el("th", { scope: "row" }, row.precinct), el("td", {}, row.ward_name ?? "—"), el("td", { class: "num" }, splitNode),
    ...choiceCells, el("td", { class: "num" }, totalText), el("td", { class: "num" }, row.on_ballot ? fmtPct(row.district_share) : "—"));
}

function renderPrecinctFoot(
  contest: ContestDossier,
  visible: readonly ContestPrecinctRow[],
  mode: VoteMode,
  isFiltered: boolean,
): HTMLTableSectionElement {
  const dist = contest.district_summary;
  const districtRow = el("tr", { class: "total-row" },
    el("th", { scope: "row" }, "District total"), el("td", {}), el("td", { class: "num" }),
    ...contest.choices.map((_, i) => el("td", { class: "num" }, fmtInt(dist.counts[i]))),
    el("td", { class: "num" }, fmtInt(dist.total)), el("td", { class: "num" }, dist.total > 0 ? "100.0%" : "—"));
  if (!isFiltered && mode === "allocated") return el("tfoot", {}, districtRow);

  const sums = contest.choices.map((_, i) =>
    visible.reduce((acc, r) => acc + ((mode === "allocated" ? r.allocated_votes[i] : r.raw_votes[i]) ?? 0), 0));
  const visAllocTotal = visible.reduce((acc, r) => acc + r.allocated_total, 0);
  const visTotal = mode === "allocated" ? visAllocTotal : visible.reduce((acc, r) => acc + r.raw_total, 0);
  const fmtSum = (v: number): string => (mode === "allocated" ? fmtFlexVotes(v) : fmtInt(v));
  const visShare = mode === "allocated" && dist.total > 0 ? fmtPct(visAllocTotal / dist.total) : "—";
  const visibleRow = el("tr", { class: "total-row" },
    el("th", { scope: "row" }, isFiltered ? "Filtered total" : "Whole-precinct total"), el("td", {}), el("td", { class: "num" }),
    ...sums.map((v) => el("td", { class: "num" }, fmtSum(v))),
    el("td", { class: "num" }, fmtSum(visTotal)), el("td", { class: "num" }, visShare));
  return isFiltered ? el("tfoot", {}, visibleRow, districtRow) : el("tfoot", {}, visibleRow);
}

function renderPrecinctBreakdown(contest: ContestDossier): HTMLElement {
  let query = "";
  let mode: VoteMode = "allocated";
  let sort: PrecinctSort = { key: "precinct", desc: false };
  const search = el("input", {
    type: "search", class: "contest-search", placeholder: "Filter by precinct or ward…",
    "aria-label": "Filter precincts by precinct or ward name",
  });
  const allocBtn = el("button", { type: "button", class: "active", "aria-pressed": "true" }, "District allocated votes");
  const rawBtn = el("button", { type: "button", "aria-pressed": "false" }, "Whole-precinct raw votes");
  const table = el("table", { class: "precinct-table" });

  const redraw = (): void => {
    const q = query.trim().toLowerCase();
    const filtered = q === "" ? contest.precinct_rows
      : contest.precinct_rows.filter((r) => r.precinct.toLowerCase().includes(q) || (r.ward_name ?? "").toLowerCase().includes(q));
    const sorted = sortPrecinctRows(filtered, sort, mode);
    const onSort = (key: PrecinctSortKey): void => {
      sort = sort.key === key ? { key, desc: !sort.desc } : { key, desc: key !== "precinct" && key !== "ward" };
      redraw();
    };
    const body = sorted.length > 0
      ? el("tbody", {}, ...sorted.map((r) => renderPrecinctBodyRow(r, contest.choices.length, mode)))
      : el("tbody", {}, el("tr", {}, el("td", { colspan: String(5 + contest.choices.length), class: "section-note" }, "No matching precincts.")));
    table.replaceChildren(renderPrecinctHead(contest, sort, onSort), body, renderPrecinctFoot(contest, sorted, mode, q !== ""));
  };
  const setMode = (next: VoteMode): void => {
    mode = next;
    for (const [b, active] of [[allocBtn, mode === "allocated"], [rawBtn, mode === "raw"]] as const) {
      b.classList.toggle("active", active);
      b.setAttribute("aria-pressed", String(active));
    }
    redraw();
  };
  search.addEventListener("input", () => { query = search.value; redraw(); });
  allocBtn.addEventListener("click", () => { setMode("allocated"); });
  rawBtn.addEventListener("click", () => { setMode("raw"); });
  redraw();

  const toggleGroup = el("div", { class: "subarea-tabs", role: "group", "aria-label": "Vote display mode" }, allocBtn, rawBtn);
  return el("details", { class: "precinct-details", open: true },
    el("summary", {}, `Precinct breakdown (${contest.precinct_rows.length} precincts)`),
    el("div", { class: "table-controls" }, search, toggleGroup),
    el("div", { class: "table-wrap" }, table));
}

export function renderElectionsSection(
  dossier: DistrictDossier,
  manual: ManualNotes,
  onManualChange: (next: ManualNotes) => void,
): HTMLElement {
  const section = el("section", { class: "dossier-section", id: "election-results" },
    el("p", { class: "section-eyebrow" }, "ELECTION RESULTS"),
    el("h2", { class: "section-title" }, "Election results"));
  if (dossier.selected_contests.length === 0) {
    section.append(el("div", { class: "status-banner" }, "No contests selected. Open the Contests picker above to add races."));
    return section;
  }
  let current = manual;
  const getManual = (): ManualNotes => current;
  const setManual = (next: ManualNotes): void => { current = next; onManualChange(next); };
  for (const contest of dossier.selected_contests) {
    section.append(el("article", { class: "contest-card" },
      renderContestHeader(contest), renderSummaryTable(contest, getManual, setManual), renderPrecinctBreakdown(contest)));
  }
  return section;
}
