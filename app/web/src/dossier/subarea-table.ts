// Sortable, searchable comparison table of all precincts in the district dossier.

import { el } from "../ui/dom";
import { fmtCurrency, fmtDensity, fmtInt, fmtPct } from "./format";
import type { DistrictDossier, PrecinctSubarea } from "./types";

type ColKey =
  | "precinct"
  | "ward"
  | "split"
  | "pop"
  | "density"
  | "income"
  | "ba"
  | "renter"
  | "units"
  | "single"
  | "registered"
  | "turnout";

interface Column {
  key: ColKey;
  label: string;
  numeric: boolean;
  value: (p: PrecinctSubarea) => string | number | null;
  cell: (p: PrecinctSubarea) => Node | string;
}

interface SortState {
  key: ColKey;
  desc: boolean;
}

const SPLIT_EPS = 0.9999;
const DASH = "—";
const collator = new Intl.Collator("en-US", { numeric: true, sensitivity: "base" });

const numVal = (v: number | null | undefined): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;

const housingUnits = (p: PrecinctSubarea): number | null =>
  numVal(p.housing["housing_units"] ?? p.housing["total_units"]);

const COLUMNS: readonly Column[] = [
  { key: "precinct", label: "Precinct", numeric: false, value: (p) => p.precinct, cell: (p) => p.precinct },
  { key: "ward", label: "Ward", numeric: false, value: (p) => p.ward_name, cell: (p) => p.ward_name ?? DASH },
  {
    key: "split",
    label: "Split",
    numeric: true,
    value: (p) => numVal(p.split_share),
    cell: (p) => (p.split_share < SPLIT_EPS ? el("span", { class: "split-badge" }, fmtPct(p.split_share)) : "100%"),
  },
  {
    key: "pop",
    label: "Pop",
    numeric: true,
    value: (p) => numVal(p.demographics["population"]),
    cell: (p) => fmtInt(p.demographics["population"]),
  },
  {
    key: "density",
    label: "Density",
    numeric: true,
    value: (p) => numVal(p.demographics["population_density"]),
    cell: (p) => fmtDensity(p.demographics["population_density"]),
  },
  {
    key: "income",
    label: "Med. Income",
    numeric: true,
    value: (p) => numVal(p.demographics["median_household_income"]),
    cell: (p) => fmtCurrency(p.demographics["median_household_income"]),
  },
  {
    key: "ba",
    label: "BA+ %",
    numeric: true,
    value: (p) => numVal(p.demographics["bachelors_share"]),
    cell: (p) => fmtPct(p.demographics["bachelors_share"]),
  },
  {
    key: "renter",
    label: "Renter %",
    numeric: true,
    value: (p) => numVal(p.demographics["renter_share"]),
    cell: (p) => fmtPct(p.demographics["renter_share"]),
  },
  {
    key: "units",
    label: "Housing Units",
    numeric: true,
    value: (p) => housingUnits(p),
    cell: (p) => fmtInt(housingUnits(p)),
  },
  {
    key: "single",
    label: "Single-Unit %",
    numeric: true,
    value: (p) => numVal(p.housing["single_unit_share"]),
    cell: (p) => fmtPct(p.housing["single_unit_share"]),
  },
  {
    key: "registered",
    label: "Reg. Voters",
    numeric: true,
    value: (p) => numVal(p.latest_registered),
    cell: (p) => fmtInt(p.latest_registered),
  },
  {
    key: "turnout",
    label: "Latest Turnout %",
    numeric: true,
    value: (p) => numVal(p.latest_turnout),
    cell: (p) => fmtPct(p.latest_turnout),
  },
];

