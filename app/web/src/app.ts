// Glue: selection -> data -> map paint, legend, notes; hover tooltip; click detail; URL state.

import { fetchCatalog, fetchGeo, fetchResults } from "./api";
import type { AreaState } from "./map/view";
import { AreaMap } from "./map/view";
import { loadMeasure } from "./measures/layer";
import type { Dataset, MeasureCatalog, MeasureSelection, MeasureStats } from "./measures/model";
import { measureTooltip, resolveMeasure } from "./measures/model";
import { MeasureControls, renderMeasureSidebar } from "./measures/ui";
import type { AreaValue, DeltaView, MetricContext } from "./metrics";
import { fitValues, metricContext, viewValues } from "./metrics";
import type { LoadedOverlay, OverlayState } from "./overlays";
import { NO_OVERLAYS, appendOverlayParams, fetchOverlayLayers, mergeNotes, overlayLines, overlayRawParams, resolveOverlays } from "./overlays";
import { binOf, deltaScale, scaleFor } from "./scales";
import type { RawSelection, Selection } from "./state";
import { applyChange, findContest, findElection, fromParams, resolve, toParams } from "./state";
import type { AreaCollection, Catalog, Results } from "./types";
import type { Change } from "./state";
import { Controls } from "./ui/controls";
import { el } from "./ui/dom";
import { STATUS_TEXT, deltaTooltipLines, marginSides, tooltipLines } from "./ui/format";
import { measureOnlyButton } from "./ui/export";
import { AreaTable } from "./ui/table";
import { deltaTable, measureTable, resultsTable } from "./ui/table-rows";
import { OpacitySlider } from "./ui/opacity";
import { ViewToggle } from "./ui/viewmode";
import { renderLegend } from "./ui/legend";
import type { DetailTarget } from "./ui/detail-load";
import { loadDetail } from "./ui/detail-load";
import { ChipGroup } from "./ui/steps";
import { renderResultsSidebar } from "./ui/sidebar";
import { keepClearOfSheet, placeDetail, touchTracker } from "./ui/phone";
import { Tooltip } from "./ui/tooltip";

/** Short names for the Data switch (the catalog labels carry the vintage, shown in the sheet). */
const DATASET_LABELS: Record<Dataset, string> = { property: "Property", census: "Census" };

/** The stage: a bar (view switch), and a body holding the map pane, table, panel and tooltip. */
export interface Stage {
  stage: HTMLElement;
  bar: HTMLElement;
  body: HTMLElement;
  mapEl: HTMLElement;
}

interface View {
  results: Results;
  ctx: MetricContext;
  values: Map<string, AreaValue>;
  delta: DeltaView | null;
}

export class App {
  private catalog: Catalog | null = null;
  private sel: Selection | null = null;
  private view: View | null = null;
  private areasKey = "";
  private seq = 0;
  private overlays: OverlayState = NO_OVERLAYS;
  private readonly controls = new Controls((c) => void this.change(c), (o) => void this.changeOverlays(o));
  private readonly measureControls = new MeasureControls((c) => void this.changeMeasure(c), (o) => void this.changeOverlays(o));
  private readonly dataset = new ChipGroup("ctl-dataset", (d) => {
    const g = (this.mode === "results" ? this.sel?.geography : this.msel?.geography) ?? "precinct";
    void this.load({ ...(d === "results" ? { g } : { d, g }), ...overlayRawParams(this.overlays) }, true);
  }, true);
  private mode: "results" | Dataset = "results";
  private msel: MeasureSelection | null = null;
  private mstats: MeasureStats | null = null;
  private readonly summary = el("section", { class: "summary", "aria-live": "polite" });
  private readonly legend = el("section", { class: "legend" });
  private readonly notes = el("section", { class: "notes" });
  private readonly exports = el("section", { class: "exports" });
  private readonly panel = el("aside", { class: "detail", "aria-label": "Area details" });
  private readonly map: AreaMap;
  private readonly tooltip: Tooltip;
  private readonly table = new AreaTable((id) => void this.openDetail(id), (id) => { this.map.setHover(id); });

