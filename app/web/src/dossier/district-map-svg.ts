// Pure-SVG district map renderer with Franklin County locator inset.

import type { DossierMapData } from "./types";

export type MapLayerMode = "precincts" | "wards" | "outline";

const SVG_NS = "http://www.w3.org/2000/svg";
const FONT_FAMILY = "system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
const MAIN_FRAME: Frame = { x: 10, y: 10, w: 480, h: 340, padX: 18, padTop: 18, padBottom: 18 };
const INSET_FRAME: Frame = { x: 504, y: 20, w: 206, h: 206, padX: 12, padTop: 26, padBottom: 12 };

let clipSeq = 0;

interface Frame { x: number; y: number; w: number; h: number; padX: number; padTop: number; padBottom: number }
interface Rect { x1: number; y1: number; x2: number; y2: number }
interface LabelCandidate { text: string; cx: number; cy: number; area: number }
type Bounds = readonly [number, number, number, number];
type Projector = (lon: number, lat: number) => [number, number];

function svgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number>,
  text?: string,
): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  if (text !== undefined) el.textContent = text;
  return el;
}

function addTitle(el: SVGElement, text: string): void { el.append(svgEl("title", {}, text)); }

function geometryPolygons(geom: GeoJSON.Geometry | null | undefined): GeoJSON.Position[][][] {
  if (!geom) return [];
  if (geom.type === "Polygon") return [geom.coordinates];
  if (geom.type === "MultiPolygon") return geom.coordinates;
  if (geom.type === "GeometryCollection") return geom.geometries.flatMap(geometryPolygons);
  return [];
}

function boundsFromGeometries(geoms: readonly (GeoJSON.Geometry | null | undefined)[], fallback: Bounds): Bounds {
  let [minLon, minLat, maxLon, maxLat] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const geom of geoms) {
    for (const poly of geometryPolygons(geom)) {
      for (const ring of poly) {
        for (const [lon, lat] of ring) {
          if (lon === undefined || lat === undefined) continue;
          if (lon < minLon) minLon = lon;
          if (lon > maxLon) maxLon = lon;
          if (lat < minLat) minLat = lat;
          if (lat > maxLat) maxLat = lat;
        }
      }
    }
  }
  return Number.isFinite(minLon) ? [minLon, minLat, maxLon, maxLat] : fallback;
}

function makeProjector(bounds: Bounds, frame: Frame): Projector {
  const [minLon, minLat, maxLon, maxLat] = bounds;
  const midLat = (minLat + maxLat) / 2;
  const cosLat = Math.max(Math.cos((midLat * Math.PI) / 180), 0.1);
  const innerW = frame.w - 2 * frame.padX;
  const innerH = frame.h - frame.padTop - frame.padBottom;
  const scale = Math.min(
    innerW / Math.max((maxLon - minLon) * cosLat, 1e-6),
    innerH / Math.max(maxLat - minLat, 1e-6),
  );
  const midX = ((minLon + maxLon) / 2) * cosLat;
  const cx = frame.x + frame.w / 2;
  const cy = frame.y + frame.padTop + innerH / 2;
  return (lon: number, lat: number): [number, number] => [
    cx + (lon * cosLat - midX) * scale,
    cy - (lat - midLat) * scale,
  ];
}

function polygonsToPathD(polys: GeoJSON.Position[][][], proj: Projector): string {
  const parts: string[] = [];
  for (const poly of polys) {
    for (const ring of poly) {
      const segs: string[] = [];
      for (const [lon, lat] of ring) {
        if (lon === undefined || lat === undefined) continue;
        const [x, y] = proj(lon, lat);
        segs.push(`${segs.length === 0 ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`);
      }
      if (segs.length >= 3) parts.push(`${segs.join(" ")} Z`);
    }
  }
  return parts.join(" ");
}

