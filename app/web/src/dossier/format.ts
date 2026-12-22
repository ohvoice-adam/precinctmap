// Number, metric, comparison, CSV cell, and file-download helpers for the dossier UI.

const MISSING = "—";
// A text cell starting with one of these could run as a formula in a spreadsheet; a leading
// minus is allowed before a number ("-$12,500").
const FORMULA = /^(?:[=+@\t\r]|-(?![\d$.]))/;

function isValid(v: number | null | undefined): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

export function fmtInt(v: number | null | undefined): string {
  return isValid(v) ? Math.round(v).toLocaleString("en-US") : MISSING;
}

export function fmtDec(v: number | null | undefined, digits = 1): string {
  if (!isValid(v)) return MISSING;
  return v.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function fmtPct(v: number | null | undefined, digits = 1): string {
  return isValid(v) ? `${(v * 100).toFixed(digits)}%` : MISSING;
}

export function fmtCurrency(v: number | null | undefined): string {
  if (!isValid(v)) return MISSING;
  const rounded = Math.round(v);
  const abs = Math.abs(rounded).toLocaleString("en-US");
  return rounded < 0 ? `-$${abs}` : `$${abs}`;
}

export function fmtDensity(v: number | null | undefined): string {
  return isValid(v) ? `${Math.round(v).toLocaleString("en-US")} / sq mi` : MISSING;
}

export function fmtMoe(moe: number | null | undefined, kind: string): string {
  if (!isValid(moe)) return "";
  const abs = Math.abs(moe);
  if (kind === "share") return `±${(abs * 100).toFixed(1)}%`;
  if (kind === "currency" || kind === "currency_delta") return `±$${Math.round(abs).toLocaleString("en-US")}`;
  if (kind === "score" || kind === "ratio") return `±${abs.toFixed(2)}`;
  return `±${Math.round(abs).toLocaleString("en-US")}`;
}

export function fmtMetricValue(v: number | null | undefined, kind: string): string {
  if (!isValid(v)) return MISSING;
  switch (kind) {
    case "share":
      return fmtPct(v);
    case "currency":
      return fmtCurrency(v);
    case "currency_delta": {
      const rounded = Math.round(v);
      return `${rounded >= 0 ? "+" : "-"}$${Math.abs(rounded).toLocaleString("en-US")}`;
    }
    case "density":
      return fmtDensity(v);
    case "score":
    case "ratio":
      return fmtDec(v, 2);
    default:
      return fmtInt(v);
  }
}

export function fmtShareWithMoe(v: number | null | undefined, moe: number | null | undefined): string {
  if (!isValid(v)) return MISSING;
  const base = fmtPct(v);
  const suffix = fmtMoe(moe, "share");
  return suffix ? `${base} ${suffix}` : base;
}

export function compareText(
  areaVal: number | null | undefined,
  districtVal: number | null | undefined,
  kind: string,
): string {
  if (!isValid(areaVal) || !isValid(districtVal)) return "";
  const areaFmt = fmtMetricValue(areaVal, kind);
  const distFmt = fmtMetricValue(districtVal, kind);
  if (areaVal === districtVal || areaFmt === distFmt) return `same as district (${distFmt})`;
  return areaVal > districtVal ? `higher than district (${distFmt})` : `lower than district (${distFmt})`;
}

export function defuseCsvCell(value: string): string {
  return FORMULA.test(value) ? `'${value}` : value;
}

export function downloadTextFile(filename: string, content: string, mime: string): void {
  const url = URL.createObjectURL(new Blob([content], { type: mime }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 0);
}
