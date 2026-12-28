// Dossier API client and URL parameter synchronization.

import { ApiError } from "../api";
import type { DistrictDossier, DossierCatalog, DossierMapData, ManualNotes } from "./types";

export { ApiError };

function buildParams(district: string, contests?: readonly string[] | null): URLSearchParams {
  const params = new URLSearchParams({ district });
  if (contests && contests.length > 0) params.set("contests", contests.join(","));
  return params;
}

async function throwApiError(path: string, res: Response): Promise<never> {
  let detail = res.statusText;
  try {
    detail = ((await res.json()) as { detail?: string }).detail ?? detail;
  } catch {
    // non-JSON error body: keep the status text
  }
  throw new ApiError(`${path}: ${detail}`, res.status, detail);
}

async function getJson<T>(path: string, params?: URLSearchParams): Promise<T> {
  const qs = params?.toString() ?? "";
  const url = qs ? `${path}?${qs}` : path;
  const res = await fetch(url);
  if (!res.ok) await throwApiError(path, res);
  return (await res.json()) as T;
}

export function fetchDossierCatalog(): Promise<DossierCatalog> {
  return getJson<DossierCatalog>("/api/dossier/districts");
}

export function fetchDossier(district: string, contests?: readonly string[]): Promise<DistrictDossier> {
  return getJson<DistrictDossier>("/api/dossier", buildParams(district, contests));
}

export function fetchDossierMap(district: string): Promise<DossierMapData> {
  return getJson<DossierMapData>("/api/dossier/map", new URLSearchParams({ district }));
}

export function dossierExportUrl(
  kind: "md" | "csv" | "pdf",
  district: string,
  contests?: readonly string[],
): string {
  return `/api/dossier/export.${kind}?${buildParams(district, contests).toString()}`;
}

function parseDownloadFilename(header: string | null, fallback: string): string {
  if (!header) return fallback;
  const star = /filename\*\s*=\s*utf-8''([^;\r\n]+)/i.exec(header);
  const encoded = star?.[1]?.trim().replace(/^"|"$/g, "");
  if (encoded) {
    try {
      const decoded = decodeURIComponent(encoded);
      if (decoded.length > 0) return decoded;
    } catch {
      // fall through to plain filename
    }
  }
  const plain = /filename\s*=\s*(?:"([^"]+)"|([^;\r\n]+))/i.exec(header);
  const raw = (plain?.[1] ?? plain?.[2] ?? "").trim();
  return raw.length > 0 ? raw : fallback;
}

export async function downloadDossierPdf(
  district: string,
  contests: readonly string[] | undefined,
  manual: ManualNotes,
): Promise<void> {
  const url = dossierExportUrl("pdf", district, contests);
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ manual }),
  });
  if (!res.ok) await throwApiError("/api/dossier/export.pdf", res);
  const blob = await res.blob();
  const fallback = `columbus-district-${district}-dossier.pdf`;
  const filename = parseDownloadFilename(res.headers.get("Content-Disposition"), fallback);
  const blobUrl = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = blobUrl;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => {
    URL.revokeObjectURL(blobUrl);
  }, 0);
}

export function parseDossierParams(search: string): { district: string | null; contests: string[] } {
  const params = new URLSearchParams(search);
  const rawDistrict = params.get("district")?.trim() ?? "";
  const district = rawDistrict.length > 0 ? rawDistrict : null;
  const contests = params
    .getAll("contests")
    .flatMap((v) => v.split(","))
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  return { district, contests };
}

export function syncDossierUrl(
  district: string,
  contests: readonly string[] | null,
  push: boolean,
): void {
  const url = `?${buildParams(district, contests).toString()}`;
  if (push) history.pushState(null, "", url);
  else history.replaceState(null, "", url);
}