function largestRingCentroid(
  polys: GeoJSON.Position[][][],
  proj: Projector,
): { cx: number; cy: number; area: number } | null {
  let best: { cx: number; cy: number; area: number } | null = null;
  for (const poly of polys) {
    const outer = poly[0];
    if (!outer || outer.length < 3) continue;
    let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const [lon, lat] of outer) {
      if (lon === undefined || lat === undefined) continue;
      const [x, y] = proj(lon, lat);
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    if (!Number.isFinite(minX)) continue;
    const area = (maxX - minX) * (maxY - minY);
    if (!best || area > best.area) best = { cx: (minX + maxX) / 2, cy: (minY + maxY) / 2, area };
  }
  return best;
}

function shortPrecinctLabel(name: string): string {
  const stripped = name.trim().replace(/^columbus\s+/i, "");
  return stripped.length > 12 ? stripped.replace(/\btownship\b/i, "TWP").slice(0, 12).trim() : stripped;
}

function shortWardLabel(name: string): string {
  const m = /\bward\s+(\d+[A-Z]?)\b/i.exec(name);
  return m?.[1] ? `W${m[1]}` : name.trim().replace(/^columbus\s+/i, "").slice(0, 10);
}

function renderLabels(parent: SVGGElement, candidates: LabelCandidate[], frame: Frame, fontSize: number): void {
  const placed: Rect[] = [];
  for (const c of [...candidates].sort((a, b) => b.area - a.area)) {
    const hw = (c.text.length * fontSize * 0.62) / 2 + 2;
    const hh = fontSize / 2 + 1.5;
    const box: Rect = { x1: c.cx - hw, y1: c.cy - hh, x2: c.cx + hw, y2: c.cy + hh };
    if (box.x1 < frame.x + 4 || box.x2 > frame.x + frame.w - 4) continue;
    if (box.y1 < frame.y + 4 || box.y2 > frame.y + frame.h - 4) continue;
    if (placed.some((p) => p.x1 < box.x2 && p.x2 > box.x1 && p.y1 < box.y2 && p.y2 > box.y1)) continue;
    placed.push(box);
    parent.append(svgEl("text", {
      x: c.cx.toFixed(1), y: c.cy.toFixed(1), "text-anchor": "middle", "dominant-baseline": "central",
      "font-family": FONT_FAMILY, "font-size": fontSize, "font-weight": 500, fill: "#2a2a28",
      stroke: "#fafaf8", "stroke-width": 2.6, "stroke-linejoin": "round", "paint-order": "stroke",
      "pointer-events": "none",
    }, c.text));
  }
}

function appendPrecinctLayer(parent: SVGGElement, data: DossierMapData, proj: Projector): LabelCandidate[] {
  const labels: LabelCandidate[] = [];
  for (const feat of data.precincts.features) {
    const polys = geometryPolygons(feat.geometry);
    const d = polygonsToPathD(polys, proj);
    if (!d) continue;
    const p = feat.properties;
    const isSplit = p.split_share < 0.9999;
    const attrs: Record<string, string | number> = {
      d, fill: isSplit ? "#dfe0dc" : "#f4f4f1", stroke: isSplit ? "#5f5f5c" : "#8c8c88",
      "stroke-width": isSplit ? 0.95 : 0.75, "fill-rule": "evenodd",
    };
    if (isSplit) attrs["stroke-dasharray"] = "3 2";
    const path = svgEl("path", attrs);
    addTitle(path, `${p.name} — ${isSplit ? `split (${(p.split_share * 100).toFixed(1)}% in district)` : "exact"}`);
    parent.append(path);
    const c = largestRingCentroid(polys, proj);
    if (c) labels.push({ text: shortPrecinctLabel(p.name), cx: c.cx, cy: c.cy, area: c.area });
  }
  return labels;
}

function appendWardLayer(parent: SVGGElement, data: DossierMapData, proj: Projector): LabelCandidate[] {
  const labels: LabelCandidate[] = [];
  for (const feat of data.wards.features) {
    const polys = geometryPolygons(feat.geometry);
    const d = polygonsToPathD(polys, proj);
    if (!d) continue;
    const p = feat.properties;
    const path = svgEl("path", { d, fill: "#eeefe9", stroke: "#5f5f5c", "stroke-width": 1.2, "fill-rule": "evenodd" });
    const status = p.partial_in_district ? "partial" : "whole";
    addTitle(path, `${p.name} — ${status} (${p.precincts_in_district}/${p.total_precincts_in_ward} precincts)`);
    parent.append(path);
    const c = largestRingCentroid(polys, proj);
    if (c) labels.push({ text: shortWardLabel(p.name), cx: c.cx, cy: c.cy, area: c.area });
  }
  return labels;
}

