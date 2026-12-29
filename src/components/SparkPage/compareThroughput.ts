import type { DecodeBenchJob, DecodeBenchLevelResult, PrefillBenchJob } from "../../api/types";
import { decodeBenchTypeLabel, promptTypesOf, type DecodeBenchPromptType } from "../../shared/llmPrompts.js";
import { formatContextSize } from "../../shared/prefillBench.js";

export interface ThroughputCheck {
  ok: boolean;
  /** Why the runs cannot be paired. Null when they share a model. */
  reason: string | null;
  /** Temperature, thinking, or reasoning effort differences. The table still shows. */
  notes: string[];
}

export interface ThroughputCompareRow {
  key: string;
  /** Type heading, set when a decode job has more than one type. */
  group: string | null;
  level: string;
  /** Aggregate tok/s (decode) or prefill tok/s. Null when that side has no score. */
  primaryA: number | null;
  primaryB: number | null;
  /** Stream tok/s. Null for prefill, and when that side has no score. */
  secondaryA: number | null;
  secondaryB: number | null;
}

export function formatTokDelta(d: number | null): string {
  if (d == null || !Number.isFinite(d)) return "—";
  const n = Math.round(d * 10) / 10;
  return `${n > 0 ? "+" : ""}${n.toFixed(1)}`;
}

export function tokDelta(a: number | null, b: number | null): number | null {
  if (a == null || b == null) return null;
  return Math.round((a - b) * 10) / 10;
}

function modelOf(job: { config?: { modelId?: string | null }; results?: Array<{ model?: string | null }> }): string {
  return (job.config?.modelId || job.results?.find((r) => r.model)?.model || "").trim();
}

function tempOf(job: { config?: { temperature?: number } }): number {
  return typeof job.config?.temperature === "number" ? job.config.temperature : 0;
}

function thinkingOf(job: { config?: { thinking?: boolean } }): boolean {
  return typeof job.config?.thinking === "boolean" ? job.config.thinking : false;
}

/** Thinking off stores no effort: the run used 0. An empty effort with thinking on is the model default. */
export function decodeEffortLabel(job: { config?: { thinking?: boolean; reasoningEffort?: string | null } } | null | undefined): string {
  if (!thinkingOf(job ?? {})) return "0";
  const effort = job?.config?.reasoningEffort;
  return effort === "low" || effort === "medium" || effort === "high" || effort === "xhigh" ? effort : "default";
}

function settingNotes(
  a: { config?: { temperature?: number; thinking?: boolean; reasoningEffort?: string | null; topK?: number | null } },
  b: { config?: { temperature?: number; thinking?: boolean; reasoningEffort?: string | null; topK?: number | null } },
): string[] {
  const notes: string[] = [];
  const ta = tempOf(a);
  const tb = tempOf(b);
  if (ta !== tb) notes.push(`temperature ${ta} vs ${tb}`);
  const ha = thinkingOf(a);
  const hb = thinkingOf(b);
  if (ha !== hb) notes.push(`thinking ${ha ? "on" : "off"} vs ${hb ? "on" : "off"}`);
  const ea = decodeEffortLabel(a);
  const eb = decodeEffortLabel(b);
  if (ea !== eb) notes.push(`reasoning effort ${ea} vs ${eb}`);
  const ka = a.config?.topK ?? null;
  const kb = b.config?.topK ?? null;
  if (ka !== kb) notes.push(`top_k ${ka ?? "off"} vs ${kb ?? "off"}`);
  return notes;
}

/** Decode runs pair on the same model. Prompt types, temperature and effort still compare. */
export function checkDecodeComparable(a: DecodeBenchJob | null, b: DecodeBenchJob | null): ThroughputCheck {
  if (!a || !b) return { ok: false, reason: "Pick two finished runs to compare.", notes: [] };
  const modelA = modelOf(a);
  const modelB = modelOf(b);
  const notes = settingNotes(a, b);
  if (!modelA || !modelB || modelA !== modelB) {
    return {
      ok: false,
      notes,
      reason:
        !modelA && !modelB
          ? "Neither run names a model, so they cannot be paired."
          : `Different models (${modelA || "unknown"} vs ${modelB || "unknown"}).`,
    };
  }
  return { ok: true, reason: null, notes };
}

function scoredDecode(r: DecodeBenchLevelResult | undefined): { aggregate: number; stream: number } | null {
  if (!r) return null;
  if (!(r.totalDecodeTokens > 0) && !(r.totalCompletionTokens > 0)) return null;
  return { aggregate: r.aggregateDecodeTps, stream: r.meanDecodeTps };
}

