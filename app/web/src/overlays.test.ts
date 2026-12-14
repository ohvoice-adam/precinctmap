import { describe, expect, it, vi } from "vitest";

import type { Scale } from "./scales";
import type { OverlayState } from "./overlays";
import {
  OVERLAY_STYLES, OVERLAY_Z_ORDER, appendOverlayParams, fetchOverlayLayers, formatOverlayHit, largestPolygonFeatures,
  mergeNotes, overlayLines, overlayRawParams, overlaySwatchBackground, resolveOverlays,
} from "./overlays";
import { fromParams } from "./state";
import type { AreaCollection, Geography } from "./types";
import { OverlayControl, createOverlaySwatch } from "./ui/overlays";
import { renderLegend } from "./ui/legend";
import { Tooltip } from "./ui/tooltip";

const ALL: Geography[] = ["precinct", "council_district", "municipality", "ward", "zcta", "state_house", "state_senate"];

describe("resolveOverlays", () => {
  it("parses a comma list, trims, drops unknown and duplicate entries, and sorts in catalog order", () => {
    const s = resolveOverlays(ALL, "precinct", " zcta, ward ,bogus,zcta,,council_district");
    expect(s.layers).toEqual(["council_district", "ward", "zcta"]);
  });

  it("never overlays the mapped geography, nor one the view doesn't offer", () => {
    expect(resolveOverlays(ALL, "ward", "ward,precinct").layers).toEqual(["precinct"]);
    expect(resolveOverlays(["precinct", "ward"], "precinct", "zcta,ward").layers).toEqual(["ward"]);
  });

  it("labels default on, off only with ovl=0, and an empty state resets to on", () => {
    expect(resolveOverlays(ALL, "precinct", "ward").labels).toBe(true);
    expect(resolveOverlays(ALL, "precinct", "ward", "0").labels).toBe(false);
    expect(resolveOverlays(ALL, "precinct", "ward", "1").labels).toBe(true);
    expect(resolveOverlays(ALL, "precinct", undefined, "0")).toEqual({ layers: [], labels: true });
    expect(resolveOverlays(ALL, "precinct", "precinct", "0")).toEqual({ layers: [], labels: true });
  });
});

describe("overlay URL params", () => {
  it("omits both params when no overlay is on", () => {
    expect(appendOverlayParams(new URLSearchParams("g=precinct"), { layers: [], labels: true }).toString()).toBe("g=precinct");
    expect(overlayRawParams({ layers: [], labels: false })).toEqual({});
  });

  it("round-trips through the URL", () => {
    const state: OverlayState = { layers: ["ward", "state_senate"], labels: false };
    const search = `?${appendOverlayParams(new URLSearchParams({ g: "precinct" }), state).toString()}`;
    expect(search).toBe("?g=precinct&ov=ward%2Cstate_senate&ovl=0");
    const raw = fromParams(search);
    expect(raw.ov).toBe("ward,state_senate");
    expect(resolveOverlays(ALL, "precinct", raw.ov, raw.ovl)).toEqual(state);
    expect(overlayRawParams(state)).toEqual({ ov: "ward,state_senate", ovl: "0" });
    expect(overlayRawParams({ layers: ["ward"], labels: true })).toEqual({ ov: "ward" });
  });
});

describe("formatOverlayHit", () => {
  const f = (geography: Geography, name: string): string => formatOverlayHit({ geography, name });

  it("names the kind of area for every geography", () => {
    expect(f("precinct", "BEXLEY 01-A")).toBe("Precinct: BEXLEY 01-A");
    expect(f("council_district", "District 3")).toBe("Council District 3");
    expect(f("municipality", "Grove City")).toBe("Municipality: Grove City");
    expect(f("ward", "Columbus Ward 01")).toBe("Ward: Columbus Ward 01");
    expect(f("zcta", "43215")).toBe("ZIP 43215");
    expect(f("state_house", "House District 24")).toBe("Ohio House District 24");
    expect(f("state_senate", "Senate District 15")).toBe("Ohio Senate District 15");
  });

  it("doesn't repeat the kind when the name has it, and falls back for other names", () => {
    expect(f("zcta", "ZIP 43215")).toBe("ZIP 43215");
    expect(f("council_district", "Northland")).toBe("Council district: Northland");
    expect(f("state_house", "24")).toBe("Ohio House: 24");
    expect(f("state_senate", "15")).toBe("Ohio Senate: 15");
  });

  it("drops the precinct a tooltip already names", () => {
    const hits = [{ geography: "precinct" as const, name: "A" }, { geography: "ward" as const, name: "W" }];
    expect(overlayLines(hits, "A")).toEqual(["Ward: W"]);
    expect(overlayLines(hits)).toEqual(["Precinct: A", "Ward: W"]);
  });
});

