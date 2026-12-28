import { describe, expect, it, vi } from "vitest";
import { renderControls } from "./controls";
import { renderElectionsSection } from "./elections";
import { renderOverview } from "./overview";
import { renderAllPrecinctsTable } from "./subarea-table";
import { renderSubareasSection } from "./subareas";
import { SAMPLE_CATALOG, SAMPLE_DOSSIER } from "./testdata";
import type { DistrictDossier, ManualNotes } from "./types";
import { PARTY_REGISTRATION_KEYS, emptyManualNotes } from "./types";
import { renderVoterInfo } from "./voter-info";

function findInput(root: ParentNode, ariaLabel: string): HTMLInputElement {
  const input = root.querySelector<HTMLInputElement>(`input[aria-label="${ariaLabel}"]`);
  if (!input) throw new Error(`Missing input: ${ariaLabel}`);
  return input;
}

function findButton(root: ParentNode, labelPrefix: string): HTMLButtonElement {
  const btn = [...root.querySelectorAll("button")].find((b) => b.textContent.trim().startsWith(labelPrefix));
  if (!btn) throw new Error(`Missing button: ${labelPrefix}`);
  return btn;
}

function typeInto(input: HTMLInputElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function rowCells(tr: Element): string[] {
  return [...tr.querySelectorAll("th, td")].map((c) => c.textContent.trim());
}

describe("renderControls", () => {
  it("renders district selector, clean-view toggle, export buttons, and contest picker", () => {
    const callbacks = {
      onDistrictChange: vi.fn<(id: string) => void>(),
      onContestsChange: vi.fn<(ids: string[] | null) => void>(),
      onToggleCleanView: vi.fn<(clean: boolean) => void>(),
      onCopyMarkdown: vi.fn<() => void>(),
      onDownloadMarkdown: vi.fn<() => void>(),
      onDownloadJson: vi.fn<() => void>(),
      onDownloadPdf: vi.fn<() => void>(),
      onPrint: vi.fn<() => void>(),
    };
    const root = renderControls(SAMPLE_CATALOG, SAMPLE_DOSSIER, "9", false, "/api/dossier/9.csv", callbacks);

    expect(root.querySelector("strong")?.textContent).toBe("District dossier");
    expect(root.querySelector<HTMLAnchorElement>("a[download]")?.getAttribute("href")).toBe("/api/dossier/9.csv");
    expect(root.querySelector(".contest-picker summary")?.textContent).toBe("Contests (2 selected)");

    findButton(root, "District 1").click();
    expect(callbacks.onDistrictChange).toHaveBeenCalledWith("1");

    const cleanToggle = findInput(root, "Toggle clean report view");
    cleanToggle.checked = true;
    cleanToggle.dispatchEvent(new Event("change", { bubbles: true }));
    expect(callbacks.onToggleCleanView).toHaveBeenCalledWith(true);

    findButton(root, "Download PDF").click();
    findButton(root, "Copy Markdown").click();
    findButton(root, "Download .md").click();
    findButton(root, "Download JSON").click();
    findButton(root, "Print").click();
    expect(callbacks.onDownloadPdf).toHaveBeenCalledOnce();
    expect(callbacks.onCopyMarkdown).toHaveBeenCalledOnce();
    expect(callbacks.onDownloadMarkdown).toHaveBeenCalledOnce();
    expect(callbacks.onDownloadJson).toHaveBeenCalledOnce();
    expect(callbacks.onPrint).toHaveBeenCalledOnce();

    const busyRoot = renderControls(SAMPLE_CATALOG, SAMPLE_DOSSIER, "9", false, "/api/dossier/9.csv", callbacks, true);
    expect(findButton(busyRoot, "Generating PDF…").disabled).toBe(true);

    const issueCheckbox = root.querySelector<HTMLInputElement>('input[value="franklin-2023-11-07-general:np:issue-1"]')!;
    issueCheckbox.checked = true;
    issueCheckbox.dispatchEvent(new Event("change", { bubbles: true }));
    expect(root.querySelector(".contest-picker summary")?.textContent).toBe("Contests (3 selected)");

    findButton(root, "Apply selection").click();
    expect(callbacks.onContestsChange).toHaveBeenCalledWith([
      "franklin-2023-11-07-general:np:columbus-city-council",
      "franklin-2023-11-07-general:np:issue-1",
      "franklin-2016-03-15-primary:dem:president",
    ]);

    findButton(root, "Reset to defaults").click();
    expect(callbacks.onContestsChange).toHaveBeenLastCalledWith(null);
  });
});

describe("renderOverview", () => {
  it("renders headings, demographic/housing facts, bulk badges, and manual field updates", () => {
    const onManualChange = vi.fn<(next: ManualNotes) => void>();
    const root = renderOverview(SAMPLE_DOSSIER, emptyManualNotes(), onManualChange);

    expect(root.querySelector("h1.dossier-title")?.textContent).toBe("Columbus City Council District 9");
    const h2s = [...root.querySelectorAll("h2.section-title")].map((h) => h.textContent);
    expect(h2s).toEqual(["Background research", "Housing", "Representatives"]);
    expect(root.textContent).toContain("Alex Rivera");
    expect(root.textContent).toContain("118,400 ±2,100");
    expect(root.textContent).toContain("3,981 / sq mi");
    expect(root.textContent).toContain("51,000");
    expect(root.textContent).toContain("58.8% (30,000 units)");
    expect(root.textContent).toContain("41.2% (21,000 units: 6,000 2–3 family, 15,000 4+ apartment)");
    expect(root.querySelector(".stat-unreliable")?.textContent).toBe("High MOE");

    const bulkBadges = [...root.querySelectorAll(".bulk-badge")].map((b) => b.textContent);
    expect(bulkBadges).toEqual(["Bulk of district", "Bulk of district", "Bulk of district"]);

    typeInto(findInput(root, "Dossier prepared by"), "Jane Organizer");
    expect(onManualChange).toHaveBeenLastCalledWith(expect.objectContaining({ preparedBy: "Jane Organizer" }));

    typeInto(findInput(root, "Percent female"), "51.2");
    typeInto(findInput(root, "OH State House notes"), "HD-25 priority");
    expect(onManualChange).toHaveBeenLastCalledWith(expect.objectContaining({
      preparedBy: "Jane Organizer", femaleShare: "51.2", repOverrides: { state_house: "HD-25 priority" },
    }));

    const mapSlot = document.createElement("section");
    mapSlot.className = "district-map-card";
    const withMap = renderOverview(SAMPLE_DOSSIER, emptyManualNotes(), vi.fn(), mapSlot);
    expect(mapSlot.parentElement).toBe(withMap);
    expect(mapSlot.previousElementSibling).toBe(withMap.querySelector(".dossier-header"));
    expect(mapSlot.nextElementSibling?.querySelector("h2.section-title")?.textContent).toBe("Background research");
  });
});

describe("renderVoterInfo", () => {
  it("renders turnout tables, retroactive/split badges, and party inputs", () => {
    const onManualChange = vi.fn<(next: ManualNotes) => void>();
    const root = renderVoterInfo(SAMPLE_DOSSIER, emptyManualNotes(), onManualChange);

    expect(root.querySelector("h2.section-title")?.textContent).toBe("Voter information");
    expect(root.textContent).toContain("4,000");
    expect(root.textContent).toContain("Democratic ballot");
    expect([...root.querySelectorAll(".retro-badge")].map((b) => b.textContent)).toEqual(
      ["Retroactive", "Retroactive", "Retroactive"],
    );
    expect(root.querySelector(".split-badge")?.textContent).toBe("50.0% pop");

    for (const key of PARTY_REGISTRATION_KEYS) {
      expect(findInput(root, `Party registration: ${key}`).value).toBe("");
    }

    typeInto(findInput(root, "Party registration: Democrats"), "1,850");
    expect(onManualChange).toHaveBeenLastCalledWith(expect.objectContaining({
      partyRegistration: expect.objectContaining({ Democrats: "1,850" }) as Record<string, string>,
    }));
  });
});

describe("renderElectionsSection", () => {
  it("updates State count %, toggles allocated vs raw votes, and filters precincts with Filtered + District totals", () => {
    const onManualChange = vi.fn<(next: ManualNotes) => void>();
    const root = renderElectionsSection(SAMPLE_DOSSIER, emptyManualNotes(), onManualChange);

    expect(root.querySelector("h2.section-title")?.textContent).toBe("Election results");
    const cards = [...root.querySelectorAll("article.contest-card")];
    expect(cards).toHaveLength(2);
    const primaryCard = cards[0]!;
    expect(primaryCard.querySelector("h3")?.textContent).toBe("President of the United States");
    expect(primaryCard.querySelector(".retro-badge")?.textContent).toBe("Retroactive");
    expect(primaryCard.querySelector(".split-badge")?.textContent).toBe("50.0% pop");
    expect(primaryCard.textContent).toContain("Franklin County count");

    // Entering State counts updates State count % live and calls onManualChange.
    const summaryTable = primaryCard.querySelector("table.dossier-table")!;
    const statePctRow = [...summaryTable.querySelectorAll("tbody tr")].find((tr) =>
      tr.querySelector("th")?.textContent.includes("State count %"),
    )!;
    expect(rowCells(statePctRow)).toEqual(["State count %", "—", "—", "—"]);

    typeInto(findInput(primaryCard, "State count for Hillary Clinton"), "600,000");
    typeInto(findInput(primaryCard, "State count for Bernie Sanders"), "400,000");
    expect(rowCells(statePctRow)).toEqual(["State count %", "60.0%", "40.0%", "100.0%"]);
    expect(onManualChange).toHaveBeenCalledTimes(2);

    typeInto(findInput(primaryCard, "State count total for President of the United States"), "2,000,000");
    expect(rowCells(statePctRow)).toEqual(["State count %", "30.0%", "20.0%", "50.0%"]);

    // Toggling District allocated votes vs Whole-precinct raw votes switches displayed counts.
    const precinctTable = primaryCard.querySelector("table.precinct-table")!;
    const getSplitRow = (): Element => precinctTable.querySelectorAll("tbody tr")[1]!;
    expect(rowCells(getSplitRow())).toEqual([
      "COLUMBUS 01-B", "Columbus Ward 01", "50.0% pop", "200.0", "50.0", "250.0", "33.3%",
    ]);

    findButton(primaryCard, "Whole-precinct raw votes").click();
    expect(rowCells(getSplitRow())).toEqual([
      "COLUMBUS 01-B", "Columbus Ward 01", "50.0% pop", "400", "100", "500", "33.3%",
    ]);
    expect(precinctTable.querySelector("tfoot")?.textContent).toContain("Whole-precinct total");

    findButton(primaryCard, "District allocated votes").click();
    expect(rowCells(getSplitRow())).toEqual([
      "COLUMBUS 01-B", "Columbus Ward 01", "50.0% pop", "200.0", "50.0", "250.0", "33.3%",
    ]);

    // Filtering precincts narrows visible rows and shows Filtered total + District total.
    typeInto(findInput(primaryCard, "Filter precincts by precinct or ward name"), "01-B");
    const visibleRows = [...precinctTable.querySelectorAll("tbody tr")];
    expect(visibleRows).toHaveLength(1);
    expect(visibleRows[0]?.querySelector("th")?.textContent).toBe("COLUMBUS 01-B");

    const footRows = [...precinctTable.querySelectorAll("tfoot tr")].map(rowCells);
    expect(footRows).toEqual([
      ["Filtered total", "", "", "200", "50", "250", "33.3%"],
      ["District total", "", "", "500", "250", "750", "100.0%"],
    ]);
  });
});

describe("renderSubareasSection and renderAllPrecinctsTable", () => {
  it("renders partial/split badges, switches By Ward / By Precinct / All-Precincts Table, and saves ward notes", () => {
    const onManualChange = vi.fn<(next: ManualNotes) => void>();
    const root = renderSubareasSection(SAMPLE_DOSSIER, emptyManualNotes(), onManualChange);

    expect(root.querySelector("h2.section-title")?.textContent).toBe("Sub-district breakdowns");
    expect(root.querySelector(".partial-badge")?.textContent).toBe("Partial ward (2/3)");
    expect(root.querySelectorAll("details.subarea-card")).toHaveLength(1);

    typeInto(findInput(root, "Columbus Ward 01 % Female"), "52.0%");
    expect(onManualChange).toHaveBeenLastCalledWith(expect.objectContaining({
      subareaNotes: { "ward:columbus-ward-01": { femaleShare: "52.0%" } },
    }));

    findButton(root, "By Precinct").click();
    const precinctCards = [...root.querySelectorAll("details.subarea-card")];
    expect(precinctCards).toHaveLength(2);
    expect(precinctCards.map((c) => c.querySelector("summary strong")?.textContent)).toEqual(
      ["COLUMBUS 01-A", "COLUMBUS 01-B"],
    );
    expect(root.querySelector(".split-badge")?.textContent).toBe("50.0% split");

    findButton(root, "All-Precincts Table").click();
    expect(root.querySelectorAll("details.subarea-card")).toHaveLength(0);
    expect(root.querySelector("table.precinct-table")).not.toBeNull();

    findButton(root, "By Ward").click();
    expect(root.querySelectorAll("details.subarea-card")).toHaveLength(1);
    expect(root.querySelector("summary strong")?.textContent).toBe("Columbus Ward 01");
  });

  it("sorts and filters the All-Precincts table across text, numeric, and nullable columns", () => {
    const root = renderAllPrecinctsTable(SAMPLE_DOSSIER);
    const rowOrder = (): string[] => [...root.querySelectorAll("tbody tr th")].map((th) => th.textContent);

    expect(root.textContent).toContain("2 precincts");
    expect(root.querySelector(".split-badge")?.textContent).toBe("50.0%");
    expect(rowOrder()).toEqual(["COLUMBUS 01-A", "COLUMBUS 01-B"]);

    findButton(root, "Precinct").click();
    expect(rowOrder()).toEqual(["COLUMBUS 01-B", "COLUMBUS 01-A"]);

    // Numeric column sorts descending first (01-B 80.0% before 01-A 60.0%), then ascending.
    findButton(root, "Single-Unit %").click();
    expect(rowOrder()).toEqual(["COLUMBUS 01-B", "COLUMBUS 01-A"]);
    findButton(root, "Single-Unit %").click();
    expect(rowOrder()).toEqual(["COLUMBUS 01-A", "COLUMBUS 01-B"]);

    // Missing values sort last in both directions (01-B has null median_household_income).
    findButton(root, "Med. Income").click();
    expect(rowOrder()).toEqual(["COLUMBUS 01-A", "COLUMBUS 01-B"]);
    findButton(root, "Med. Income").click();
    expect(rowOrder()).toEqual(["COLUMBUS 01-A", "COLUMBUS 01-B"]);

    typeInto(findInput(root, "Filter precincts table"), "01-B");
    expect(root.textContent).toContain("Showing 1 of 2 precincts");
    expect(rowOrder()).toEqual(["COLUMBUS 01-B"]);
  });
});

describe("DOM XSS safety", () => {
  it("never injects <img> elements when candidate and precinct names contain raw HTML payloads", () => {
    const xss = "<img src=x onerror=alert(1)>";
    const cloned: DistrictDossier = structuredClone(SAMPLE_DOSSIER);
    cloned.selected_contests[0]!.choices[0]!.name = xss;
    cloned.selected_contests[0]!.precinct_rows[0]!.precinct = xss;
    cloned.turnout.latest_precincts[0]!.precinct = xss;
    cloned.subareas.wards[0]!.contests[0]!.choices[0] = xss;
    cloned.subareas.wards[0]!.precincts[0] = xss;
    cloned.subareas.precincts[0]!.precinct = xss;
    cloned.subareas.precincts[0]!.contests[0]!.choices[0] = xss;

    const noop = (): void => undefined;
    const subareasEl = renderSubareasSection(cloned, emptyManualNotes(), noop);
    const precinctSubareasEl = renderSubareasSection(cloned, emptyManualNotes(), noop);
    findButton(precinctSubareasEl, "By Precinct").click();

    const host = document.createElement("div");
    host.append(
      renderOverview(cloned, emptyManualNotes(), noop),
      renderVoterInfo(cloned, emptyManualNotes(), noop),
      renderElectionsSection(cloned, emptyManualNotes(), noop),
      subareasEl,
      precinctSubareasEl,
      renderAllPrecinctsTable(cloned),
    );

    expect(host.querySelectorAll("img")).toHaveLength(0);
    expect(host.querySelectorAll("[onerror]")).toHaveLength(0);
    const matchingNodes = [...host.querySelectorAll("th, td, strong")].filter((n) => n.textContent.includes(xss));
    expect(matchingNodes.length).toBeGreaterThanOrEqual(5);
    for (const node of matchingNodes) expect(node.innerHTML).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });
});
