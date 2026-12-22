// Voter Information dossier section: registered voters, party registration fields, primary ballots, and turnout history.

import { compact, el } from "../ui/dom";
import { fmtDec, fmtInt, fmtPct } from "./format";
import type {
  DistrictDossier, DossierTurnout, ManualNotes, PrecinctTurnoutRow, TurnoutElectionRow,
} from "./types";
import { PARTY_REGISTRATION_KEYS } from "./types";

function formatSplitBadge(splitShare: number, weightBasis: string): string {
  const basis = weightBasis.toLowerCase();
  if (basis.includes("pop")) return `${fmtPct(splitShare)} pop`;
  if (basis.includes("area")) return `${fmtPct(splitShare)} area`;
  return fmtPct(splitShare);
}

function renderOverviewCards(dossier: DistrictDossier): HTMLElement {
  const turnout = dossier.turnout;
  const registeredCard = el("div", { class: "stat-card" },
    el("span", { class: "stat-label" }, "Registered voters"),
    el("span", { class: "stat-value" }, fmtInt(turnout.latest_registered)),
    el("span", { class: "stat-meta" }, turnout.latest_election_label ?? "No election turnout loaded"));

  return el("div", { class: "stat-grid" }, registeredCard);
}

function renderPartyRegistration(
  getManual: () => ManualNotes,
  setManual: (next: ManualNotes) => void,
): HTMLElement {
  const rows = PARTY_REGISTRATION_KEYS.map((key) => {
    const input = el("input", {
      type: "text", inputmode: "numeric", class: "manual-input manual-input-num",
      value: getManual().partyRegistration[key] ?? "", placeholder: "—",
      "aria-label": `Party registration: ${key}`,
    });
    input.addEventListener("input", () => {
      const cur = getManual();
      setManual({ ...cur, partyRegistration: { ...cur.partyRegistration, [key]: input.value } });
    });
    return el("div", { class: "kv-row" }, el("dt", {}, key), el("dd", {}, el("span", { class: "manual-field" }, input)));
  });

  return el("div", { class: "stat-card" },
    el("div", { class: "badge-row" },
      el("h3", { class: "subsection-title" }, "Party registration"),
      el("span", { class: "manual-tag" }, "Not in store — enter manually")),
    el("p", { class: "section-note" },
      "Ohio voter files do not carry permanent party registration; county rolls track the last partisan primary ballot requested."),
    el("dl", { class: "kv-list" }, ...rows));
}

function renderElectionBadges(row: TurnoutElectionRow): HTMLElement | null {
  if (row.certified && !row.retroactive) return null;
  return el("span", { class: "badge-row" }, ...compact(
    !row.certified ? el("span", { class: "unofficial-badge" }, "Unofficial") : null,
    row.retroactive ? el("span", { class: "retro-badge" }, "Retroactive") : null,
  ));
}

function renderPrimaryBallots(elections: readonly TurnoutElectionRow[]): HTMLElement {
  const primaries = elections.filter((e) => e.election_type === "primary" && e.parties.length > 0);
  const heading = el("h3", { class: "subsection-title" }, "Primary party ballots");
  if (primaries.length === 0) {
    return el("div", {}, heading,
      el("p", { class: "section-note" }, "No partisan primary ballot totals loaded for this district."));
  }

  const bodyRows = primaries.flatMap((election) =>
    election.parties.map((party) =>
      el("tr", {},
        el("th", { scope: "row" }, election.label, " ", renderElectionBadges(election)),
        el("td", {}, party.label),
        el("td", { class: "num" }, fmtInt(party.ballots)),
        el("td", { class: "num" }, fmtPct(party.of_registered)),
        el("td", { class: "num" }, fmtPct(party.of_ballots)))),
  );

  const headRow = el("tr", {},
    el("th", { scope: "col" }, "Election"),
    el("th", { scope: "col" }, "Party ballot"),
    el("th", { scope: "col", class: "num" }, "Ballots"),
    el("th", { scope: "col", class: "num" }, "% of registered"),
    el("th", { scope: "col", class: "num" }, "% of ballots"));
  const table = el("table", { class: "dossier-table" }, el("thead", {}, headRow), el("tbody", {}, ...bodyRows));
  return el("div", {}, heading, el("div", { class: "table-wrap" }, table));
}

