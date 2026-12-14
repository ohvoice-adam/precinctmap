// Fetch and render the detail panel for one area (election results, a difference, or a measure).

import { fetchDetail, fetchMeasureDetail } from "../api";
import type { Dataset, MeasureSelection } from "../measures/model";
import { renderMeasureDetail } from "../measures/ui";
import type { DeltaView } from "../metrics";
import type { Selection } from "../state";
import type { Detail } from "../types";
import { renderDeltaDetail, renderDetail, renderDetailError } from "./panel";
import { revealDetail } from "./phone";

/** What the panel is showing detail for: a results selection (with the second issue when mapping a
 * difference), or a property or census selection. */
export type DetailTarget =
  | { kind: "results"; sel: Selection; delta: DeltaView | null }
  | { kind: "measure"; dataset: Dataset; msel: MeasureSelection };

export async function loadDetail(panel: HTMLElement, target: DetailTarget, featureId: string, close: () => void): Promise<void> {
  try {
    if (target.kind === "measure") {
      const { dataset, msel } = target;
      try {
        renderMeasureDetail(panel, await fetchMeasureDetail(dataset, msel.geography, featureId), close);
      } catch (err) {
        console.error(`${dataset} detail failed`, err);
        renderDetailError(panel, dataset === "census" ? "No census estimates for this area." : "No residential parcels in this area.");
      }
    } else if (target.delta) {
      const { election, contest, geography } = target.sel;
      const both = await Promise.all([contest, target.delta.other.contest_id].map((c) => fetchDetail(election, c, geography, featureId)));
      renderDeltaDetail(panel, both as [Detail, Detail], target.delta.names, close);
    } else {
      const { election, contest, geography } = target.sel;
      renderDetail(panel, await fetchDetail(election, contest, geography, featureId), close);
    }
  } catch (err) {
    console.error("detail failed", err);
    renderDetailError(panel, "Could not load details for this area.");
  }
  revealDetail(panel);
}
