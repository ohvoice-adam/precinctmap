// Interactive MapLibre GL JS + printable SVG district map card.

import { Map as MlMap, NavigationControl, setWorkerUrl } from "maplibre-gl";
import type { FilterSpecification, MapLayerMouseEvent } from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";

import { BASEMAP_STYLE_URL } from "../map/config";
import { el } from "../ui/dom";
import { renderDistrictSvg } from "./district-map-svg";
import type { MapLayerMode } from "./district-map-svg";
import type { DossierMapData } from "./types";

setWorkerUrl(workerUrl);

export interface DistrictMapHandle {
  element: HTMLElement;
  cleanup: () => void;
}

const MODES: readonly { mode: MapLayerMode; label: string }[] = [
  { mode: "precincts", label: "Precincts" },
  { mode: "wards", label: "Wards" },
  { mode: "outline", label: "District only" },
];

const LEGEND_ITEMS: readonly { swatchClass: string; label: string }[] = [
  { swatchClass: "swatch-district", label: "District boundary" },
  { swatchClass: "swatch-exact", label: "Exact precinct" },
  { swatchClass: "swatch-split", label: "Split precinct" },
  { swatchClass: "swatch-ward", label: "Ward" },
  { swatchClass: "swatch-other", label: "Other districts" },
];

const PRECINCT_LAYERS = ["precincts-fill", "precincts-line-exact", "precincts-line-split", "precincts-hover"];
const WARD_LAYERS = ["wards-fill", "wards-line", "wards-hover"];
const NO_HOVER: FilterSpecification = ["==", ["get", "feature_id"], ""];

function propStr(props: Record<string, unknown>, key: string): string {
  const val = props[key];
  return typeof val === "string" ? val : "";
}

function propNum(props: Record<string, unknown>, key: string): number | null {
  const val = props[key];
  return typeof val === "number" && Number.isFinite(val) ? val : null;
}

function renderMapHeader(
  districtName: string,
  initialMode: MapLayerMode,
  disabled: boolean,
  onSelect: (mode: MapLayerMode) => void,
): { header: HTMLElement; setActive: (mode: MapLayerMode) => void } {
  const buttons = new Map<MapLayerMode, HTMLButtonElement>();
  const controls = el(
    "div",
    { class: "district-map-controls", role: "group", "aria-label": "Map layer mode" },
    ...MODES.map(({ mode, label }) => {
      const active = mode === initialMode;
      const btn = el(
        "button",
        { type: "button", class: active ? "active" : undefined, "aria-pressed": String(active), disabled },
        label,
      );
      btn.addEventListener("click", () => { onSelect(mode); });
      buttons.set(mode, btn);
      return btn;
    }),
  );
  const titleWrap = el(
    "div",
    {},
    el("p", { class: "district-map-eyebrow" }, "DISTRICT MAP"),
    el("h2", { class: "district-map-title" }, districtName),
  );
  const setActive = (next: MapLayerMode): void => {
    for (const [mode, btn] of buttons) {
      const active = mode === next;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-pressed", String(active));
    }
  };
  return { header: el("div", { class: "district-map-head" }, titleWrap, controls), setActive };
}

function renderMapLegend(): HTMLElement {
  return el(
    "div",
    { class: "district-map-legend" },
    ...LEGEND_ITEMS.map(({ swatchClass, label }) =>
      el("span", { class: "legend-item" }, el("span", { class: `legend-swatch ${swatchClass}` }), label),
    ),
    el("a", { class: "district-map-link", href: "/?g=council_district" }, "Open full interactive map →"),
  );
}