function renderTurnoutHistoryRow(row: TurnoutElectionRow): HTMLTableRowElement {
  return el("tr", {},
    el("th", { scope: "row" }, row.label, " ", renderElectionBadges(row)),
    el("td", {}, row.election_date),
    el("td", { class: "num" }, fmtInt(row.registered)),
    el("td", { class: "num" }, fmtInt(row.ballots_cast)),
    el("td", { class: "num" }, fmtPct(row.turnout)),
    el("td", { class: "num" }, fmtPct(row.county_turnout)),
    el("td", { class: "num" }, fmtPct(row.district_share_of_county_ballots)));
}

function renderTurnoutHistory(elections: readonly TurnoutElectionRow[]): HTMLElement {
  const heading = el("h3", { class: "subsection-title" }, "Voter turnout history");
  if (elections.length === 0) {
    return el("div", {}, heading, el("p", { class: "section-note" }, "No turnout history available."));
  }

  const headRow = el("tr", {},
    el("th", { scope: "col" }, "Election"),
    el("th", { scope: "col" }, "Date"),
    el("th", { scope: "col", class: "num" }, "Registered"),
    el("th", { scope: "col", class: "num" }, "Ballots cast"),
    el("th", { scope: "col", class: "num" }, "District turnout %"),
    el("th", { scope: "col", class: "num" }, "Franklin County turnout %"),
    el("th", { scope: "col", class: "num" }, "District share of county ballots"));
  const table = el("table", { class: "dossier-table" },
    el("thead", {}, headRow),
    el("tbody", {}, ...elections.map(renderTurnoutHistoryRow)));
  return el("div", {}, heading, el("div", { class: "table-wrap" }, table));
}

function renderPrecinctTurnoutRow(row: PrecinctTurnoutRow): HTMLTableRowElement {
  const isSplit = row.split_share < 0.9999 || row.method !== "exact";
  const splitCell = isSplit
    ? el("span", { class: "split-badge" }, formatSplitBadge(row.split_share, row.weight_basis))
    : fmtPct(row.split_share);
  const allocBallots = isSplit ? fmtDec(row.allocated_ballots, 1) : fmtInt(row.allocated_ballots);

  return el("tr", { class: isSplit ? "row-allocated" : undefined },
    el("th", { scope: "row" }, row.precinct),
    el("td", {}, row.ward_name ?? "—"),
    el("td", { class: "num" }, splitCell),
    el("td", { class: "num" }, fmtInt(row.registered)),
    el("td", { class: "num" }, fmtInt(row.ballots_cast)),
    el("td", { class: "num" }, fmtPct(row.turnout)),
    el("td", { class: "num" }, allocBallots));
}

function renderLatestPrecinctTurnout(turnout: DossierTurnout): HTMLElement {
  const suffix = turnout.latest_election_label ? ` — ${turnout.latest_election_label}` : "";
  const summaryText = `Latest precinct-level turnout${suffix} (${turnout.latest_precincts.length} precincts)`;
  if (turnout.latest_precincts.length === 0) {
    return el("details", { class: "precinct-details" },
      el("summary", {}, summaryText),
      el("p", { class: "section-note" }, "No precinct-level turnout rows available."));
  }

  const headRow = el("tr", {},
    el("th", { scope: "col" }, "Precinct"),
    el("th", { scope: "col" }, "Ward"),
    el("th", { scope: "col", class: "num" }, "Split %"),
    el("th", { scope: "col", class: "num" }, "Registered"),
    el("th", { scope: "col", class: "num" }, "Ballots cast"),
    el("th", { scope: "col", class: "num" }, "Turnout %"),
    el("th", { scope: "col", class: "num" }, "Allocated ballots"));
  const table = el("table", { class: "precinct-table" },
    el("thead", {}, headRow),
    el("tbody", {}, ...turnout.latest_precincts.map(renderPrecinctTurnoutRow)));
  return el("details", { class: "precinct-details" },
    el("summary", {}, summaryText),
    el("div", { class: "table-wrap" }, table));
}

export function renderVoterInfo(
  dossier: DistrictDossier,
  manual: ManualNotes,
  onManualChange: (next: ManualNotes) => void,
): HTMLElement {
  let current = manual;
  const getManual = (): ManualNotes => current;
  const setManual = (next: ManualNotes): void => {
    current = next;
    onManualChange(next);
  };

  return el("section", { class: "dossier-section", id: "voter-information" },
    el("p", { class: "section-eyebrow" }, "VOTER INFORMATION"),
    el("h2", { class: "section-title" }, "Voter information"),
    renderOverviewCards(dossier),
    renderPartyRegistration(getManual, setManual),
    renderPrimaryBallots(dossier.turnout.elections),
    renderTurnoutHistory(dossier.turnout.elections),
    renderLatestPrecinctTurnout(dossier.turnout));
}
