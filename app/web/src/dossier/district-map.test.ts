import { afterEach, describe, expect, it, vi } from "vitest";
import { downloadDossierPdf } from "./api";
import { renderDistrictMapCard } from "./district-map";
import { renderDistrictSvg } from "./district-map-svg";
import type { DossierMapData } from "./types";
import { emptyManualNotes } from "./types";

function rectPoly(w: number, s: number, e: number, n: number): GeoJSON.Polygon {
  return {
    type: "Polygon",
    coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]],
  };
}

export const SAMPLE_MAP_DATA: DossierMapData = {
  district_id: "9",
  district_name: "District 9",
  bounds: [-83.04, 39.95, -82.96, 40.01],
  district: {
    type: "Feature",
    properties: { feature_id: "9", name: "District 9" },
    geometry: rectPoly(-83.04, 39.95, -82.96, 40.01),
  },
  other_districts: {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        properties: { feature_id: "1", name: "District 1" },
        geometry: rectPoly(-83.1, 39.95, -83.04, 40.01),
      },
    ],
  },
  precincts: {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        properties: {
          feature_id: "COLUMBUS 01-A",
          name: "COLUMBUS 01-A",
          ward_id: "columbus-ward-01",
          ward_name: "Columbus Ward 01",
          split_share: 1,
          method: "exact",
          weight_basis: "nested",
        },
        geometry: rectPoly(-83.04, 39.95, -83.0, 40.01),
      },
      {
        type: "Feature",
        properties: {
          feature_id: "COLUMBUS 01-B",
          name: "COLUMBUS 01-B",
          ward_id: "columbus-ward-01",
          ward_name: "Columbus Ward 01",
          split_share: 0.5,
          method: "allocated",
          weight_basis: "block_population",
        },
        geometry: rectPoly(-83.0, 39.95, -82.95, 40.01),
      },
    ],
  },
  wards: {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        properties: {
          feature_id: "columbus-ward-01",
          name: "Columbus Ward 01",
          precincts_in_district: 2,
          total_precincts_in_ward: 3,
          partial_in_district: true,
        },
        geometry: rectPoly(-83.04, 39.95, -82.94, 40.01),
      },
    ],
  },
  county: {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        properties: { name: "Franklin County" },
        geometry: rectPoly(-83.26, 39.8, -82.76, 40.14),
      },
    ],
  },
};

function findButton(root: ParentNode, label: string): HTMLButtonElement {
  const btn = [...root.querySelectorAll("button")].find((b) => b.textContent.trim() === label);
  if (!btn) throw new Error(`Missing button: ${label}`);
  return btn;
}