function indexDecode(job: DecodeBenchJob): Map<string, DecodeBenchLevelResult> {
  const types = promptTypesOf(job.config);
  const fallback = types.length === 1 ? types[0] : null;
  const map = new Map<string, DecodeBenchLevelResult>();
  for (const r of job.results ?? []) {
    const type = r.promptType ?? fallback;
    if (!type) continue;
    map.set(`${type}:${r.concurrency}`, r);
  }
  return map;
}

function ranDecodeLevel(
  job: DecodeBenchJob,
  type: DecodeBenchPromptType,
  concurrency: number,
  scored: { aggregate: number; stream: number } | null,
): boolean {
  if (scored) return true;
  const types = promptTypesOf(job.config);
  if (!types.includes(type)) return false;
  const listed = job.config?.concurrencies;
  if (Array.isArray(listed) && listed.length > 0 && !listed.includes(concurrency)) return false;
  return true;
}

/** 0 when that side did not run the row. Null when it ran and produced no score. */
function decodeSide(job: DecodeBenchJob, type: DecodeBenchPromptType, concurrency: number, scored: { aggregate: number; stream: number } | null): { primary: number | null; secondary: number | null } {
  if (!ranDecodeLevel(job, type, concurrency, scored)) return { primary: 0, secondary: 0 };
  if (!scored) return { primary: null, secondary: null };
  return { primary: scored.aggregate, secondary: scored.stream };
}

/** Aggregate and stream tok/s at each type and concurrency. A type only one run executed is 0 on the other side. */
export function compareDecodeRuns(a: DecodeBenchJob | null, b: DecodeBenchJob | null): ThroughputCompareRow[] {
  if (!checkDecodeComparable(a, b).ok || !a || !b) return [];
  const typesA = promptTypesOf(a.config);
  const types = [...typesA];
  for (const type of promptTypesOf(b.config)) if (!types.includes(type)) types.push(type);
  const ia = indexDecode(a);
  const ib = indexDecode(b);
  const conc = new Set<number>();
  for (const n of [...(a.config?.concurrencies ?? []), ...(b.config?.concurrencies ?? [])]) conc.add(n);
  for (const r of [...(a.results ?? []), ...(b.results ?? [])]) conc.add(r.concurrency);
  const levels = [...conc].filter((n) => Number.isFinite(n)).sort((x, y) => x - y);
  const multi = types.length > 1;
  const rows: ThroughputCompareRow[] = [];
  for (const type of types) {
    for (const c of levels) {
      const sideA = decodeSide(a, type, c, scoredDecode(ia.get(`${type}:${c}`)));
      const sideB = decodeSide(b, type, c, scoredDecode(ib.get(`${type}:${c}`)));
      rows.push({
        key: `${type}:${c}`,
        group: multi ? decodeBenchTypeLabel(type) : null,
        level: `×${c}`,
        primaryA: sideA.primary,
        primaryB: sideB.primary,
        secondaryA: sideA.secondary,
        secondaryB: sideB.secondary,
      });
    }
  }
  return rows;
}

function sizesOf(job: PrefillBenchJob): number[] {
  const raw = job.config?.contextSizes;
  if (!Array.isArray(raw)) return [];
  return [...raw].map((n) => Number(n)).filter((n) => Number.isInteger(n) && n > 0).sort((a, b) => a - b);
}

/** Prefill runs always compare. A context size only one run executed is 0 on the other side. */
export function checkPrefillComparable(a: PrefillBenchJob | null, b: PrefillBenchJob | null): ThroughputCheck {
  if (!a || !b) return { ok: false, reason: "Pick two finished runs to compare.", notes: [] };
  return { ok: true, reason: null, notes: [] };
}

/** Prefill tok/s at each context size. A size the run did not execute is 0; a failed size stays blank. */
export function comparePrefillRuns(a: PrefillBenchJob | null, b: PrefillBenchJob | null): ThroughputCompareRow[] {
  if (!checkPrefillComparable(a, b).ok || !a || !b) return [];
  const by = (job: PrefillBenchJob) => {
    const map = new Map<number, number>();
    for (const r of job.results ?? []) {
      if (r.error || !(r.prefillTps > 0)) continue;
      map.set(r.targetTokens, r.prefillTps);
    }
    return map;
  };
  const ia = by(a);
  const ib = by(b);
  const sa = new Set(sizesOf(a));
  const sb = new Set(sizesOf(b));
  const sizes = [...new Set([...sizesOf(a), ...sizesOf(b)])].sort((x, y) => x - y);
  const side = (present: boolean, map: Map<number, number>, n: number): number | null => {
    if (!present) return 0;
    return map.has(n) ? map.get(n)! : null;
  };
  return sizes.map((n) => ({
    key: String(n),
    group: null,
    level: formatContextSize(n),
    primaryA: side(sa.has(n), ia, n),
    primaryB: side(sb.has(n), ib, n),
    secondaryA: null,
    secondaryB: null,
  }));
}