  constructor(sidebar: HTMLElement, { stage, bar, body, mapEl }: Stage) {
    this.dataset.root.removeAttribute("aria-labelledby");
    this.dataset.root.setAttribute("aria-label", "Data");
    sidebar.append(this.dataset.root, this.controls.root, this.measureControls.root, this.summary, this.legend, this.notes, this.exports);
    this.controls.root.hidden = true; // until the catalog says which set applies
    this.measureControls.root.hidden = true;
    this.panel.hidden = true;
    body.append(this.table.root);
    placeDetail(this.panel, body, sidebar.firstElementChild ?? this.dataset.root);
    this.map = new AreaMap(mapEl);
    this.tooltip = new Tooltip(body);
    const toggle = new ViewToggle((view) => {
      stage.dataset.view = view;
      if (view !== "table") this.map.map.resize();
    });
    const opacity = new OpacitySlider((factor) => {
      // The layers exist once the map has loaded; the slider's first apply waits for that.
      void this.map.ready.then(() => { this.map.setFillOpacity(factor); });
    });
    bar.append(toggle.root, opacity.root);
    toggle.apply();
    opacity.apply();
    void this.map.ready.then(() => { keepClearOfSheet(sidebar, mapEl, (px) => { this.map.setLeftInset(px); }); });
    const touching = touchTracker(mapEl);
    this.map.map.on("mousemove", (e) => {
      if (touching()) return; // a tap: the detail panel answers it, not the hover card
      this.hover(e.point.x, e.point.y, this.map.hitAt(e));
    });
    this.map.map.on("mouseout", () => { this.tooltip.hide(); this.map.setHover(null); });
    this.map.map.on("click", (e) => {
      const hit = this.map.hitAt(e);
      if (hit?.kind === "area") void this.openDetail(hit.featureId, true);
    });
    window.addEventListener("popstate", () => void this.load(fromParams(location.search), false));
    document.addEventListener("keydown", (e) => { if (e.key === "Escape") this.closeDetail(); });
  }

  async start(): Promise<void> {
    this.catalog = await fetchCatalog();
    const measures = this.measureCatalogs();
    this.dataset.root.hidden = measures.length === 0;
    if (this.catalog.elections.length === 0 && measures.length === 0) {
      this.summary.replaceChildren(el("p", {}, "No elections have been loaded yet. An admin can add one from the upload page."));
      return;
    }
    await this.map.ready;
    await this.load(fromParams(location.search), false);
  }

  private async change(c: Change): Promise<void> {
    if (this.sel) await this.load({ ...applyChange(this.sel, c), ...overlayRawParams(this.overlays) }, true);
  }

  private async changeMeasure(c: Partial<MeasureSelection>): Promise<void> {
    const raw = this.measureRaw(c);
    if (raw) await this.load({ ...raw, ...overlayRawParams(this.overlays) }, true);
  }

  /** Overlay boundaries changed: the same view, with the new overlays. */
  private async changeOverlays(next: OverlayState): Promise<void> {
    const raw = this.mode === "results" ? (this.sel ? applyChange(this.sel, {}) : null) : this.measureRaw();
    if (raw) await this.load({ ...raw, ...overlayRawParams(next) }, true);
  }

  /** The current property or census view as URL fields, with `c` applied. */
  private measureRaw(c: Partial<MeasureSelection> = {}): RawSelection | null {
    if (!this.msel || this.mode === "results") return null;
    const scale = c.scale ?? this.msel.scale;
    return { d: this.mode, pm: c.metric ?? this.msel.metric, g: c.geography ?? this.msel.geography, ...(scale === "relative" ? { sc: "rel" } : {}) };
  }

  /** Put the view in the address bar (a new history entry on a user's change). */
  private syncUrl(params: URLSearchParams, push: boolean): void {
    const url = `?${appendOverlayParams(params, this.overlays).toString()}`;
    if (push) history.pushState(null, "", url);
    else history.replaceState(null, "", url);
  }

  /** Loaded area-statistics datasets, in Data-selector order. */
  private measureCatalogs(): MeasureCatalog[] {
    return [this.catalog?.property, this.catalog?.census].filter((c): c is MeasureCatalog => !!c);
  }

