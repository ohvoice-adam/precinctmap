import "maplibre-gl/dist/maplibre-gl.css";
import "@fontsource-variable/bricolage-grotesque/opsz.css";
import "@fontsource-variable/instrument-sans/index.css";
import "../styles.css";
import "./dossier.css";

import { el } from "../ui/dom";
import {
  ApiError, dossierExportUrl, downloadDossierPdf, fetchDossier, fetchDossierCatalog,
  fetchDossierMap, parseDossierParams, syncDossierUrl,
} from "./api";
import { renderControls } from "./controls";
import { renderDistrictMapCard } from "./district-map";
import { renderElectionsSection, renderVoterInfo } from "./elections";
import { renderDossierMarkdown } from "./export-md";
import { downloadTextFile } from "./format";
import { renderOverview } from "./overview";
import { renderSubareasSection } from "./subareas";
import type { DistrictDossier, DossierCatalog, DossierMapData, ManualNotes } from "./types";
import { emptyManualNotes, loadManualNotes, saveManualNotes } from "./types";

window.addEventListener("unhandledrejection", (event) => {
  console.error("Unhandled promise rejection in precinctmap web client:", event.reason);
});

const TOAST_MS = 2600;

/** What to tell the viewer when a dossier request fails: the server's reason when it gave one. */
function describeError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 404) return `That district's dossier wasn't found: ${err.detail}`;
    if (err.status === 503) return `The map's data store isn't available: ${err.detail}`;
    return `The server couldn't build this dossier (${String(err.status)}): ${err.detail}`;
  }
  return `Couldn't load the dossier: ${err instanceof Error ? err.message : String(err)}`;
}

/** Every source file behind the numbers on the page, in one place (notes live with their sections). */
function sourcesSection(dossier: DistrictDossier): HTMLElement {
  const items = dossier.sources.map((s) =>
    el("li", { class: "source-item" },
      el("span", {}, `${s.category}: ${s.label} (${s.filename})`),
      s.sha256 ? el("span", { class: "source-sha" }, `sha256 ${s.sha256.slice(0, 12)}`) : null));
  return el("section", { class: "dossier-section" },
    el("h2", { class: "section-title" }, "Sources"),
    items.length > 0
      ? el("ul", { class: "sources-list" }, ...items)
      : el("p", {}, "No source files are recorded for this dossier."));
}

class DossierApp {
  private catalog: DossierCatalog | null = null;
  private dossier: DistrictDossier | null = null;
  private district = "";
  private contests: string[] | null = null;
  private manual: ManualNotes = emptyManualNotes();
  private cleanView = false;
  private pdfBusy = false;
  private mapCleanup: (() => void) | null = null;
  private seq = 0; // bumped per load, so a slow older response can't overwrite a newer one
  private controlsEl: HTMLElement | null = null;
  private toastTimer: number | undefined;
  private readonly status = el("div", { class: "dossier-status", role: "status", "aria-live": "polite" });
  private readonly doc = el("div", { class: "dossier-doc" });

  constructor(private readonly page: HTMLElement) {
    // The toast floats over the page so it stays visible wherever the reader has scrolled to.
    Object.assign(this.status.style, {
      position: "fixed", bottom: "20px", left: "50%", transform: "translateX(-50%)", zIndex: "60",
    });
    page.append(this.status, this.doc);
  }

  async start(): Promise<void> {
    try {
      this.catalog = await fetchDossierCatalog();
    } catch (err) {
      this.showMessage("error-state", describeError(err));
      return;
    }
    if (this.catalog.districts.length === 0) {
      this.showMessage(
        "status-banner",
        "No Columbus council districts are loaded yet. Load the boundaries (precinctmap boundaries load) and the election results, then reload this page.",
      );
      return;
    }
    window.addEventListener("popstate", () => {
      this.loadFromUrl(false).catch((err: unknown) => {
        console.error("dossier reload failed", err);
      });
    });
    await this.loadFromUrl(false);
  }

  private async loadFromUrl(push: boolean): Promise<void> {
    const catalog = this.catalog;
    const first = catalog?.districts[0];
    if (!catalog || !first) return;
    const { district, contests } = parseDossierParams(location.search);
    const known = district !== null && catalog.districts.some((d) => d.feature_id === district);
    await this.loadDossier(known ? district : first.feature_id, contests.length > 0 ? contests : null, push);
  }

  private cleanupMap(): void {
    this.mapCleanup?.();
    this.mapCleanup = null;
  }

  private async loadDossier(district: string, contests: string[] | null, push: boolean): Promise<void> {
    const seq = ++this.seq;
    this.cleanupMap();
    if (district !== this.district) this.dossier = null;
    this.district = district;
    this.contests = contests;
    syncDossierUrl(district, contests, push);
    this.manual = loadManualNotes(district);
    this.renderToolbar();
    this.showMessage("loading-state", "Loading district dossier…");
    try {
      const [dossier, mapData] = await Promise.all([
        fetchDossier(district, contests ?? undefined),
        fetchDossierMap(district).catch((err: unknown) => {
          console.error("dossier map load failed", err);
          return null;
        }),
      ]);
      if (seq !== this.seq) return;
      this.showDossier(dossier, mapData);
    } catch (err) {
      if (seq !== this.seq) return;
      console.error("dossier load failed", err);
      this.showMessage("error-state", describeError(err));
    }
  }