function renderMainMap(svg: SVGSVGElement, data: DossierMapData, mode: MapLayerMode, clipId: string): void {
  const proj = makeProjector(data.bounds, MAIN_FRAME);
  const g = svgEl("g", { "clip-path": `url(#${clipId})` });
  for (const feat of data.other_districts.features) {
    const d = polygonsToPathD(geometryPolygons(feat.geometry), proj);
    if (!d) continue;
    const path = svgEl("path", { d, fill: "#f1f1ef", stroke: "#d6d6d2", "stroke-width": 0.9, "fill-rule": "evenodd" });
    addTitle(path, feat.properties.name);
    g.append(path);
  }
  let labels = mode === "precincts" ? appendPrecinctLayer(g, data, proj)
    : mode === "wards" ? appendWardLayer(g, data, proj) : [];
  const distPolys = geometryPolygons(data.district.geometry);
  const distD = polygonsToPathD(distPolys, proj);
  if (distD) {
    const path = svgEl("path", {
      d: distD, fill: mode === "outline" ? "#eeeeea" : "none", stroke: "#222222",
      "stroke-width": 2.4, "stroke-linejoin": "round", "fill-rule": "evenodd",
    });
    addTitle(path, data.district_name);
    g.append(path);
  }
  if (mode === "outline") {
    const c = largestRingCentroid(distPolys, proj);
    if (c) labels = [{ text: data.district_name, cx: c.cx, cy: c.cy, area: c.area }];
  }
  renderLabels(g, labels, MAIN_FRAME, mode === "precincts" ? 9 : mode === "wards" ? 10.5 : 12);
  svg.append(g);
}

function appendFeaturePaths(
  g: SVGGElement,
  features: readonly GeoJSON.Feature[],
  proj: Projector,
  attrs: Record<string, string | number>,
): void {
  for (const feat of features) {
    const d = polygonsToPathD(geometryPolygons(feat.geometry), proj);
    if (d) g.append(svgEl("path", { d, "fill-rule": "evenodd", ...attrs }));
  }
}

function renderCountyInset(svg: SVGSVGElement, data: DossierMapData, clipId: string): void {
  svg.append(svgEl("rect", {
    x: INSET_FRAME.x, y: INSET_FRAME.y, width: INSET_FRAME.w, height: INSET_FRAME.h,
    fill: "#ffffff", stroke: "#d6d6d2", "stroke-width": 1, rx: 2,
  }));
  const geoms: (GeoJSON.Geometry | null | undefined)[] = [
    ...data.county.features.map((f) => f.geometry),
    ...data.other_districts.features.map((f) => f.geometry),
    data.district.geometry,
  ];
  const proj = makeProjector(boundsFromGeometries(geoms, data.bounds), INSET_FRAME);
  const g = svgEl("g", { "clip-path": `url(#${clipId})` });
  appendFeaturePaths(g, data.county.features, proj, { fill: "#f6f6f4", stroke: "#a8a8a3", "stroke-width": 1 });
  appendFeaturePaths(g, data.other_districts.features, proj, { fill: "#e6e6e2", stroke: "#ffffff", "stroke-width": 0.6 });
  appendFeaturePaths(g, [data.district], proj, { fill: "#222222", stroke: "#222222", "stroke-width": 0.8 });
  svg.append(g, svgEl("text", {
    x: INSET_FRAME.x + 8, y: INSET_FRAME.y + 15, "font-family": FONT_FAMILY,
    "font-size": 10, "font-weight": 600, fill: "#5f5f5c",
  }, "Franklin County"));
}

function addLegendRow(svg: SVGSVGElement, y: number, swatch: Record<string, string | number>, label: string): void {
  svg.append(svgEl("rect", { x: INSET_FRAME.x, y: y - 8, width: 12, height: 10, rx: 1, ...swatch }));
  svg.append(svgEl("text", { x: INSET_FRAME.x + 18, y, "font-family": FONT_FAMILY, "font-size": 10.5, fill: "#4a4a47" }, label));
}

