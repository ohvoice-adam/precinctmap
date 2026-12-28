// Top sticky toolbar, district selector, clean-view toggle, export actions, and contest picker.

import { compact, el, option } from "../ui/dom";
import type {
  AvailableContestItem,
  AvailableElectionGroup,
  DistrictDossier,
  DossierCatalog,
} from "./types";

export interface ControlsCallbacks {
  onDistrictChange: (districtId: string) => void;
  onContestsChange: (contestIds: string[] | null) => void;
  onToggleCleanView: (clean: boolean) => void;
  onCopyMarkdown: () => void;
  onDownloadMarkdown: () => void;
  onDownloadJson: () => void;
  onDownloadPdf?: () => void;
  onPrint: () => void;
}

interface FilterableRow {
  row: HTMLLabelElement;
  searchText: string;
}

interface FilterableGroup {
  groupEl: HTMLElement;
  rows: FilterableRow[];
}

function renderDistrictSelector(
  catalog: DossierCatalog,
  selectedDistrict: string,
  onDistrictChange: (districtId: string) => void,
): HTMLElement {
  const select = el(
    "select",
    { id: "dossier-district-select", "aria-label": "Select council district" },
    ...catalog.districts.map((d) => option(d.feature_id, d.name, d.feature_id === selectedDistrict)),
  );
  select.addEventListener("change", () => {
    onDistrictChange(select.value);
  });

  const chips =
    catalog.districts.length <= 12
      ? el(
          "div",
          { class: "district-chips", role: "group", "aria-label": "Council districts" },
          ...catalog.districts.map((d) => {
            const active = d.feature_id === selectedDistrict;
            const btn = el(
              "button",
              { type: "button", class: active ? "active" : undefined, "aria-pressed": String(active) },
              d.name,
            );
            btn.addEventListener("click", () => {
              if (d.feature_id !== selectedDistrict) onDistrictChange(d.feature_id);
            });
            return btn;
          }),
        )
      : null;

  return el(
    "div",
    { class: "district-select-group" },
    ...compact(el("label", { for: "dossier-district-select" }, "District"), select, chips),
  );
}

function actionButton(
  label: string,
  onClick: () => void,
  disabled: boolean,
  variant = "",
): HTMLButtonElement {
  const btn = el(
    "button",
    { type: "button", class: variant ? `btn ${variant}` : "btn", disabled },
    label,
  );
  btn.addEventListener("click", onClick);
  return btn;
}

function renderToolbarActions(
  dossier: DistrictDossier | null,
  cleanView: boolean,
  csvHref: string | null,
  callbacks: ControlsCallbacks,
  pdfBusy: boolean,
): HTMLElement {
  const toggleInput = el("input", {
    type: "checkbox",
    checked: cleanView,
    "aria-label": "Toggle clean report view",
  });
  toggleInput.checked = cleanView;
  toggleInput.addEventListener("change", () => {
    callbacks.onToggleCleanView(toggleInput.checked);
  });
  const toggleLabel = el(
    "label",
    { class: "manual-toggle" },
    toggleInput,
    el("span", {}, cleanView ? "Clean report view" : "Edit manual fields"),
  );

  const disabled = dossier === null;
  const csvLink =
    csvHref !== null && csvHref.length > 0
      ? el("a", { class: "btn", download: true, href: csvHref }, "Download Precincts CSV")
      : null;

  return el(
    "div",
    { class: "toolbar-actions" },
    ...compact(
      toggleLabel,
      actionButton(
        pdfBusy ? "Generating PDF…" : "Download PDF",
        () => {
          callbacks.onDownloadPdf?.();
        },
        disabled || pdfBusy,
        "btn-primary",
      ),
      actionButton("Print", callbacks.onPrint, disabled),
      actionButton("Copy Markdown", callbacks.onCopyMarkdown, disabled),
      actionButton("Download .md", callbacks.onDownloadMarkdown, disabled),
      csvLink,
      actionButton("Download JSON", callbacks.onDownloadJson, disabled),
    ),
  );
}

function contestLabel(item: AvailableContestItem): string {
  return item.party ? `${item.name} (${item.party})` : item.name;
}