  private async load(raw: RawSelection, push: boolean): Promise<void> {
    if (!this.catalog) return;
    const measures = this.measureCatalogs();
    const cat = measures.find((c) => c.dataset === raw.d) ?? (this.catalog.elections.length === 0 ? measures[0] : undefined);
    this.mode = cat ? cat.dataset : "results";
    this.dataset.render([{ value: "results", label: "Election results" },
      ...measures.map((c) => ({ value: c.dataset, label: DATASET_LABELS[c.dataset] }))], this.mode);
    this.controls.root.hidden = this.mode !== "results";
    this.measureControls.root.hidden = this.mode === "results";
    if (cat) {
      const msel = resolveMeasure(cat, raw.pm, raw.g, raw.sc);
      this.msel = msel;
      this.overlays = resolveOverlays(cat.geographies.map((g) => g.geography), msel.geography, raw.ov, raw.ovl);
      const params = new URLSearchParams({ d: cat.dataset, pm: msel.metric, g: msel.geography });
      if (msel.scale === "relative") params.set("sc", "rel");
      this.syncUrl(params, push);
      this.measureControls.render(cat, msel, this.overlays);
      await this.drawMeasure(cat, msel);
      return;
    }
    const sel = resolve(this.catalog, raw);
    if (!sel) return;
    this.sel = sel;
    this.overlays = resolveOverlays(findElection(this.catalog, sel).geographies.map((g) => g.geography), sel.geography, raw.ov, raw.ovl);
    this.syncUrl(toParams(sel), push);
    this.controls.render(this.catalog, sel, this.overlays);
    await this.draw(sel);
  }

  private async draw(sel: Selection): Promise<void> {
    if (!this.catalog) return;
    const token = ++this.seq;
    const election = findElection(this.catalog, sel);
    const council = sel.geography === "council_district";
    const other = sel.metric === "delta" ? sel.compare : null;
    const [areas, county, context, results, otherResults, overlays] = await Promise.all([
      fetchGeo(sel.geography, election.date),
      fetchGeo("county", election.date),
      council ? fetchGeo("precinct", election.date) : Promise.resolve(null),
      fetchResults(sel.election, sel.contest, sel.geography),
      other ? fetchResults(sel.election, other, sel.geography) : Promise.resolve(null),
      fetchOverlayLayers(election.geographies, this.overlays.layers, election.date),
    ]);
    if (token !== this.seq) return; // a newer selection superseded this one
    const key = `${areas.boundary_set_id}|${sel.geography}|results`;
    if (key !== this.areasKey && !(await this.showAreas(key, token, areas, context, county))) return;
    if (!(await this.showOverlays(overlays, token))) return;
    const ctx = metricContext(results, sel);
    const { values, delta } = viewValues(areas.features.map((f) => f.properties.feature_id), ctx, results, otherResults, sel);
    // The fitted scale is sized from areas with enough votes to be shown (not the hatched ones).
    const fit = sel.scale === "relative" ? fitValues(values) : null;
    const scale = delta ? deltaScale(delta.names[0], delta.names[1]) : scaleFor(ctx, results, fit);
    const states = new Map<string, AreaState>();
    for (const [id, v] of values) states.set(id, { status: v.status, bin: binOf(scale, v.value, v.leader) });
    this.view = { results, ctx, values, delta };
    this.table.render(delta
      ? deltaTable(areas, values, [results, delta.other], delta.names)
      : resultsTable(areas, values, ctx, results, findContest(this.catalog, sel).name));
    this.map.paint(scale.bins.map((b) => b.color), states);
    const legendKind = results.type === "turnout" ? "turnout" : "results";
    renderLegend(this.legend, scale, sel.geography, states, legendKind, undefined, overlays);
    renderResultsSidebar({ summary: this.summary, notes: this.notes, exports: this.exports }, sel, results, ctx, delta, this.measureOnly(), mergeNotes([], overlays));
  }

  /** Swap the map's areas. setAreas replaces them before it resolves, so the key is cleared first:
   * a draw superseded mid-swap must not leave a key naming areas the map no longer shows.
   * Returns false when a newer selection took over. */
  private async showAreas(
    key: string,
    token: number,
    areas: AreaCollection,
    context: AreaCollection | null,
    county: AreaCollection,
  ): Promise<boolean> {
    this.areasKey = "";
    await this.map.setAreas(areas, context, county);
    if (token !== this.seq) return false;
    this.areasKey = key;
    this.closeDetail();
    return true;
  }