function comparePrecincts(a: PrecinctSubarea, b: PrecinctSubarea, col: Column, desc: boolean): number {
  const va = col.value(a);
  const vb = col.value(b);
  const tie = (): number => collator.compare(a.precinct, b.precinct);
  if (va === null || vb === null) return va === vb ? tie() : va === null ? 1 : -1;
  const dir = desc ? -1 : 1;
  if (typeof va === "number" && typeof vb === "number") return va === vb ? tie() : dir * (va - vb);
  const cmp = collator.compare(String(va), String(vb));
  return cmp === 0 ? tie() : dir * cmp;
}

function filterPrecincts(rows: readonly PrecinctSubarea[], query: string): PrecinctSubarea[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...rows];
  return rows.filter(
    (p) => p.precinct.toLowerCase().includes(q) || (p.ward_name ?? "").toLowerCase().includes(q),
  );
}

function buildHead(sort: SortState, onSort: (col: Column) => void): HTMLTableSectionElement {
  const cells = COLUMNS.map((col) => {
    const active = sort.key === col.key;
    const arrow = active ? (sort.desc ? " ▼" : " ▲") : "";
    const btn = el(
      "button",
      { type: "button", class: active ? "sort-btn active" : "sort-btn", "aria-pressed": active ? "true" : "false" },
      col.label,
      arrow ? el("span", { "aria-hidden": "true" }, arrow) : null,
    );
    btn.addEventListener("click", () => {
      onSort(col);
    });
    const ariaSort = active ? (sort.desc ? "descending" : "ascending") : undefined;
    return el("th", { scope: "col", class: col.numeric ? "num" : undefined, "aria-sort": ariaSort }, btn);
  });
  return el("thead", {}, el("tr", {}, ...cells));
}

function buildRow(p: PrecinctSubarea): HTMLTableRowElement {
  const cells = COLUMNS.map((col, idx) =>
    idx === 0
      ? el("th", { scope: "row" }, col.cell(p))
      : el("td", { class: col.numeric ? "num" : undefined }, col.cell(p)),
  );
  return el("tr", { class: p.split_share < SPLIT_EPS ? "row-allocated" : undefined }, ...cells);
}

function buildBody(rows: readonly PrecinctSubarea[]): HTMLTableSectionElement {
  if (rows.length === 0) {
    return el(
      "tbody",
      {},
      el("tr", {}, el("td", { colspan: String(COLUMNS.length) }, "No precincts match the current filter.")),
    );
  }
  return el("tbody", {}, ...rows.map(buildRow));
}

export function renderAllPrecinctsTable(dossier: DistrictDossier): HTMLElement {
  const allRows = dossier.subareas.precincts;
  if (allRows.length === 0) {
    return el("p", { class: "section-note" }, "No precinct breakdown is available for this district.");
  }
  let sort: SortState = { key: "precinct", desc: false };
  let query = "";

  const search = el("input", {
    type: "search",
    placeholder: "Filter precincts or wards…",
    "aria-label": "Filter precincts table",
  });
  const summary = el("span", { class: "section-note" });
  const table = el("table", { class: "dossier-table precinct-table" });

  const redraw = (): void => {
    const filtered = filterPrecincts(allRows, query);
    const col = COLUMNS.find((c) => c.key === sort.key) ?? COLUMNS[0];
    if (col) filtered.sort((a, b) => comparePrecincts(a, b, col, sort.desc));
    summary.textContent =
      filtered.length === allRows.length
        ? `${fmtInt(allRows.length)} precincts`
        : `Showing ${fmtInt(filtered.length)} of ${fmtInt(allRows.length)} precincts`;
    table.replaceChildren(
      buildHead(sort, (nextCol) => {
        sort = sort.key === nextCol.key ? { key: nextCol.key, desc: !sort.desc } : { key: nextCol.key, desc: nextCol.numeric };
        redraw();
      }),
      buildBody(filtered),
    );
  };

  search.addEventListener("input", () => {
    query = search.value;
    redraw();
  });

  redraw();
  return el(
    "div",
    { class: "subarea-block" },
    el("div", { class: "table-controls" }, search, summary),
    el("div", { class: "table-wrap" }, table),
  );
}