function addDistrictLayers(map: MlMap, data: DossierMapData): void {
  map.addSource("other-districts", { type: "geojson", data: data.other_districts });
  map.addSource("precincts", { type: "geojson", data: data.precincts });
  map.addSource("wards", { type: "geojson", data: data.wards });
  map.addSource("district", { type: "geojson", data: { type: "FeatureCollection", features: [data.district] } });
  const beforeId = map.getStyle().layers.find((l) => l.type === "symbol")?.id;
  const add = (layer: Parameters<MlMap["addLayer"]>[0]): void => { map.addLayer(layer, beforeId); };
  const isSplit: FilterSpecification = ["<", ["coalesce", ["get", "split_share"], 1], 0.9999];
  const isExact: FilterSpecification = [">=", ["coalesce", ["get", "split_share"], 1], 0.9999];

  add({ id: "other-districts-fill", type: "fill", source: "other-districts",
    paint: { "fill-color": "#f1f1ef", "fill-opacity": 0.45 } });
  add({ id: "other-districts-line", type: "line", source: "other-districts",
    paint: { "line-color": "#d6d6d2", "line-width": 0.9 } });
  add({ id: "precincts-fill", type: "fill", source: "precincts", paint: {
    "fill-color": ["case", isSplit, "#e7dfd0", "#e4e8ee"],
    "fill-opacity": ["case", isSplit, 0.7, 0.62],
  } });
  add({ id: "precincts-line-exact", type: "line", source: "precincts", filter: isExact,
    paint: { "line-color": "#8c8c88", "line-width": 0.8 } });
  add({ id: "precincts-line-split", type: "line", source: "precincts", filter: isSplit,
    paint: { "line-color": "#5f5f5c", "line-width": 1.1, "line-dasharray": [3, 2] } });
  add({ id: "wards-fill", type: "fill", source: "wards", layout: { visibility: "none" },
    paint: { "fill-color": "#eeefe9", "fill-opacity": 0.58 } });
  add({ id: "wards-line", type: "line", source: "wards", layout: { visibility: "none" },
    paint: { "line-color": "#5f5f5c", "line-width": 1.2 } });
  add({ id: "precincts-hover", type: "line", source: "precincts", filter: NO_HOVER,
    paint: { "line-color": "#222222", "line-width": 1.8 } });
  add({ id: "wards-hover", type: "line", source: "wards", layout: { visibility: "none" }, filter: NO_HOVER,
    paint: { "line-color": "#222222", "line-width": 2 } });
  add({ id: "district-line", type: "line", source: "district",
    paint: { "line-color": "#222222", "line-width": 2.5 } });
}

function applyMapMode(map: MlMap, mode: MapLayerMode): void {
  const setVis = (ids: readonly string[], visible: boolean): void => {
    const vis = visible ? "visible" : "none";
    for (const id of ids) {
      if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", vis);
    }
  };
  setVis(PRECINCT_LAYERS, mode === "precincts");
  setVis(WARD_LAYERS, mode === "wards");
  if (map.getLayer("precincts-hover")) map.setFilter("precincts-hover", NO_HOVER);
  if (map.getLayer("wards-hover")) map.setFilter("wards-hover", NO_HOVER);
}

function showTooltip(
  tooltip: HTMLElement,
  host: HTMLElement,
  x: number,
  y: number,
  title: string,
  details: readonly string[],
): void {
  tooltip.replaceChildren(
    el("strong", {}, title),
    ...details.filter((d) => d.length > 0).map((d) => el("div", {}, d)),
  );
  const maxX = Math.max(8, host.clientWidth - 220);
  const maxY = Math.max(8, host.clientHeight - 72);
  tooltip.style.transform = `translate(${Math.min(Math.max(8, x + 12), maxX)}px, ${Math.min(Math.max(8, y + 12), maxY)}px)`;
  tooltip.hidden = false;
}

function bindHover(map: MlMap, host: HTMLElement, tooltip: HTMLElement): void {
  const clear = (hoverLayer: string): void => {
    if (map.getLayer(hoverLayer)) map.setFilter(hoverLayer, NO_HOVER);
    tooltip.hidden = true;
    map.getCanvas().style.cursor = "";
  };
  const onPrecinctMove = (e: MapLayerMouseEvent): void => {
    const props = e.features?.[0]?.properties as Record<string, unknown> | undefined;
    if (!props) { clear("precincts-hover"); return; }
    const id = propStr(props, "feature_id");
    map.setFilter("precincts-hover", ["==", ["get", "feature_id"], id]);
    map.getCanvas().style.cursor = "pointer";
    const share = propNum(props, "split_share") ?? 1;
    const splitLine = share < 0.9999 ? `Split (${(share * 100).toFixed(1)}% pop)` : "Whole precinct";
    showTooltip(tooltip, host, e.point.x, e.point.y, propStr(props, "name"), [propStr(props, "ward_name"), splitLine]);
  };
  const onWardMove = (e: MapLayerMouseEvent): void => {
    const props = e.features?.[0]?.properties as Record<string, unknown> | undefined;
    if (!props) { clear("wards-hover"); return; }
    const id = propStr(props, "feature_id");
    map.setFilter("wards-hover", ["==", ["get", "feature_id"], id]);
    map.getCanvas().style.cursor = "pointer";
    const inDist = propNum(props, "precincts_in_district") ?? 0;
    const total = propNum(props, "total_precincts_in_ward") ?? 0;
    const kind = props.partial_in_district === true ? "Partial ward" : "Full ward";
    showTooltip(tooltip, host, e.point.x, e.point.y, propStr(props, "name"), [`${kind} (${inDist}/${total} precincts)`]);
  };
  map.on("mousemove", "precincts-fill", onPrecinctMove);
  map.on("mouseleave", "precincts-fill", () => { clear("precincts-hover"); });
  map.on("mousemove", "wards-fill", onWardMove);
  map.on("mouseleave", "wards-fill", () => { clear("wards-hover"); });
}