  /** Show the overlay boundaries (they follow every draw). Returns false when a newer selection took over. */
  private async showOverlays(overlays: readonly LoadedOverlay[], token: number): Promise<boolean> {
    await this.map.setOverlays(overlays, this.overlays.labels);
    return token === this.seq;
  }

  private async drawMeasure(cat: MeasureCatalog, msel: MeasureSelection): Promise<void> {
    const token = ++this.seq;
    const [d, overlays] = await Promise.all([
      loadMeasure(cat.dataset, msel, cat.as_of),
      fetchOverlayLayers(cat.geographies, this.overlays.layers, cat.as_of),
    ]);
    if (token !== this.seq) return;
    const key = `${d.areas.boundary_set_id}|${msel.geography}|${cat.dataset}`;
    if (key !== this.areasKey && !(await this.showAreas(key, token, d.areas, d.context, d.county))) return;
    if (!(await this.showOverlays(overlays, token))) return;
    this.mstats = d.stats;
    this.table.render(measureTable(d.areas, d.stats));
    this.map.paint(d.scale.bins.map((b) => b.color), d.states);
    renderLegend(this.legend, d.scale, msel.geography, d.states, cat.dataset, d.stats.universe ?? undefined, overlays);
    renderMeasureSidebar(this.summary, this.notes, this.exports, d.stats, cat, this.measureOnly(), mergeNotes([], overlays));
  }

  private measureOnly(): HTMLButtonElement {
    return measureOnlyButton(() => this.table.current);
  }

  private hover(x: number, y: number, hit: ReturnType<AreaMap["hitAt"]>): void {
    // Overlay areas under the pointer; the gray context precinct is already the tooltip's title.
    const extras = hit && hit.kind !== "outside_county" ? overlayLines(hit.overlays, hit.kind === "not_in_columbus" ? hit.name : null) : [];
    if (hit?.kind === "area" && this.mode !== "results" && this.mstats) {
      this.map.setHover(hit.featureId);
      this.tooltip.show(measureTooltip(hit.name, this.mstats, hit.featureId), x, y, extras);
      return;
    }
    if (!hit || (!this.view && hit.kind === "area")) {
      this.tooltip.hide();
      this.map.setHover(null);
      return;
    }
    if (hit.kind !== "area") {
      this.map.setHover(null);
      const text = hit.kind === "outside_county" ? STATUS_TEXT.outside_county : STATUS_TEXT.not_in_columbus;
      this.tooltip.show(hit.kind === "outside_county" ? [text] : [hit.name, text], x, y, extras);
      return;
    }
    this.map.setHover(hit.featureId);
    if (!this.view) return;
    const { results, ctx, values, delta } = this.view;
    const v = values.get(hit.featureId) ?? { status: "no_data" as const, value: null, valid: 0, leader: null };
    const part = delta?.parts.get(hit.featureId);
    if (delta && part) {
      const methods = [results.features[hit.featureId]?.method, delta.other.features[hit.featureId]?.method];
      this.tooltip.show(deltaTooltipLines(hit.name, part, v, delta.names, methods), x, y, extras);
      return;
    }
    const method = results.features[hit.featureId]?.method ?? null;
    const choice = ctx.choiceIndex === null ? "" : (results.choices[ctx.choiceIndex]?.name ?? "");
    this.tooltip.show(tooltipLines(hit.name, ctx.metric, v, results, marginSides(results, ctx.topTwo), method, choice), x, y, extras);
  }

  private async openDetail(featureId: string, fromMap = false): Promise<void> {
    this.map.select(featureId);
    this.table.select(featureId, fromMap);
    const target: DetailTarget | null = this.mode !== "results"
      ? (this.msel ? { kind: "measure", dataset: this.mode, msel: this.msel } : null)
      : (this.sel ? { kind: "results", sel: this.sel, delta: this.view?.delta ?? null } : null);
    if (target) await loadDetail(this.panel, target, featureId, () => { this.closeDetail(); });
  }

  private closeDetail(): void {
    this.panel.hidden = true;
    this.map.select(null);
    this.table.select(null);
  }
}
