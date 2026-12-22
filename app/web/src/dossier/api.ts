// Dossier API client and URL parameter synchronization.

import { ApiError } from "../api";
import type { DistrictDossier, DossierCatalog } from "./types";

export { ApiError };

function buildParams(district: string, contests?: readonly string[] | null): URLSearchParams {
  const params = new URLSearchParams({ district });
  if (contests && contests.length > 0) params.set("contests", contests.join(","));
  return params;
}

async function getJson<T>(path: string, params?: URLSearchParams): Promise<T> {
  const qs = params?.toString() ?? "";
  const url = qs ? `${path}?${qs}` : path;
  const res = await fetch(url);
  if (!res.ok) {
    let detail = res.statusText;
    try {
      detail = ((await res.json()) as { detail?: string }).detail ?? detail;
    } catch {
      // non-JSON error body: keep the status text
    }
    throw new ApiError(`${path}: ${detail}`, res.status, detail);
  }
  return (await res.json()) as T;
}

export function fetchDossierCatalog(): Promise<DossierCatalog> {
  return getJson<DossierCatalog>("/api/dossier/districts");
}

export function fetchDossier(district: string, contests?: readonly string[]): Promise<DistrictDossier> {
  return getJson<DistrictDossier>("/api/dossier", buildParams(district, contests));
}

export function dossierExportUrl(
  kind: "md" | "csv",
  district: string,
  contests?: readonly string[],
): string {
  return `/api/dossier/export.${kind}?${buildParams(district, contests).toString()}`;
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