function titlesIn(root: ParentNode): string[] {
  return [...root.querySelectorAll("title")].map((t) => t.textContent);
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("renderDistrictSvg", () => {
  it("renders district, exact & split precincts, and Franklin County locator inset in precincts mode", () => {
    const svg = renderDistrictSvg(SAMPLE_MAP_DATA, "precincts");

    expect(svg.tagName.toLowerCase()).toBe("svg");
    expect(svg.classList.contains("district-map-svg")).toBe(true);
    expect(svg.getAttribute("viewBox")).toBe("0 0 720 360");

    const titles = titlesIn(svg);
    expect(titles).toContain("District 9");
    expect(titles).toContain("District 1");
    expect(titles).toContain("COLUMBUS 01-A — exact");
    expect(titles).toContain("COLUMBUS 01-B — split (50.0% in district)");

    const paths = [...svg.querySelectorAll("path")];
    const exactPath = paths.find((p) => p.querySelector("title")?.textContent.includes("COLUMBUS 01-A"));
    const splitPath = paths.find((p) => p.querySelector("title")?.textContent.includes("COLUMBUS 01-B"));
    const districtPath = paths.find((p) => p.querySelector("title")?.textContent === "District 9");

    expect(exactPath?.getAttribute("fill")).toBe("#f4f4f1");
    expect(exactPath?.getAttribute("stroke-dasharray")).toBeNull();
    expect(splitPath?.getAttribute("fill")).toBe("#dfe0dc");
    expect(splitPath?.getAttribute("stroke-dasharray")).toBe("3 2");
    expect(districtPath?.getAttribute("stroke")).toBe("#222222");
    expect(districtPath?.getAttribute("fill")).toBe("none");

    const texts = [...svg.querySelectorAll("text")].map((t) => t.textContent);
    expect(texts).toContain("Franklin County");
    expect(texts).toContain("2 precincts (1 split)");
    expect(texts).toContain("1 ward (1 partial)");
    expect(svg.querySelector('path[fill="#f6f6f4"]')).not.toBeNull();
  });

  it("renders ward polygons with title metadata in wards mode", () => {
    const svg = renderDistrictSvg(SAMPLE_MAP_DATA, "wards");

    expect(titlesIn(svg)).toContain("Columbus Ward 01 — partial (2/3 precincts)");
    expect(titlesIn(svg)).not.toContain("COLUMBUS 01-A — exact");

    const wardPath = [...svg.querySelectorAll("path")].find((p) =>
      p.querySelector("title")?.textContent.includes("Columbus Ward 01"),
    );
    expect(wardPath?.getAttribute("fill")).toBe("#eeefe9");
    expect(svg.textContent).toContain("Ward boundary");
  });

  it("renders district boundary without precinct or ward fills in outline mode", () => {
    const svg = renderDistrictSvg(SAMPLE_MAP_DATA, "outline");

    const titles = titlesIn(svg);
    expect(titles).toContain("District 9");
    expect(titles).not.toContain("COLUMBUS 01-A — exact");
    expect(titles).not.toContain("Columbus Ward 01 — partial (2/3 precincts)");

    const districtPath = [...svg.querySelectorAll("path")].find(
      (p) => p.querySelector("title")?.textContent === "District 9",
    );
    expect(districtPath?.getAttribute("fill")).toBe("#eeeeea");
    expect(districtPath?.getAttribute("stroke")).toBe("#222222");
    expect(svg.querySelector('path[fill="#f4f4f1"]')).toBeNull();
    expect(svg.querySelector('path[fill="#dfe0dc"]')).toBeNull();
    expect(svg.querySelector('path[fill="#eeefe9"]')).toBeNull();
  });

  it("treats raw HTML in precinct, ward, and district names strictly as text without XSS", () => {
    const xss = "<img src=x onerror=alert(1)>";
    const poisoned: DossierMapData = structuredClone(SAMPLE_MAP_DATA);
    poisoned.district_name = xss;
    poisoned.district.properties.name = xss;
    poisoned.other_districts.features[0]!.properties.name = xss;
    poisoned.precincts.features[0]!.properties.name = xss;
    poisoned.wards.features[0]!.properties.name = xss;

    const host = document.createElement("div");
    host.append(
      renderDistrictSvg(poisoned, "precincts"),
      renderDistrictSvg(poisoned, "wards"),
      renderDistrictSvg(poisoned, "outline"),
    );

    expect(host.querySelectorAll("img")).toHaveLength(0);
    expect(host.querySelectorAll("[onerror]")).toHaveLength(0);
    const matching = [...host.querySelectorAll("title, text")].filter((n) => n.textContent.includes(xss));
    expect(matching.length).toBeGreaterThanOrEqual(6);
    for (const node of matching) {
      expect(node.innerHTML).toContain("&lt;img src=x onerror=alert(1)&gt;");
    }
  });
});

describe("renderDistrictMapCard", () => {
  it("renders .loading-state and safe cleanup when loading", () => {
    const handle = renderDistrictMapCard("District 9", null, true);

    expect(handle.element.querySelector(".loading-state")?.textContent).toContain("Loading district map");
    expect(findButton(handle.element, "Precincts").disabled).toBe(true);
    expect(() => { handle.cleanup(); }).not.toThrow();
  });

  it("renders .status-banner and safe cleanup when mapData is null", () => {
    const handle = renderDistrictMapCard("District 9", null, false);

    expect(handle.element.querySelector(".status-banner")?.textContent).toContain("not available");
    expect(findButton(handle.element, "Wards").disabled).toBe(true);
    expect(() => { handle.cleanup(); }).not.toThrow();
  });

  it("falls back to SVG in jsdom without .has-webgl, switches layer modes, and cleans up cleanly", () => {
    const handle = renderDistrictMapCard("District 9", SAMPLE_MAP_DATA);
    const card = handle.element;

    expect(card.classList.contains("has-webgl")).toBe(false);
    expect(card.querySelector<HTMLElement>(".district-map-interactive")?.hidden).toBe(true);
    expect(card.querySelector(".district-map-print svg.district-map-svg")).not.toBeNull();
    expect(titlesIn(card)).toContain("COLUMBUS 01-B — split (50.0% in district)");

    findButton(card, "Wards").click();
    expect(findButton(card, "Wards").getAttribute("aria-pressed")).toBe("true");
    expect(findButton(card, "Precincts").getAttribute("aria-pressed")).toBe("false");
    expect(titlesIn(card)).toContain("Columbus Ward 01 — partial (2/3 precincts)");
    expect(titlesIn(card)).not.toContain("COLUMBUS 01-A — exact");

    findButton(card, "District only").click();
    expect(findButton(card, "District only").getAttribute("aria-pressed")).toBe("true");
    expect(titlesIn(card)).not.toContain("Columbus Ward 01 — partial (2/3 precincts)");
    expect(card.querySelector(".district-map-print")?.textContent).toContain("Selected district");

    findButton(card, "Precincts").click();
    expect(findButton(card, "Precincts").getAttribute("aria-pressed")).toBe("true");
    expect(titlesIn(card)).toContain("COLUMBUS 01-A — exact");

    const fullMapLink = card.querySelector<HTMLAnchorElement>("a.district-map-link");
    expect(fullMapLink?.textContent).toContain("Open full interactive map");
    expect(fullMapLink?.getAttribute("href")).toBe("/?g=council_district");

    expect(() => { handle.cleanup(); }).not.toThrow();
  });
});

describe("downloadDossierPdf", () => {
  it("POSTs manual notes, parses Content-Disposition filename, triggers download, and revokes blob URL", async () => {
    vi.useFakeTimers();
    const pdfBlob = new Blob(["%PDF-1.7"], { type: "application/pdf" });
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(pdfBlob, {
        status: 200,
        headers: {
          "Content-Type": "application/pdf",
          "Content-Disposition": 'attachment; filename="columbus-district-9-custom.pdf"',
        },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const createObjectURL = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:dossier-9-pdf");
    const revokeObjectURL = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);

    let clickedHref = "";
    let clickedDownload = "";
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(
      function (this: HTMLAnchorElement) {
        clickedHref = this.href;
        clickedDownload = this.download;
      },
    );

    const manual = { ...emptyManualNotes(), preparedBy: "Jane Organizer" };
    await downloadDossierPdf("9", undefined, manual);

    expect(fetchMock).toHaveBeenCalledWith("/api/dossier/export.pdf?district=9", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ manual }),
    });
    expect(createObjectURL).toHaveBeenCalledOnce();
    expect(createObjectURL.mock.calls[0]?.[0]).toBeInstanceOf(Blob);
    expect(clickSpy).toHaveBeenCalledOnce();
    expect(clickedHref).toBe("blob:dossier-9-pdf");
    expect(clickedDownload).toBe("columbus-district-9-custom.pdf");
    expect(document.body.querySelector('a[download="columbus-district-9-custom.pdf"]')).toBeNull();

    expect(revokeObjectURL).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:dossier-9-pdf");
  });
});