describe("OVERLAY_STYLES", () => {
  it("covers every geography, in z-order, with a halo wider than the line", () => {
    expect([...OVERLAY_Z_ORDER].sort()).toEqual([...ALL].sort());
    expect(Object.keys(OVERLAY_STYLES).sort()).toEqual([...ALL].sort());
    for (const g of ALL) expect(OVERLAY_STYLES[g].haloWidth).toBeGreaterThan(OVERLAY_STYLES[g].width);
  });

  it("uses neutral ink only: no channel stands out, so never the red or blue range", () => {
    for (const g of ALL) {
      const c = OVERLAY_STYLES[g].color;
      const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(c)?.slice(1).map((h) => parseInt(h, 16));
      const rgb = hex ?? (/rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(c) ?? []).slice(1).map(Number);
      expect(rgb).toHaveLength(3);
      expect(Math.max(...rgb) - Math.min(...rgb)).toBeLessThan(16);
      expect(Math.max(...rgb)).toBeLessThan(80); // dark ink, legible over any fill
    }
  });

  it("tells layers apart by weight and dash, each combination used once", () => {
    const keys = ALL.map((g) => `${OVERLAY_STYLES[g].width}|${(OVERLAY_STYLES[g].dash ?? []).join(",")}`);
    expect(new Set(keys).size).toBe(ALL.length);
  });

  it("draws the legend swatch from the same style", () => {
    const css = decodeURIComponent(overlaySwatchBackground("state_senate"));
    expect(css).toContain("stroke-dasharray='12.5 5 3 5'"); // [5,2,1.2,2] x width 2.5
    expect(css).not.toContain("<<");
    expect(overlaySwatchBackground("council_district")).not.toContain("<svg"); // encoded, no raw markup
    expect(decodeURIComponent(overlaySwatchBackground("council_district"))).not.toContain("dasharray");
  });
});

function area(id: string, geometry: GeoJSON.Geometry): AreaCollection["features"][number] {
  return { type: "Feature", properties: { feature_id: id, name: id, jurisdiction: null }, geometry };
}
const square = (x: number, y: number, size: number): GeoJSON.Position[][] => [
  [[x, y], [x + size, y], [x + size, y + size], [x, y + size], [x, y]],
];
function collection(features: AreaCollection["features"], notes: string[] = []): AreaCollection {
  return { type: "FeatureCollection", features, geography: "ward", label: "Ward", boundary_set_id: "b", retroactive: false, notes };
}

describe("largestPolygonFeatures", () => {
  it("keeps polygons as they are", () => {
    const out = largestPolygonFeatures(collection([area("p", { type: "Polygon", coordinates: square(0, 0, 1) })]));
    expect(out.features).toHaveLength(1);
    expect(out.features[0]?.geometry.coordinates).toEqual(square(0, 0, 1));
  });

  it("labels a multipolygon once, on its largest part", () => {
    const multi: GeoJSON.Geometry = { type: "MultiPolygon", coordinates: [square(0, 0, 1), square(10, 10, 5), square(20, 0, 2)] };
    const out = largestPolygonFeatures(collection([area("m", multi)]));
    expect(out.features).toHaveLength(1);
    expect(out.features[0]?.geometry).toEqual({ type: "Polygon", coordinates: square(10, 10, 5) });
    expect(out.features[0]?.properties.feature_id).toBe("m");
  });

  it("handles empty collections, empty geometries and non-areas", () => {
    expect(largestPolygonFeatures(collection([])).features).toEqual([]);
    const odd = collection([
      area("e1", { type: "Polygon", coordinates: [] }),
      area("e2", { type: "MultiPolygon", coordinates: [] }),
      area("pt", { type: "Point", coordinates: [0, 0] }),
    ]);
    expect(largestPolygonFeatures(odd).features).toEqual([]);
  });
});

describe("mergeNotes and fetchOverlayLayers", () => {
  it("lists each note once, view notes first", () => {
    const o = { geography: "ward" as const, label: "Ward", data: collection([], ["B", "C"]) };
    expect(mergeNotes(["A", "B"], [o, o])).toEqual(["A", "B", "C"]);
    expect(mergeNotes([], [])).toEqual([]);
  });

  it("skips an overlay that fails to load, keeping the rest", async () => {
    const fetchMock = vi.fn((url: string) =>
      Promise.resolve(url.includes("/ward")
        ? { ok: false, status: 500, statusText: "boom", json: () => Promise.resolve({ detail: "boom" }) }
        : { ok: true, json: () => Promise.resolve(collection([])) }));
    vi.stubGlobal("fetch", fetchMock);
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const geos = [{ geography: "ward" as const, label: "Ward" }, { geography: "zcta" as const, label: "ZIP code area" }];
    const out = await fetchOverlayLayers(geos, ["ward", "zcta"], "2099-01-01");
    expect(out.map((o) => [o.geography, o.label])).toEqual([["zcta", "ZIP code area"]]);
    expect(error).toHaveBeenCalled();
    error.mockRestore();
    vi.unstubAllGlobals();
  });
});

