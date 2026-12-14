import type { Map as MlMap } from "maplibre-gl";
import { describe, expect, it, vi } from "vitest";

import type { LoadedOverlay } from "../overlays";
import type { AreaCollection, Geography } from "../types";
import { OverlayLayers } from "./overlays";

/** A stand-in for MapLibre that keeps layers in stacking order, as `addLayer(layer, before)` does. */
function fakeMap(): { map: MlMap; order: () => string[]; visibility: Map<string, string>; sources: Map<string, { setData: ReturnType<typeof vi.fn> }>; specs: Map<string, Record<string, unknown>> } {
  const layers: { id: string; type: string; layout?: Record<string, unknown> }[] = [
    { id: "areas-highlight-line", type: "line" }, { id: "mask-fill", type: "fill" },
    { id: "basemap-label", type: "symbol", layout: { "text-font": ["Noto Sans Italic"] } },
    { id: "basemap-label-2", type: "symbol", layout: { "text-font": ["Noto Sans Bold"] } },
  ];
  const visibility = new Map<string, string>();
  const sources = new Map<string, { setData: ReturnType<typeof vi.fn> }>();
  const specs = new Map<string, Record<string, unknown>>();
  const map = {
    getStyle: () => ({ layers }),
    getLayoutProperty: (id: string, prop: string) => layers.find((l) => l.id === id)?.layout?.[prop],
    addSource: (id: string) => { sources.set(id, { setData: vi.fn(() => Promise.resolve()) }); },
    getSource: (id: string) => sources.get(id),
    addLayer: (spec: { id: string; type: string }, before?: string) => {
      specs.set(spec.id, spec);
      const at = before === undefined ? layers.length : layers.findIndex((l) => l.id === before);
      layers.splice(at, 0, { id: spec.id, type: spec.type });
    },
    setLayoutProperty: (id: string, prop: string, value: string) => { if (prop === "visibility") visibility.set(id, value); },
  } as unknown as MlMap;
  return { map, order: () => layers.map((l) => l.id), visibility, sources, specs };
}

function overlay(geography: Geography, id = "b1"): LoadedOverlay {
  const data: AreaCollection = { type: "FeatureCollection", features: [], geography, label: geography, boundary_set_id: id, retroactive: false, notes: [] };
  return { geography, label: geography, data };
}

describe("OverlayLayers", () => {
  it("keeps finer overlays under coarser ones whatever order they are first shown in", async () => {
    const { map, order } = fakeMap();
    const layers = new OverlayLayers(map, "areas-highlight-line");
    await layers.sync([overlay("council_district")], true);
    await layers.sync([overlay("precinct"), overlay("council_district"), overlay("ward")], true);
    const o = order();
    const at = (id: string): number => o.indexOf(id);
    // vector lines: precinct < ward < council, all under the hover outline and the county mask
    expect(at("overlay-precinct-line")).toBeLessThan(at("overlay-ward-hit"));
    expect(at("overlay-ward-line")).toBeLessThan(at("overlay-council_district-hit"));
    expect(at("overlay-council_district-line")).toBeLessThan(at("areas-highlight-line"));
    expect(at("areas-highlight-line")).toBeLessThan(at("mask-fill"));
    // each group is hit, halo, line
    expect(at("overlay-ward-hit")).toBeLessThan(at("overlay-ward-halo"));
    expect(at("overlay-ward-halo")).toBeLessThan(at("overlay-ward-line"));
    // labels: above the basemap's, finer under coarser
    expect(at("overlay-precinct-label")).toBeGreaterThan(at("basemap-label-2"));
    expect(at("overlay-precinct-label")).toBeLessThan(at("overlay-ward-label"));
    expect(at("overlay-ward-label")).toBeLessThan(at("overlay-council_district-label"));
  });

  it("hides what is no longer wanted, honors the labels switch, and reloads data only for a new boundary set", async () => {
    const { map, visibility, sources } = fakeMap();
    const layers = new OverlayLayers(map, "areas-highlight-line");
    await layers.sync([overlay("ward"), overlay("zcta")], false);
    expect(visibility.get("overlay-ward-line")).toBe("visible");
    expect(visibility.get("overlay-ward-label")).toBe("none");
    await layers.sync([overlay("ward")], true);
    expect(visibility.get("overlay-zcta-line")).toBe("none");
    expect(visibility.get("overlay-zcta-hit")).toBe("none");
    expect(visibility.get("overlay-ward-label")).toBe("visible");
    expect(sources.get("overlay-ward")?.setData).not.toHaveBeenCalled(); // same boundary set
    await layers.sync([overlay("ward", "b2")], true);
    expect(sources.get("overlay-ward")?.setData).toHaveBeenCalledTimes(1);
    expect(sources.get("overlay-ward-labels")?.setData).toHaveBeenCalledTimes(1);
  });

  it("styles dashed layers with a dasharray and solid ones without, and borrows an upright bold basemap font", async () => {
    const { map, specs } = fakeMap();
    const layers = new OverlayLayers(map, "areas-highlight-line");
    await layers.sync([overlay("ward"), overlay("council_district")], true);
    const paint = (id: string): Record<string, unknown> => specs.get(id)?.paint as Record<string, unknown>;
    expect(paint("overlay-ward-line")["line-dasharray"]).toEqual([2, 2]);
    expect("line-dasharray" in paint("overlay-council_district-line")).toBe(false);
    expect((specs.get("overlay-ward-label")?.layout as Record<string, unknown>)["text-font"]).toEqual(["Noto Sans Bold"]);
  });
});