function renderInsetCaption(svg: SVGSVGElement, data: DossierMapData, mode: MapLayerMode): void {
  const x = INSET_FRAME.x;
  const pCount = data.precincts.features.length;
  const sCount = data.precincts.features.filter((f) => f.properties.split_share < 0.9999).length;
  const wCount = data.wards.features.length;
  const partWards = data.wards.features.filter((f) => f.properties.partial_in_district).length;
  svg.append(svgEl("text", { x, y: 245, "font-family": FONT_FAMILY, "font-size": 13, "font-weight": 600, fill: "#222222" }, data.district_name));
  const pLabel = pCount === 1 ? "precinct" : "precincts";
  const wLabel = wCount === 1 ? "ward" : "wards";
  svg.append(svgEl("text", { x, y: 262, "font-family": FONT_FAMILY, "font-size": 11, fill: "#5f5f5c" },
    sCount > 0 ? `${pCount} ${pLabel} (${sCount} split)` : `${pCount} ${pLabel}`));
  svg.append(svgEl("text", { x, y: 277, "font-family": FONT_FAMILY, "font-size": 11, fill: "#5f5f5c" },
    partWards > 0 ? `${wCount} ${wLabel} (${partWards} partial)` : `${wCount} ${wLabel}`));
  if (mode === "precincts") {
    addLegendRow(svg, 300, { fill: "#f4f4f1", stroke: "#8c8c88", "stroke-width": 1 }, "Exact precinct");
    addLegendRow(svg, 317, { fill: "#dfe0dc", stroke: "#5f5f5c", "stroke-width": 1, "stroke-dasharray": "3 2" }, "Split precinct");
    addLegendRow(svg, 334, { fill: "none", stroke: "#222222", "stroke-width": 2 }, "District boundary");
  } else if (mode === "wards") {
    addLegendRow(svg, 300, { fill: "#eeefe9", stroke: "#5f5f5c", "stroke-width": 1.2 }, "Ward boundary");
    addLegendRow(svg, 317, { fill: "none", stroke: "#222222", "stroke-width": 2 }, "District boundary");
  } else {
    addLegendRow(svg, 300, { fill: "#eeeeea", stroke: "#222222", "stroke-width": 1.8 }, "Selected district");
    addLegendRow(svg, 317, { fill: "#f1f1ef", stroke: "#d6d6d2", "stroke-width": 1 }, "Adjacent districts");
  }
}

function addClipRect(defs: SVGDefsElement, id: string, frame: Frame): void {
  const clip = svgEl("clipPath", { id });
  clip.append(svgEl("rect", { x: frame.x, y: frame.y, width: frame.w, height: frame.h }));
  defs.append(clip);
}

export function renderDistrictSvg(data: DossierMapData, mode: MapLayerMode): SVGSVGElement {
  clipSeq += 1;
  const mainClipId = `district-map-main-clip-${clipSeq}`;
  const insetClipId = `district-map-inset-clip-${clipSeq}`;
  const svg = svgEl("svg", {
    viewBox: "0 0 720 360", role: "img",
    "aria-label": `${data.district_name} boundary map`,
    class: "district-map-svg",
  });
  const defs = svgEl("defs", {});
  addClipRect(defs, mainClipId, MAIN_FRAME);
  addClipRect(defs, insetClipId, INSET_FRAME);
  svg.append(defs);
  const frameRect = { x: MAIN_FRAME.x, y: MAIN_FRAME.y, width: MAIN_FRAME.w, height: MAIN_FRAME.h, stroke: "#d6d6d2", "stroke-width": 1, rx: 2 };
  svg.append(svgEl("rect", { ...frameRect, fill: "#fafaf8" }));
  renderMainMap(svg, data, mode, mainClipId);
  svg.append(svgEl("rect", { ...frameRect, fill: "none" }));
  renderCountyInset(svg, data, insetClipId);
  renderInsetCaption(svg, data, mode);
  return svg;
}
