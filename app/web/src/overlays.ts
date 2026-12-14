// Overlay boundaries: extra built-in geographies drawn as outlines (and optional area labels) over
// the choropleth. Pure logic and the GeoJSON loader; the MapLibre layers live in map/overlays.ts.

import { fetchGeo } from "./api";
import type { AreaCollection, AreaProperties, Geography } from "./types";

/** Which overlay layers are on. `labels` is the "Show overlay labels" switch. */
export interface OverlayState {
  layers: Geography[];
  labels: boolean;
}

/** One overlay area under the pointer. */
export interface OverlayHit {
  geography: Geography;
  name: string;
}

/** Line style per geography: neutral ink with a white halo, told apart by weight and dash, never
 * by hue (the choropleth is the only color on screen). `dash` is in multiples of `width`. */
export interface OverlayStyleSpec {
  width: number;
  haloWidth: number;
  color: string;
  dash?: readonly number[];
  labelSize: number;
  labelMinZoom: number;
}

export interface LoadedOverlay {
  geography: Geography;
  label: string;
  data: AreaCollection;
}

export const NO_OVERLAYS: OverlayState = { layers: [], labels: true };

/** Bottom to top: finer areas under coarser ones, so the larger boundaries stay on top. */
export const OVERLAY_Z_ORDER: readonly Geography[] = [
  "precinct", "ward", "zcta", "municipality", "council_district", "state_house", "state_senate",
];

export const OVERLAY_STYLES: Record<Geography, OverlayStyleSpec> = {
  precinct: { width: 1.0, haloWidth: 2.2, color: "rgba(34, 34, 34, 0.78)", labelSize: 10, labelMinZoom: 13 },
  ward: { width: 1.5, haloWidth: 3.0, color: "#2c2c2a", dash: [2, 2], labelSize: 11, labelMinZoom: 11 },
  zcta: { width: 1.8, haloWidth: 3.4, color: "#2c2c2a", dash: [1, 2], labelSize: 11.5, labelMinZoom: 10 },
  municipality: { width: 2.0, haloWidth: 3.8, color: "#222222", dash: [5, 2.5], labelSize: 12, labelMinZoom: 9.5 },
  council_district: { width: 2.4, haloWidth: 4.4, color: "#1c1c1b", labelSize: 13, labelMinZoom: 9 },
  state_house: { width: 2.2, haloWidth: 4.0, color: "#222222", dash: [3, 2], labelSize: 12.5, labelMinZoom: 9 },
  state_senate: { width: 2.5, haloWidth: 4.5, color: "#1c1c1b", dash: [5, 2, 1.2, 2], labelSize: 13, labelMinZoom: 8.5 },
};

/** Overlays from the URL (`ov=ward,zcta`, `ovl=0`): only geographies the view offers, never the
 * mapped one, once each, in catalog order. Labels default on; with no layers there is nothing to label. */
export function resolveOverlays(
  available: readonly Geography[], primary: Geography, rawOv?: string, rawOvl?: string,
): OverlayState {
  const wanted = new Set((rawOv ?? "").split(",").map((s) => s.trim()));
  const layers = available.filter((g, i) => g !== primary && wanted.has(g) && available.indexOf(g) === i);
  return { layers, labels: layers.length === 0 ? true : rawOvl !== "0" };
}

/** Add `ov` / `ovl` to URL params; both are omitted when no overlay is on, so plain links stay plain. */
export function appendOverlayParams(params: URLSearchParams, state: OverlayState): URLSearchParams {
  if (state.layers.length === 0) return params;
  params.set("ov", state.layers.join(","));
  if (!state.labels) params.set("ovl", "0");
  return params;
}

/** The same two params as a raw selection fragment, to carry across other control changes. */
export function overlayRawParams(state: OverlayState): Partial<Record<"ov" | "ovl", string>> {
  if (state.layers.length === 0) return {};
  return { ov: state.layers.join(","), ...(state.labels ? {} : { ovl: "0" }) };
}

/** Tooltip line for an overlay area. Names the kind of area unless the name already does. */
export function formatOverlayHit(hit: OverlayHit): string {
  const { name } = hit;
  switch (hit.geography) {
    case "precinct": return `Precinct: ${name}`;
    case "council_district": return /^District\b/i.test(name) ? `Council ${name}` : `Council district: ${name}`;
    case "municipality": return `Municipality: ${name}`;
    case "ward": return `Ward: ${name}`;
    case "zcta": return /^ZIP\b/i.test(name) ? name : `ZIP ${name}`;
    case "state_house": return /^House\b/i.test(name) ? `Ohio ${name}` : `Ohio House: ${name}`;
    case "state_senate": return /^Senate\b/i.test(name) ? `Ohio ${name}` : `Ohio Senate: ${name}`;
  }
}

