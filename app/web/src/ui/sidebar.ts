// The results sheet under the steps: summary, notes, and export links (one issue, or the
// difference between two).

import { exportUrl } from "../api";
import type { DeltaView, MetricContext } from "../metrics";
import type { Selection } from "../state";
import type { Results } from "../types";
import { compact, el } from "./dom";
import { renderDeltaSummary, renderResultSummary } from "./summary";

export interface SidebarTargets {
  summary: HTMLElement;
  notes: HTMLElement;
  exports: HTMLElement;
}

export function renderResultsSidebar(
  t: SidebarTargets, sel: Selection, results: Results, ctx: MetricContext, delta: DeltaView | null, measureOnly: HTMLElement,
  overlayNotes: readonly string[] = [], // notes about the overlay boundaries drawn over the map
): void {
  if (delta) renderDeltaSummary(t.summary, results, delta.other, delta.names);
  else renderResultSummary(t.summary, results, ctx);
  const explain = delta
    ? [`Each area shows the yes share of ${delta.names[0]} minus the yes share of ${delta.names[1]}, in percentage points. Areas where either issue was not on the ballot have no difference.`]
    : [];
  const notes = [...new Set([...explain, ...results.notes, ...(delta?.other.notes ?? []), ...overlayNotes])];
  t.notes.replaceChildren(...(notes.length ? [el("h2", {}, "Notes"), el("ul", {}, ...notes.map((n) => el("li", {}, n)))] : []));
  const link = (kind: "csv" | "geojson", contest: string, label: string): HTMLAnchorElement | null => {
    const href = exportUrl(kind, sel.election, contest, sel.geography);
    return href ? el("a", { href, download: true }, label) : null;
  };
  const files = delta
    ? [link("csv", sel.contest, `CSV (${delta.names[0]}, every choice)`), " · ", link("csv", delta.other.contest_id, `CSV (${delta.names[1]}, every choice)`)]
    : [link("csv", sel.contest, "CSV (every choice)"), link("geojson", sel.contest, "GeoJSON")]; // turnout exports CSV only
  const sources = [...new Set([results.source_file, delta?.other.source_file ?? results.source_file])].join(", ");
  t.exports.replaceChildren(
    el("h2", {}, "Export this view"),
    el("p", { class: "links" }, measureOnly),
    el("p", { class: "links" }, ...compact(...(delta ? files : [files[0], files[1] ? " · " : null, files[1]]))),
    el("p", { class: "source" }, `Source: ${sources}`),
  );
}
