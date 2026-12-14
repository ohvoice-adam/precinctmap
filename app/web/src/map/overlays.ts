// Overlay boundary layers on the map: per geography a transparent hit layer (for hover lookups), a
// white halo, the ink line, and an optional name label. Layers are created lazily and kept in
// OVERLAY_Z_ORDER whatever order they're first shown in; turning one off only hides it.

import type { GeoJSONSource, Map as MlMap, MapMouseEvent } from "maplibre-gl";

import type { LoadedOverlay, OverlayHit } from "../overlays";
import { OVERLAY_STYLES, OVERLAY_Z_ORDER, largestPolygonFeatures } from "../overlays";
import type { Geography } from "../types";

const FALLBACK_FONT = ["Noto Sans Regular"];
const EXPRESSION_HEADS = new Set(["get", "literal", "case", "match", "coalesce", "step", "interpolate", "let", "var", "concat"]);

const ids = (geo: Geography): { source: string; labels: string; hit: string; halo: string; line: string; label: string } => ({
  source: `overlay-${geo}`,
  labels: `overlay-${geo}-labels`,
  hit: `overlay-${geo}-hit`,
  halo: `overlay-${geo}-halo`,
  line: `overlay-${geo}-line`,
  label: `overlay-${geo}-label`,
});

/** A font stack the basemap's glyph server really has: borrowed from its own labels (upright,
 * medium weight or heavier preferred), so overlay labels never 404 on glyphs. */
function pickLabelFont(map: MlMap): string[] {
  const stacks: string[][] = [];
  for (const layer of map.getStyle().layers) {
    if (layer.type !== "symbol") continue;
    const raw: unknown = map.getLayoutProperty(layer.id, "text-font");
    if (!Array.isArray(raw) || raw.length === 0 || !raw.every((f) => typeof f === "string")) continue;
    const stack: string[] = raw;
    if (!EXPRESSION_HEADS.has(stack[0] ?? "")) stacks.push(stack);
  }
  const upright = stacks.filter((s) => !s.some((f) => /italic|oblique/i.test(f)));
  return upright.find((s) => s.some((f) => /medium|semibold|bold/i.test(f))) ?? upright[0] ?? FALLBACK_FONT;
}

export class OverlayLayers {
  private readonly labelFont: string[];
  private readonly created = new Set<Geography>();
  private readonly loaded = new Map<Geography, string>(); // boundary_set_id on each source
  private activeOrder: Geography[] = [];

  /** `anchorBeforeId`: the layer the vector overlays go under (the hover outline, below the county mask). */
  constructor(private readonly map: MlMap, private readonly anchorBeforeId: string) {
    this.labelFont = pickLabelFont(map);
  }

  /** Show exactly `collections` (hiding every other overlay), loading data only when a boundary set changes. */
  async sync(collections: readonly LoadedOverlay[], showLabels: boolean): Promise<void> {
    const wanted = new Map(collections.map((c) => [c.geography, c]));
    this.activeOrder = OVERLAY_Z_ORDER.filter((g) => wanted.has(g));
    for (const geo of this.created) if (!wanted.has(geo)) this.setVisibility(geo, false, false);
    const loading: Promise<void>[] = [];
    for (const geo of this.activeOrder) {
      const c = wanted.get(geo);
      if (!c) continue;
      if (!this.created.has(geo)) this.create(geo, c);
      else if (this.loaded.get(geo) !== c.data.boundary_set_id) loading.push(this.setData(geo, c));
      this.loaded.set(geo, c.data.boundary_set_id);
      this.setVisibility(geo, true, showLabels);
    }
    await Promise.all(loading);
  }

  /** Overlay areas under the pointer, one per active overlay. */
  hitsAt(e: MapMouseEvent): OverlayHit[] {
    const hits: OverlayHit[] = [];
    for (const geography of this.activeOrder) {
      const f = this.map.queryRenderedFeatures(e.point, { layers: [ids(geography).hit] })[0];
      const name: unknown = f?.properties.name;
      if (typeof name === "string" && name) hits.push({ geography, name });
    }
    return hits;
  }

  private setData(geo: Geography, c: LoadedOverlay): Promise<void> {
    const source = (id: string): GeoJSONSource => this.map.getSource(id) as GeoJSONSource;
    const i = ids(geo);
    return Promise.all([source(i.source).setData(c.data), source(i.labels).setData(largestPolygonFeatures(c.data))]).then(() => undefined);
  }

  private setVisibility(geo: Geography, on: boolean, labels: boolean): void {
    const i = ids(geo);
    for (const id of [i.hit, i.halo, i.line]) this.map.setLayoutProperty(id, "visibility", on ? "visible" : "none");
    this.map.setLayoutProperty(i.label, "visibility", on && labels ? "visible" : "none");
  }

  /** The nearest already-created overlay above `geo`, whose layer `pick` names: `geo`'s layers go just under it. */
  private above(geo: Geography, pick: "hit" | "label"): string | undefined {
    const higher = OVERLAY_Z_ORDER.slice(OVERLAY_Z_ORDER.indexOf(geo) + 1).find((g) => this.created.has(g));
    return higher ? ids(higher)[pick] : undefined;
  }

  private create(geo: Geography, c: LoadedOverlay): void {
    const m = this.map;
    const [i, spec] = [ids(geo), OVERLAY_STYLES[geo]];
    const under = this.above(geo, "hit") ?? this.anchorBeforeId; // vector lines: under the hover outline and mask
    const top = this.above(geo, "label"); // labels: above the basemap's, coarser areas on top
    m.addSource(i.source, { type: "geojson", data: c.data });
    m.addSource(i.labels, { type: "geojson", data: largestPolygonFeatures(c.data) });
    m.addLayer({ id: i.hit, type: "fill", source: i.source, paint: { "fill-color": "rgba(0, 0, 0, 0)", "fill-opacity": 0 } }, under);
    m.addLayer({ id: i.halo, type: "line", source: i.source,
      layout: { "line-join": "round", "line-cap": "round" },
      paint: { "line-color": "rgba(255, 255, 255, 0.85)", "line-width": spec.haloWidth } }, under);
    m.addLayer({ id: i.line, type: "line", source: i.source,
      layout: { "line-join": "round", "line-cap": spec.dash ? "butt" : "round" },
      paint: { "line-color": spec.color, "line-width": spec.width, ...(spec.dash ? { "line-dasharray": [...spec.dash] } : {}) } }, under);
    m.addLayer({ id: i.label, type: "symbol", source: i.labels, minzoom: spec.labelMinZoom,
      layout: { "symbol-placement": "point", "text-field": ["get", "name"], "text-font": this.labelFont,
        "text-size": spec.labelSize, "text-max-width": 8, "text-padding": 6, "text-optional": true },
      paint: { "text-color": "#1c1c1b", "text-halo-color": "rgba(255, 255, 255, 0.92)", "text-halo-width": 2, "text-halo-blur": 0.5 } }, top);
    this.created.add(geo);
  }
}