  private showMessage(cls: string, text: string): void {
    this.cleanupMap();
    this.doc.replaceChildren(el("div", { class: cls, role: cls === "error-state" ? "alert" : "status" }, text));
  }

  private showDossier(dossier: DistrictDossier, mapData: DossierMapData | null): void {
    this.cleanupMap();
    this.dossier = dossier;
    document.title = `Columbus City Council ${dossier.district.name} dossier`;
    this.renderToolbar();
    const onManual = (next: ManualNotes): void => {
      this.onManualChange(next);
    };
    const mapHandle = renderDistrictMapCard(dossier.district.name, mapData);
    this.mapCleanup = mapHandle.cleanup;
    this.doc.replaceChildren(
      renderOverview(dossier, this.manual, onManual, mapHandle.element),
      renderVoterInfo(dossier, this.manual, onManual),
      renderElectionsSection(dossier, this.manual, onManual),
      renderSubareasSection(dossier, this.manual, onManual),
      sourcesSection(dossier),
    );
  }

  /** Manual fields are edited in place, so only save: re-rendering would drop the input focus. */
  private onManualChange(next: ManualNotes): void {
    this.manual = next;
    saveManualNotes(this.district, next);
  }

  private renderToolbar(): void {
    if (!this.catalog) return;
    const csvHref = this.dossier ? dossierExportUrl("csv", this.district, this.contests ?? undefined) : null;
    const next = renderControls(this.catalog, this.dossier, this.district, this.cleanView, csvHref, {
      onDistrictChange: (id: string) => {
        this.loadDossier(id, this.contests, true).catch(logLoadError);
      },
      onContestsChange: (ids: string[] | null) => {
        this.loadDossier(this.district, ids && ids.length > 0 ? ids : null, true).catch(logLoadError);
      },
      onToggleCleanView: (clean: boolean) => {
        this.cleanView = clean;
        this.page.classList.toggle("clean-view", clean);
        this.renderToolbar();
      },
      onCopyMarkdown: () => {
        this.copyMarkdown().catch(logLoadError);
      },
      onDownloadMarkdown: () => {
        this.download("md");
      },
      onDownloadJson: () => {
        this.download("json");
      },
      onDownloadPdf: () => {
        this.downloadPdf().catch(logLoadError);
      },
      onPrint: () => {
        window.print();
      },
    }, this.pdfBusy);
    if (this.controlsEl) this.controlsEl.replaceWith(next);
    else this.page.prepend(next);
    this.controlsEl = next;
  }

  private async downloadPdf(): Promise<void> {
    if (!this.dossier || this.pdfBusy) return;
    this.pdfBusy = true;
    this.renderToolbar();
    try {
      await downloadDossierPdf(this.district, this.contests ?? undefined, this.manual);
      this.toast("copied-toast", "Downloaded PDF");
    } catch (err) {
      console.error("dossier PDF download failed", err);
      const detail = err instanceof ApiError ? err.detail : err instanceof Error ? err.message : String(err);
      this.toast("error-state", `Couldn't generate PDF: ${detail}`);
    } finally {
      this.pdfBusy = false;
      this.renderToolbar();
    }
  }

  private async copyMarkdown(): Promise<void> {
    if (!this.dossier) return;
    try {
      await navigator.clipboard.writeText(renderDossierMarkdown(this.dossier, this.manual));
      this.toast("copied-toast", "Copied Markdown to clipboard");
    } catch (err) {
      console.error("clipboard write failed", err);
      this.toast("status-banner", "Couldn't copy to the clipboard. Use Download Markdown instead.");
    }
  }

  private download(kind: "md" | "json"): void {
    const dossier = this.dossier;
    if (!dossier) return;
    const base = `columbus-district-${this.district}-dossier`;
    if (kind === "md") {
      downloadTextFile(`${base}.md`, renderDossierMarkdown(dossier, this.manual), "text/markdown;charset=utf-8");
    } else {
      const body = JSON.stringify({ dossier, manual_notes: this.manual }, null, 2);
      downloadTextFile(`${base}.json`, body, "application/json");
    }
  }

  private toast(cls: string, text: string): void {
    window.clearTimeout(this.toastTimer);
    this.status.replaceChildren(el("span", { class: cls }, text));
    this.toastTimer = window.setTimeout(() => {
      this.status.replaceChildren();
    }, TOAST_MS);
  }
}

function logLoadError(err: unknown): void {
  console.error("dossier action failed", err);
}

const root = document.getElementById("app");
if (!root) throw new Error("precinctmap: #app element missing from dossier.html");
const page = el("div", { class: "dossier-page" });
root.append(page);
new DossierApp(page).start().catch((err: unknown) => {
  console.error("precinctmap dossier failed to start", err);
  page.append(el("p", { class: "error-state" }, describeError(err)));
});