/** Tooltip lines for every overlay under the pointer. `hidePrecinct` drops the precinct the tooltip
 * already names (the gray context precinct in the council view). */
export function overlayLines(hits: readonly OverlayHit[], hidePrecinct: string | null = null): string[] {
  return hits.filter((h) => !(h.geography === "precinct" && h.name === hidePrecinct)).map(formatOverlayHit);
}

/** The view's notes plus each overlay's boundary notes, once each. */
export function mergeNotes(base: readonly string[], overlays: readonly LoadedOverlay[]): string[] {
  return [...new Set([...base, ...overlays.flatMap((o) => o.data.notes)])];
}

/** A CSS background showing the overlay's line (halo, then ink, dashed as on the map) over the
 * legend's light base, so the legend swatch can't drift from `OVERLAY_STYLES`. */
export function overlaySwatchBackground(geo: Geography): string {
  const s = OVERLAY_STYLES[geo];
  const [w, h] = [26, 12];
  const dash = s.dash ? ` stroke-dasharray='${s.dash.map((d) => +(d * s.width).toFixed(2)).join(" ")}'` : "";
  const line = (stroke: string, width: number, extra: string): string =>
    `<line x1='2' y1='${h / 2}' x2='${w - 2}' y2='${h / 2}' stroke='${stroke}' stroke-width='${width}'${extra}/>`;
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='${w}' height='${h}'>`
    + line("white", s.haloWidth, " stroke-linecap='round' stroke-opacity='0.85'")
    + line(s.color, s.width, ` stroke-linecap='${s.dash ? "butt" : "round"}'${dash}`) + "</svg>";
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") 0 0 / ${w}px ${h}px no-repeat #f4f3ef`;
}

function ringArea(ring: readonly GeoJSON.Position[]): number {
  let sum = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const [x1, y1] = ring[i] ?? [0, 0];
    const [x2, y2] = ring[i + 1] ?? [0, 0];
    sum += (x1 ?? 0) * (y2 ?? 0) - (x2 ?? 0) * (y1 ?? 0);
  }
  return Math.abs(sum) / 2;
}

function outerArea(polygon: readonly GeoJSON.Position[][]): number {
  return ringArea(polygon[0] ?? []);
}

/** One polygon per area for labels: a MultiPolygon keeps only its largest part (by planar outer-ring
 * area), so a name appears once on the main body instead of on every detached piece. */
export function largestPolygonFeatures(collection: AreaCollection): GeoJSON.FeatureCollection<GeoJSON.Polygon, AreaProperties> {
  const features: GeoJSON.Feature<GeoJSON.Polygon, AreaProperties>[] = [];
  for (const f of collection.features) {
    const g = f.geometry;
    let coordinates: GeoJSON.Position[][] | undefined;
    if (g.type === "Polygon") coordinates = g.coordinates;
    else if (g.type === "MultiPolygon") {
      coordinates = g.coordinates.reduce<GeoJSON.Position[][] | undefined>(
        (best, p) => (best === undefined || outerArea(p) > outerArea(best) ? p : best), undefined);
    }
    if (!coordinates?.[0]?.length) continue; // empty geometry: nothing to label
    features.push({ type: "Feature", properties: f.properties, geometry: { type: "Polygon", coordinates } });
  }
  return { type: "FeatureCollection", features };
}

/** Load each active overlay's boundaries for `date`, in `layers` order. A failed overlay is logged
 * and skipped: it must never take the choropleth down with it. */
export async function fetchOverlayLayers(
  geographies: readonly { geography: Geography; label: string }[], layers: readonly Geography[], date: string,
): Promise<LoadedOverlay[]> {
  const settled = await Promise.allSettled(layers.map((g) => fetchGeo(g, date)));
  const loaded: LoadedOverlay[] = [];
  settled.forEach((r, i) => {
    const geography = layers[i];
    if (geography === undefined) return;
    if (r.status === "rejected") {
      console.error(`overlay ${geography} failed`, r.reason);
      return;
    }
    loaded.push({ geography, label: geographies.find((g) => g.geography === geography)?.label ?? r.value.label, data: r.value });
  });
  return loaded;
}
