// Table rows for the current view: the same values the map colors, formatted for a column.

import type { AreaValue, MetricContext } from "../metrics";
import { LOW_VOTE_THRESHOLD } from "../metrics";
import type { MeasureStats } from "../measures/model";
import { LOW_PARCEL_THRESHOLD, baseLabel, formatMoe, formatValue, isLow } from "../measures/model";
import { METRIC_LABELS, TURNOUT_METRICS } from "../state";
import type { AreaCollection, Results } from "../types";
import { STATUS_TEXT, percent, votes } from "./format";
import type { TableRow, TableSpec } from "./table";

const DASH = "—";

function cell(ctx: MetricContext, a: AreaValue, results: Results): string {
  if (a.value === null) return DASH;
  const name = (i: number | undefined): string => (i === undefined ? "?" : results.choices[i]?.name ?? "?");
  switch (ctx.metric) {
    case "total":
    case "ballots":
    case "party_ballots":
      return votes(a.value);
    case "margin": {
      if (a.value === 0) return "Tied";
      const side = a.value > 0 ? name(ctx.topTwo?.[0]) : name(ctx.topTwo?.[1]);
      return `${side} +${(Math.abs(a.value) * 100).toFixed(1)}`;
    }
    case "leader":
      return `${name(Number(a.leader))} ${percent(a.value)}`;
    default:
      return percent(a.value);
  }
}

function resultNote(a: AreaValue, method: string | null | undefined, turnout: boolean): string {
  if (a.status === "not_on_ballot" || a.status === "no_ballots" || a.status === "no_data") return STATUS_TEXT[a.status];
  const notes: string[] = [];
  if (a.status === "low") notes.push(`Fewer than ${LOW_VOTE_THRESHOLD} ${turnout ? "registered voters or ballots" : "votes"}`);
  if (method === "allocated" || method === "mixed") notes.push("Includes estimates from split precincts");
  return notes.join("; ");
}

function valueLabel(ctx: MetricContext, results: Results): string {
  const choice = ctx.choiceIndex === null ? null : (results.choices[ctx.choiceIndex]?.name ?? null);
  if (ctx.metric === "share" && choice) return `${choice} share`;
  if (choice && ctx.metric === "party_turnout") return `${choice}, % of registered`;
  if (choice && ctx.metric === "party_share") return `${choice}, % of ballots`;
  if (choice && ctx.metric === "party_ballots") return choice;
  if (ctx.metric === "margin") return "Margin (points)";
  return METRIC_LABELS[ctx.metric];
}

export function resultsTable(
  areas: AreaCollection, values: Map<string, AreaValue>, ctx: MetricContext, results: Results, contestName: string,
): TableSpec {
  const turnout = TURNOUT_METRICS.has(ctx.metric);
  const rows = areas.features.map((f): TableRow => {
    const id = f.properties.feature_id;
    const a = values.get(id) ?? { status: "no_data" as const, value: null, valid: 0, leader: null };
    const counted = a.status === "value" || a.status === "low";
    return {
      id,
      name: f.properties.name,
      value: a.value,
      display: cell(ctx, a, results),
      count: counted ? a.valid : null,
      countDisplay: counted ? votes(a.valid) : DASH,
      note: resultNote(a, results.features[id]?.method, turnout),
    };
  });
  return { caption: `${contestName} · ${results.geography_label}`, valueLabel: valueLabel(ctx, results), countLabel: turnout ? "Ballots cast" : "Valid votes", source: results.source_file, rows };
}

function measureNote(stats: MeasureStats, has: boolean, low: boolean): string {
  if (!has) return stats.dataset === "census" ? "No estimate" : "No residential parcels with this value";
  if (!low) return "";
  return stats.dataset === "census" ? "Large margin of error" : `Fewer than ${LOW_PARCEL_THRESHOLD} ${stats.universe ?? "parcels"}`;
}

export function measureTable(areas: AreaCollection, stats: MeasureStats): TableSpec {
  const rows = areas.features.map((f): TableRow => {
    const id = f.properties.feature_id;
    const v = stats.features[id];
    const value = v !== undefined ? v.value : null;
    const moe = value !== null && v?.moe !== null && v?.moe !== undefined ? ` ${formatMoe(stats.kind, v.moe)}` : "";
    return {
      id,
      name: f.properties.name,
      value,
      display: value !== null ? `${formatValue(stats.kind, value, stats.dataset)}${moe}` : DASH,
      count: v?.n ?? null,
      countDisplay: v ? votes(v.n) : DASH,
      note: measureNote(stats, value !== null, v !== undefined && isLow(stats, v)),
      moe: value !== null ? (v?.moe ?? null) : null,
    };
  });
  const what = baseLabel(stats);
  return { caption: `${stats.label} · ${stats.geography_label}`, valueLabel: stats.label, countLabel: what.charAt(0).toUpperCase() + what.slice(1), source: stats.source_file, rows };
}

/** The difference map as a table: A minus B yes share in points, with the smaller vote count. */
export function deltaTable(
  areas: AreaCollection, values: Map<string, AreaValue>, results: [Results, Results], names: [string, string],
): TableSpec {
  const rows = areas.features.map((f): TableRow => {
    const id = f.properties.feature_id;
    const a = values.get(id) ?? { status: "no_data" as const, value: null, valid: 0, leader: null };
    const counted = a.status === "value" || a.status === "low";
    const methods = results.map((r) => r.features[id]?.method);
    return {
      id,
      name: f.properties.name,
      value: a.value,
      display: a.value === null ? DASH : Math.abs(a.value) < 0.0005 ? "Same" : `${names[a.value > 0 ? 0 : 1]} +${(Math.abs(a.value) * 100).toFixed(1)}`,
      count: counted ? a.valid : null,
      countDisplay: counted ? votes(a.valid) : DASH,
      note: resultNote(a, methods.find((m) => m === "allocated" || m === "mixed"), false),
    };
  });
  const [ra, rb] = results;
  const sources = [...new Set([ra.source_file, rb.source_file])].join(", ");
  return {
    caption: `${names[0]} minus ${names[1]}, yes share · ${ra.geography_label}`,
    valueLabel: `Yes share difference (points): ${names[0]} minus ${names[1]}`,
    countLabel: "Valid votes (smaller of the two)",
    source: sources,
    rows,
  };
}