describe("OverlayControl", () => {
  const geos = ALL.map((geography) => ({ geography, label: geography }));
  const setup = (state: OverlayState = { layers: [], labels: true }, primary: Geography = "precinct") => {
    const onChange = vi.fn();
    const control = new OverlayControl("t-ov", onChange);
    control.render(geos, primary, state);
    const boxes = (): HTMLInputElement[] => [...control.root.querySelectorAll<HTMLInputElement>(".chips input")];
    return { control, onChange, boxes };
  };

  it("lists every geography but the mapped one, each with a line swatch", () => {
    const { control, boxes } = setup();
    expect(boxes().map((b) => b.value)).not.toContain("precinct");
    expect(boxes()).toHaveLength(6);
    expect(control.root.querySelectorAll(".chip svg.overlay-swatch")).toHaveLength(6);
    expect(control.root.querySelector(".chips")?.getAttribute("aria-labelledby")).toBe("t-ov-label");
  });

  it("selects several, keeping catalog order and the labels choice", () => {
    const { boxes, onChange } = setup({ layers: ["ward"], labels: false });
    const zcta = boxes().find((b) => b.value === "zcta")!;
    zcta.checked = true;
    zcta.dispatchEvent(new Event("change"));
    expect(onChange).toHaveBeenLastCalledWith({ layers: ["ward", "zcta"], labels: false });
    const council = boxes().find((b) => b.value === "council_district")!;
    council.checked = true;
    council.dispatchEvent(new Event("change"));
    expect(onChange).toHaveBeenLastCalledWith({ layers: ["council_district", "ward", "zcta"], labels: false });
  });

  it("shows the labels switch and Clear only while a layer is on", () => {
    const off = setup();
    expect(off.control.root.querySelector<HTMLElement>(".overlay-toggle")?.hidden).toBe(true);
    expect(off.control.root.querySelector<HTMLElement>(".overlay-clear")?.hidden).toBe(true);
    const on = setup({ layers: ["ward"], labels: true });
    const toggle = on.control.root.querySelector<HTMLInputElement>(".overlay-toggle input")!;
    expect(on.control.root.querySelector<HTMLElement>(".overlay-clear")?.hidden).toBe(false);
    expect(toggle.checked).toBe(true);
    toggle.checked = false;
    toggle.dispatchEvent(new Event("change"));
    expect(on.onChange).toHaveBeenLastCalledWith({ layers: ["ward"], labels: false });
  });

  it("clears every layer and turns labels back on", () => {
    const { control, onChange } = setup({ layers: ["ward", "zcta"], labels: false });
    control.root.querySelector<HTMLButtonElement>(".overlay-clear")!.click();
    expect(onChange).toHaveBeenCalledWith({ layers: [], labels: true });
  });

  it("hides itself when there is nothing else to overlay", () => {
    const control = new OverlayControl("t-ov", vi.fn());
    control.render([{ geography: "precinct", label: "Precinct" }], "precinct", { layers: [], labels: true });
    expect(control.root.hidden).toBe(true);
    control.render([], "precinct", { layers: [], labels: true });
    expect(control.root.hidden).toBe(true);
  });

  it("draws the swatch in SVG: dashed layers dashed, solid layers solid", () => {
    const solid = createOverlaySwatch("council_district").querySelector("line")!;
    const dashed = createOverlaySwatch("municipality").querySelector("line")!;
    expect(solid.getAttribute("stroke-dasharray")).toBeNull();
    expect(dashed.getAttribute("stroke-dasharray")).toBe("10 5"); // [5, 2.5] x width 2
    expect(solid.getAttribute("stroke")).toBe("currentColor");
    expect(createOverlaySwatch("ward").getAttribute("aria-hidden")).toBe("true");
  });
});

describe("renderLegend overlays", () => {
  const scale: Scale = { kind: "sequential", title: "Share", bins: [{ color: "#d3eee7", label: "0-50%", from: 0, to: 0.5 }] };

  it("adds an overlay section only when overlays are on", () => {
    const target = document.createElement("section");
    renderLegend(target, scale, "precinct", new Map());
    expect(target.querySelector(".legend-overlays")).toBeNull();
    expect(target.querySelector(".legend-subhead")).toBeNull();
    renderLegend(target, scale, "precinct", new Map(), "results", undefined, [
      { geography: "ward", label: "Ward" }, { geography: "council_district", label: "Columbus council district" },
    ]);
    expect(target.querySelector(".legend-subhead")?.textContent).toBe("Overlay boundaries");
    const rows = [...target.querySelectorAll(".legend-overlays li.plain")];
    expect(rows.map((r) => r.querySelector(".r")?.textContent)).toEqual(["Ward", "Columbus council district"]);
    expect(rows[0]?.querySelector(".swatch.outlined")?.getAttribute("style")).toContain("data:image/svg+xml");
  });
});

describe("Tooltip overlay lines", () => {
  it("shows overlay lines in their own block, and none when there are none", () => {
    const tip = new Tooltip(document.createElement("div"));
    tip.show(["Area", "detail"], 1, 2);
    expect(tip.root.querySelector(".tooltip-overlays")).toBeNull();
    tip.show(["Area", "detail"], 1, 2, ["Ward: W1", "ZIP 43215"]);
    const block = tip.root.querySelector(".tooltip-overlays");
    expect([...(block?.children ?? [])].map((c) => c.textContent)).toEqual(["Ward: W1", "ZIP 43215"]);
    expect(tip.root.querySelector("strong")?.textContent).toBe("Area");
  });
});