function renderContestGroup(
  group: AvailableElectionGroup,
  selected: Set<string>,
  onSelectionChange: () => void,
): FilterableGroup {
  const heading = group.certified ? group.election_label : `${group.election_label} (Unofficial)`;
  const rows: FilterableRow[] = [];

  const optionNodes = group.contests.map((item) => {
    const checkbox = el("input", {
      type: "checkbox",
      value: item.contest_id,
      checked: selected.has(item.contest_id),
    });
    checkbox.checked = selected.has(item.contest_id);
    checkbox.addEventListener("change", () => {
      if (checkbox.checked) selected.add(item.contest_id);
      else selected.delete(item.contest_id);
      onSelectionChange();
    });
    const row = el("label", { class: "contest-option" }, checkbox, el("span", {}, contestLabel(item)));
    const searchText = [
      item.name,
      item.party ?? "",
      item.type,
      group.election_label,
      group.election_date,
      group.election_type,
    ]
      .join(" ")
      .toLowerCase();
    rows.push({ row, searchText });
    return row;
  });

  const groupEl = el("div", { class: "contest-group" }, el("h4", {}, heading), ...optionNodes);
  return { groupEl, rows };
}

function collectOrderedIds(groups: readonly AvailableElectionGroup[], selected: Set<string>): string[] {
  const ordered: string[] = [];
  for (const group of groups) {
    for (const item of group.contests) {
      if (selected.has(item.contest_id)) ordered.push(item.contest_id);
    }
  }
  return ordered;
}

function initialSelected(dossier: DistrictDossier): Set<string> {
  const selected = new Set<string>();
  for (const group of dossier.available_contests) {
    for (const item of group.contests) {
      if (item.selected) selected.add(item.contest_id);
    }
  }
  if (selected.size === 0) {
    for (const c of dossier.selected_contests) selected.add(c.contest_id);
  }
  return selected;
}

function applyContestFilter(groups: readonly FilterableGroup[], rawQuery: string): void {
  const query = rawQuery.trim().toLowerCase();
  for (const { groupEl, rows } of groups) {
    let visible = 0;
    for (const { row, searchText } of rows) {
      const match = query.length === 0 || searchText.includes(query);
      row.hidden = !match;
      if (match) visible += 1;
    }
    groupEl.hidden = visible === 0;
  }
}

function renderContestPicker(
  dossier: DistrictDossier,
  onContestsChange: (contestIds: string[] | null) => void,
): HTMLElement {
  const selected = initialSelected(dossier);
  const summary = el("summary", {}, `Contests (${selected.size} selected)`);
  const updateSummary = (): void => {
    summary.textContent = `Contests (${selected.size} selected)`;
  };
  const renderedGroups = dossier.available_contests.map((g) =>
    renderContestGroup(g, selected, updateSummary),
  );
  const search = el("input", {
    type: "search",
    class: "contest-search",
    placeholder: "Filter contests by name, election, or party…",
    "aria-label": "Filter contests",
  });
  search.addEventListener("input", () => {
    applyContestFilter(renderedGroups, search.value);
  });
  const resetBtn = actionButton("Reset to defaults", () => {
    onContestsChange(null);
  }, false, "btn-quiet");
  const applyBtn = actionButton("Apply selection", () => {
    onContestsChange(collectOrderedIds(dossier.available_contests, selected));
  }, false, "btn-primary");
  const body = el(
    "div",
    { class: "contest-picker-body" },
    el("div", { class: "toolbar-actions" }, search, resetBtn, applyBtn),
    el("div", { class: "contest-groups" }, ...renderedGroups.map((g) => g.groupEl)),
  );
  return el("details", { class: "contest-picker" }, summary, body);
}

export function renderControls(
  catalog: DossierCatalog,
  dossier: DistrictDossier | null,
  selectedDistrict: string,
  cleanView: boolean,
  csvHref: string | null,
  callbacks: ControlsCallbacks,
  pdfBusy = false,
): HTMLElement {
  const brand = el(
    "div",
    { class: "toolbar-brand" },
    el("a", { class: "back-link", href: "/?g=council_district" }, "← Back to map"),
    el("strong", {}, "District dossier"),
  );
  const topRow = el(
    "div",
    { class: "toolbar-row" },
    brand,
    renderDistrictSelector(catalog, selectedDistrict, callbacks.onDistrictChange),
  );
  const actionsRow = el(
    "div",
    { class: "toolbar-row" },
    renderToolbarActions(dossier, cleanView, csvHref, callbacks, pdfBusy),
  );
  const picker = dossier ? renderContestPicker(dossier, callbacks.onContestsChange) : null;

  return el("header", { class: "dossier-toolbar" }, ...compact(topRow, actionsRow, picker));
}
