// Overlay boundaries control: pick any number of other geographies to outline over the map.
// Native checkboxes as chips (like the other choosers), plus a labels switch and a Clear link.

import type { OverlayState } from "../overlays";
import { NO_OVERLAYS, OVERLAY_STYLES } from "../overlays";
import type { Geography } from "../types";
import { el } from "./dom";

const SVG_NS = "http://www.w3.org/2000/svg";

/** A short line drawn like the map's overlay (weight and dash), in the chip's text color. */
export function createOverlaySwatch(geo: Geography): SVGSVGElement {
  const spec = OVERLAY_STYLES[geo];
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "overlay-swatch");
  svg.setAttribute("viewBox", "0 0 18 10");
  svg.setAttribute("width", "18");
  svg.setAttribute("height", "10");
  svg.setAttribute("aria-hidden", "true");
  const line = document.createElementNS(SVG_NS, "line");
  for (const [k, v] of Object.entries({ x1: "1", y1: "5", x2: "17", y2: "5", stroke: "currentColor", "stroke-width": String(spec.width) })) {
    line.setAttribute(k, v);
  }
  line.setAttribute("stroke-linecap", spec.dash ? "butt" : "round");
  if (spec.dash) line.setAttribute("stroke-dasharray", spec.dash.map((d) => +(d * spec.width).toFixed(2)).join(" "));
  svg.append(line);
  return svg;
}

export interface OverlayOption {
  geography: Geography;
  label: string;
}

export class OverlayControl {
  readonly root = el("div", { class: "subfield overlay-field" });
  private readonly chips = el("div", { class: "chips", role: "group" });
  private readonly clear = el("button", { type: "button", class: "link overlay-clear" }, "Clear");
  private readonly labels = el("input", { type: "checkbox" });
  private readonly toggle = el("label", { class: "overlay-toggle" }, this.labels, el("span", {}, "Show overlay labels"));
  private options: OverlayOption[] = [];
  private state: OverlayState = NO_OVERLAYS;

  constructor(id: string, private readonly onChange: (state: OverlayState) => void) {
    this.chips.setAttribute("aria-labelledby", `${id}-label`);
    this.root.append(
      el("div", { class: "overlay-head" }, el("span", { class: "sub-label", id: `${id}-label` }, "Overlay boundaries"), this.clear),
      this.chips,
      this.toggle,
    );
    this.clear.addEventListener("click", () => { this.emit({ layers: [], labels: true }); });
    this.labels.addEventListener("change", () => { this.emit({ layers: this.state.layers, labels: this.labels.checked }); });
  }

  /** `geographies`: the view's own list; the mapped one (`primary`) can't overlay itself. */
  render(geographies: readonly OverlayOption[], primary: Geography, state: OverlayState): void {
    this.state = state;
    this.options = geographies.filter((g) => g.geography !== primary);
    this.root.hidden = this.options.length === 0;
    this.clear.hidden = state.layers.length === 0;
    this.toggle.hidden = state.layers.length === 0;
    this.labels.checked = state.labels;
    this.chips.replaceChildren(
      ...this.options.map((g) => {
        const input = el("input", { type: "checkbox", value: g.geography });
        input.checked = state.layers.includes(g.geography);
        input.addEventListener("change", () => { this.emit({ layers: this.checked(), labels: this.state.labels }); });
        return el("label", { class: "chip overlay-chip" }, input, el("span", {}, createOverlaySwatch(g.geography), g.label));
      }),
    );
  }

  /** The checked chips, in the view's geography order. */
  private checked(): Geography[] {
    const on = new Set([...this.chips.querySelectorAll("input")].filter((i) => i.checked).map((i) => i.value));
    return this.options.map((o) => o.geography).filter((g) => on.has(g));
  }

  private emit(next: OverlayState): void {
    this.state = next;
    this.onChange(next);
  }
}