interface InteractiveMapController {
  setMode: (mode: MapLayerMode) => void;
  cleanup: () => void;
}

function createMapInstance(canvasEl: HTMLElement, bounds: [number, number, number, number]): MlMap {
  const inst = new MlMap({
    container: canvasEl,
    style: BASEMAP_STYLE_URL,
    bounds,
    fitBoundsOptions: { padding: 28 },
    canvasContextAttributes: { preserveDrawingBuffer: true },
    attributionControl: { compact: true },
  });
  inst.addControl(new NavigationControl({ showCompass: false }), "bottom-right");
  return inst;
}

function fitMapToBounds(inst: MlMap, bounds: [number, number, number, number]): void {
  inst.resize();
  inst.fitBounds(bounds, { padding: 28, duration: 0 });
}

function mountInteractiveMap(
  card: HTMLElement,
  interactiveEl: HTMLElement,
  canvasEl: HTMLElement,
  tooltipEl: HTMLElement,
  mapData: DossierMapData,
  getMode: () => MapLayerMode,
): InteractiveMapController {
  let map: MlMap | null = null;
  let loaded = false;
  let rafId = 0;
  const destroy = (): void => {
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
    const inst = map;
    map = null;
    if (inst) try { inst.remove(); } catch { /* ignore teardown failures */ }
  };
  const fallback = (): void => {
    card.classList.remove("has-webgl");
    interactiveEl.hidden = true;
    destroy();
  };
  try {
    const inst = createMapInstance(canvasEl, mapData.bounds);
    map = inst;
    card.classList.add("has-webgl");
    rafId = requestAnimationFrame(() => {
      rafId = 0;
      if (map === inst && canvasEl.isConnected) fitMapToBounds(inst, mapData.bounds);
    });
    inst.on("error", () => { if (!loaded) fallback(); });
    inst.on("load", () => {
      if (map !== inst) return;
      loaded = true;
      fitMapToBounds(inst, mapData.bounds);
      addDistrictLayers(inst, mapData);
      applyMapMode(inst, getMode());
      bindHover(inst, interactiveEl, tooltipEl);
    });
  } catch { fallback(); }
  return {
    setMode: (mode: MapLayerMode): void => {
      tooltipEl.hidden = true;
      if (map && loaded) applyMapMode(map, mode);
    },
    cleanup: destroy,
  };
}

export function renderDistrictMapCard(
  districtName: string,
  mapData: DossierMapData | null,
  loading = false,
): DistrictMapHandle {
  let mode: MapLayerMode = "precincts";
  const noop = (): void => undefined;

  if (loading || mapData === null) {
    const { header } = renderMapHeader(districtName, mode, true, noop);
    const body = loading
      ? el("div", { class: "loading-state", role: "status" }, "Loading district map…")
      : el("div", { class: "status-banner", role: "status" }, "District boundary geometry is not available right now.");
    const card = el(
      "section",
      { class: "district-map-card", "aria-label": "District map" },
      header,
      el("div", { class: "district-map-stage" }, body),
    );
    return { element: card, cleanup: noop };
  }

  const printWrap = el("div", { class: "district-map-print" }, renderDistrictSvg(mapData, mode));
  const canvasEl = el("div", { class: "district-map-canvas" });
  const tooltipEl = el("div", { class: "district-map-tooltip", hidden: true });
  const interactiveEl = el("div", { class: "district-map-interactive" }, canvasEl, tooltipEl);
  let controller: InteractiveMapController | null = null;

  const { header, setActive } = renderMapHeader(districtName, mode, false, (next) => {
    if (next === mode) return;
    mode = next;
    setActive(next);
    printWrap.replaceChildren(renderDistrictSvg(mapData, next));
    controller?.setMode(next);
  });

  const card = el(
    "section",
    { class: "district-map-card", "aria-label": "District map" },
    header,
    el("div", { class: "district-map-stage" }, printWrap, interactiveEl),
    renderMapLegend(),
  );
  controller = mountInteractiveMap(card, interactiveEl, canvasEl, tooltipEl, mapData, () => mode);
  return { element: card, cleanup: controller.cleanup };
}
