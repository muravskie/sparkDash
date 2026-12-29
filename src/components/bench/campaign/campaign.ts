import type { DecodeBenchPromptType, QualityCategory } from "../../../api/types";
import { DECODE_BENCH_TYPES } from "../../../shared/llmPrompts.js";
import { engineLabel, preferRegistryEngine } from "../../../shared/llmBackends.js";
import { QUALITY_CATEGORIES, QUALITY_DEFAULT_CATEGORIES, QUALITY_DEFAULT_LONG_ITEMS } from "../../../shared/qualityBench.js";
import { SPRINT_CATEGORIES } from "../../../shared/qualitySprint.js";

export { engineLabel };

/** Decode start-context choices. 0 starts empty. */
export const CAMPAIGN_DECODE_CONTEXTS = [0, 16384, 32768, 65536, 131072, 262144] as const;
/** Prefill sizes the campaign form offers. The full sweep stops at 128k; Sprint also selects 256k. */
export const CAMPAIGN_PREFILL_SIZES = [1024, 2048, 4096, 8192, 16384, 32768, 65536, 131072, 262144] as const;
const CAMPAIGN_PREFILL_FULL = [1024, 2048, 4096, 8192, 16384, 32768, 65536, 131072] as const;
/** Every concurrency the decode bench accepts, through the 1–32 sweep. */
export const CAMPAIGN_CONCURRENCIES = [1, 2, 3, 4, 5, 6, 8, 10, 12, 16, 24, 32] as const;
/** Long-recall sizes. The saved full run recorded 16k; 128k matches the top of the prefill sweep. */
export const CAMPAIGN_LONG_SIZES = [32768, 65536, 131072, 262144] as const;
export const CAMPAIGN_PROMPT_TYPES = DECODE_BENCH_TYPES;
export const CAMPAIGN_LONG_RECALL_TOKENS = 16384;
export const CAMPAIGN_QUALITY_CONCURRENCY = 4;

/** "full" is the sweep preset. "sprint" is the short quality set plus a hard slice. */
export type CampaignPreset = "full" | "sprint" | "custom";
export type QualityCampaignProfile = "default" | "full" | "sprint" | "default-16k" | "recorded";
export type CampaignView = "headline" | "detailed";
export type ToolEvalTemplate = "short" | "regular" | "regular-hard" | "hard";
export type CampaignStage = "decode" | "prefill" | "quality" | "tool-eval";
/** Empty string leaves the field off the request, so the server uses its own default. */
export type ReasoningEffort = "" | "low" | "medium" | "high" | "xhigh";
export const REASONING_EFFORTS: readonly ReasoningEffort[] = ["", "low", "medium", "high", "xhigh"];

export const CAMPAIGN_STAGES: readonly CampaignStage[] = ["decode", "prefill", "quality", "tool-eval"];

export interface CampaignConfig {
  preset: CampaignPreset;
  /** Sent on thinking quality items. Empty means model default. Older campaigns have none. */
  reasoningEffort?: ReasoningEffort;
  decode: {
    thinking: boolean;
    temperature: number;
    concurrencies: number[];
    contextTokens: number;
    promptTypes: DecodeBenchPromptType[];
    maxTokens: number;
  };
  prefill: { contextSizes: number[] };
  quality: {
    profile: QualityCampaignProfile;
    /** Set for a recorded run whose categories are not one of the two campaign profiles. */
    categories?: QualityCategory[];
    longSizes?: number[];
    longItems?: number;
  };
  toolEval: { template: ToolEvalTemplate; concurrency?: number };
}

export interface CampaignLevel {
  type: string;
  concurrency: number;
  aggregate: number;
}

export interface CampaignPrefillRow {
  tokens: number;
  tps: number;
}

export interface CampaignHeadlines {
  /** Mean aggregate tok/s at concurrency 1, across the prompt types that produced one. */
  decodeAgg: number | null;
  /** Prefill tok/s at the largest measured context size. */
  prefillTps: number | null;
  qualityPct: number | null;
  toolScore: number | null;
  decodeLevels: CampaignLevel[];
  prefillRows: CampaignPrefillRow[];
}

export interface CampaignJobs {
  decode?: string;
  prefill?: string;
  quality?: string;
  toolEval?: string;
}

export interface CampaignRun {
  id: string;
  sparkId: string;
  port: number;
  modelId: string | null;
  /** Controller profile id, the same name the Models page lists. Null on older saved campaigns. */
  profile: string | null;
  /** Engine name and version that served this run. Null on older saved campaigns. */
  engine: string | null;
  /** Name typed in the campaign panel. Empty on older campaigns. */
  label?: string;
  /** Remote host when the run is not on the Spark's own port. */
  host: string | null;
  tls: boolean;
  /** Playground provider id when the run targets a hosted model. */
  provider?: string | null;
  startedAt: number;
  completedAt: number | null;
  status: "running" | "completed" | "failed" | "stopped";
  /** Stage in progress, or the last stage that started. */
  stage: CampaignStage | null;
  config: CampaignConfig;
  error: string | null;
  jobs: CampaignJobs;
  headlines: CampaignHeadlines;
}

export interface ToolEvalOptions {
  seed: number;
  short?: boolean;
  hardmode?: boolean;
  "hardmode-only"?: boolean;
  parallel?: number;
}

export const CAMPAIGN_TOOL_CONCURRENCY_MAX = 64;

/** Missing concurrency is 1, which is what campaigns saved before the field existed actually ran. */
export function toolEvalConcurrency(toolEval: { concurrency?: number } | null | undefined): number {
  const n = Number(toolEval?.concurrency);
  if (!Number.isInteger(n) || n < 1) return 1;
  return Math.min(CAMPAIGN_TOOL_CONCURRENCY_MAX, n);
}

const EMPTY_HEADLINES = (): CampaignHeadlines => ({
  decodeAgg: null,
  prefillTps: null,
  qualityPct: null,
  toolScore: null,
  decodeLevels: [],
  prefillRows: [],
});

function orderedTypes(types: readonly string[]): string[] {
  return CAMPAIGN_PROMPT_TYPES.filter((type) => types.includes(type as DecodeBenchPromptType));
}

function sortedUnique(values: readonly number[]): number[] {
  return [...new Set(values.filter((n) => Number.isInteger(n) && n >= 0))].sort((a, b) => a - b);
}

/** The sweep this host actually runs: thinking on, concurrency 1–32, prefill 1k–128k, full quality suite. */
export function fullSweepConfig(): CampaignConfig {
  return {
    preset: "full",
    reasoningEffort: "",
    decode: {
      thinking: true,
      temperature: 0.7,
      concurrencies: [...CAMPAIGN_CONCURRENCIES],
      contextTokens: 16384,
      promptTypes: [...CAMPAIGN_PROMPT_TYPES],
      maxTokens: 400,
    },
    prefill: { contextSizes: [...CAMPAIGN_PREFILL_FULL] },
    quality: { profile: "full", longSizes: [131072], longItems: QUALITY_DEFAULT_LONG_ITEMS },
    toolEval: { template: "regular-hard", concurrency: 4 },
  };
}

/** Short quality headline plus the hard slice, full hard-mode tool eval, and a short decode/prefill sweep. */
export function sprintConfig(): CampaignConfig {
  return {
    preset: "sprint",
    reasoningEffort: "",
    decode: {
      thinking: true,
      temperature: 0.7,
      concurrencies: [1, 4, 8, 12],
      contextTokens: 0,
      promptTypes: ["prose", "code", "json"],
      maxTokens: 400,
    },
    prefill: { contextSizes: [...CAMPAIGN_PREFILL_SIZES] },
    quality: { profile: "sprint", longSizes: [262144], longItems: QUALITY_DEFAULT_LONG_ITEMS },
    toolEval: { template: "regular-hard", concurrency: 4 },
  };
}

/** Mark a hand-edited config as custom. The knobs themselves are what a later compare uses. */
export function asCustom(config: CampaignConfig): CampaignConfig {
  return { ...config, preset: "custom" };
}

function qualityStamp(quality: CampaignConfig["quality"]): string {
  if (quality.profile === "default") return "default";
  return JSON.stringify({
    profile: quality.profile,
    categories: quality.categories ?? null,
    longSizes: sortedUnique(quality.longSizes ?? (quality.profile === "default-16k" ? [CAMPAIGN_LONG_RECALL_TOKENS] : [])),
    longItems: quality.longItems ?? null,
  });
}

export function qualityCategories(profile: QualityCampaignProfile): QualityCategory[] {
  if (profile === "full") return [...QUALITY_CATEGORIES] as QualityCategory[];
  if (profile === "sprint") return [...SPRINT_CATEGORIES] as QualityCategory[];
  const base = [...QUALITY_DEFAULT_CATEGORIES] as QualityCategory[];
  return profile === "default-16k" ? [...base, "long"] : base;
}

export function toolEvalOptions(template: ToolEvalTemplate, concurrency = 1): ToolEvalOptions {
  const parallel = toolEvalConcurrency({ concurrency });
  const base: ToolEvalOptions = { seed: 42, ...(parallel > 1 ? { parallel } : {}) };
  if (template === "short") return { ...base, short: true };
  if (template === "regular-hard") return { ...base, hardmode: true };
  if (template === "hard") return { ...base, "hardmode-only": true };
  return base;
}

/** Knobs that must match before two campaigns share a headline. Preset name is not one of them. */
export function campaignSignature(config: CampaignConfig): string {
  return JSON.stringify({
    reasoningEffort: config.reasoningEffort || "",
    decode: {
      thinking: config.decode.thinking,
      temperature: config.decode.temperature,
      concurrencies: sortedUnique(config.decode.concurrencies),
      contextTokens: config.decode.contextTokens,
      promptTypes: orderedTypes(config.decode.promptTypes),
      maxTokens: config.decode.maxTokens,
    },
    prefill: { contextSizes: sortedUnique(config.prefill.contextSizes) },
    quality: qualityStamp(config.quality),
    toolEval: { template: config.toolEval.template, concurrency: toolEvalConcurrency(config.toolEval) },
  });
}

export type CampaignDiffField =
  | "reasoningEffort"
  | "decode.thinking"
  | "decode.temperature"
  | "decode.concurrencies"
  | "decode.context"
  | "decode.promptTypes"
  | "decode.maxTokens"
  | "prefill.context"
  | "quality.profile"
  | "toolEval.template"
  | "toolEval.concurrency";

export function campaignDiffs(a: CampaignConfig, b: CampaignConfig): CampaignDiffField[] {
  const out: CampaignDiffField[] = [];
  if ((a.reasoningEffort || "") !== (b.reasoningEffort || "")) out.push("reasoningEffort");
  if (a.decode.thinking !== b.decode.thinking) out.push("decode.thinking");
  if (a.decode.temperature !== b.decode.temperature) out.push("decode.temperature");
  if (sortedUnique(a.decode.concurrencies).join() !== sortedUnique(b.decode.concurrencies).join()) out.push("decode.concurrencies");
  if (a.decode.contextTokens !== b.decode.contextTokens) out.push("decode.context");
  if (orderedTypes(a.decode.promptTypes).join() !== orderedTypes(b.decode.promptTypes).join()) out.push("decode.promptTypes");
  if (a.decode.maxTokens !== b.decode.maxTokens) out.push("decode.maxTokens");
  if (sortedUnique(a.prefill.contextSizes).join() !== sortedUnique(b.prefill.contextSizes).join()) out.push("prefill.context");
  if (qualityStamp(a.quality) !== qualityStamp(b.quality)) out.push("quality.profile");
  if (a.toolEval.template !== b.toolEval.template) out.push("toolEval.template");
  if (toolEvalConcurrency(a.toolEval) !== toolEvalConcurrency(b.toolEval)) out.push("toolEval.concurrency");
  return out;
}

export function campaignsComparable(a: CampaignConfig, b: CampaignConfig): boolean {
  return campaignDiffs(a, b).length === 0;
}

/** Wall-clock section time. Hours when the run is long; seconds only under a minute. */
export function formatSectionDuration(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return "—";
  const total = Math.round(ms / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${seconds}s`;
  return `${seconds}s`;
}

/** One row per decode job. A campaign the page adopted is the same run as the one that started those jobs. */
export function dedupeCampaigns(runs: CampaignRun[]): CampaignRun[] {
  const byKey = new Map<string, CampaignRun>();
  const order: string[] = [];
  for (const run of runs) {
    const key = run.jobs.decode ? `job:${run.jobs.decode}` : `id:${run.id}`;
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, run);
      order.push(key);
      continue;
    }
    if (prev.id.startsWith("camp-adopted-") && !run.id.startsWith("camp-adopted-")) byKey.set(key, run);
  }
  return order.map((key) => byKey.get(key)!);
}

export function newCampaignId(now = Date.now(), rand = Math.random): string {
  const suffix = Math.floor(rand() * 36 ** 4).toString(36).padStart(4, "0");
  return `camp-${now.toString(36)}-${suffix}`;
}

/**
 * A quality measurement that recorded a version replaces a label copied from
 * whatever was serving the port. A probe that only names a backend, such as
 * vllm on the Tandem server, does not replace the registry engine string.
 */
export function campaignEngine(
  stored: string | null | undefined,
  record: { backend?: string | null; engineVersion?: string | null; gitCommit?: string | null } | null | undefined,
): string | null {
  return preferRegistryEngine(stored, record);
}

/**
 * Percent for a quality category row. Divergence has no pass rate; its percentage is the
 * share of stored replies that terminated.
 */
export function categoryScorePct(
  category: string,
  summary: { pct?: number | null; passed?: number; scored?: number; total?: number; divergence?: { terminatedPct?: number | null } | null } | null | undefined,
): number | null {
  if (!summary) return null;
  if (category === "divergence") {
    const terminated = summary.divergence?.terminatedPct;
    if (terminated != null && Number.isFinite(terminated)) return terminated;
  }
  if (summary.pct != null && Number.isFinite(summary.pct)) return summary.pct;
  const scored = summary.scored ?? summary.total ?? 0;
  if (scored > 0 && summary.passed != null && Number.isFinite(summary.passed)) {
    return Math.round((summary.passed / scored) * 1000) / 10;
  }
  return null;
}

/** The failed Flash-Next campaign from the 2026-11-22 dashboard restart, 1:20:24 PM. */
const RETIRED_DECODE = "ed299200-14fd-46f9-969b-77ccf2a85ee5";
const RETIRED_START = Date.parse("2026-11-22T21:20:24.525Z");

export function isRetiredCampaign(run: Pick<CampaignRun, "status" | "startedAt" | "jobs" | "error" | "profile" | "modelId" | "engine">): boolean {
  if (run.jobs?.decode === RETIRED_DECODE) return true;
  if (run.status !== "failed" && run.status !== "stopped") return false;
  if (/server restarted while the benchmark was running/i.test(run.error ?? "")) return true;
  const start = Number(run.startedAt);
  if (!Number.isFinite(start) || Math.abs(start - RETIRED_START) > 120_000) return false;
  const name = `${run.profile ?? ""} ${run.modelId ?? ""} ${run.engine ?? ""}`;
  return /fp4-az|flash-next|qwen3\.8-flash/i.test(name) || name.trim() === "";
}

export function normalizeCampaignLabel(value: unknown): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, 80) : "";
}

export function normalizeReasoningEffort(value: unknown): ReasoningEffort {
  return value === "low" || value === "medium" || value === "high" || value === "xhigh" ? value : "";
}

/** Literal i18n keys. Empty effort is the model default. */
export function reasoningEffortLabel(effort: string | null | undefined, t: (key: string) => string): string {
  if (effort === "low") return t("campaign.effort.low");
  if (effort === "medium") return t("campaign.effort.medium");
  if (effort === "high") return t("campaign.effort.high");
  if (effort === "xhigh") return t("campaign.effort.xhigh");
  return t("campaign.effort.default");
}

const SECTION_KEY = "sparkdash.campaign.sections";

/** Open unless this section was closed on a previous visit. */
export function campaignSectionOpen(id: string): boolean {
  try {
    const raw = localStorage.getItem(SECTION_KEY);
    if (!raw) return true;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return typeof parsed[id] === "boolean" ? parsed[id] : true;
  } catch {
    return true;
  }
}

export function rememberCampaignSection(id: string, open: boolean) {
  try {
    const raw = localStorage.getItem(SECTION_KEY);
    const parsed = raw ? JSON.parse(raw) as Record<string, unknown> : {};
    localStorage.setItem(SECTION_KEY, JSON.stringify({ ...parsed, [id]: open }));
  } catch {
    /* private mode */
  }
}

/** Oldest first. Equal start times stay in id order so the numbers do not swap. */
export function campaignOrder<T extends { id: string; startedAt: number }>(runs: readonly T[]): T[] {
  return [...runs].sort((a, b) => a.startedAt - b.startedAt || a.id.localeCompare(b.id));
}

/** `mm/dd HH:mm` in local time. */
export function campaignWhen(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export type RankMark = "best" | "second" | "worst";

/** Best, second-best, and worst finite values. Ties share a mark. One distinct value is unmarked. */
export function rankColumn(values: readonly (number | null | undefined)[], higherBetter = true): Array<RankMark | null> {
  const finite = values.map((value) => (typeof value === "number" && Number.isFinite(value) ? value : null));
  const unique = [...new Set(finite.filter((value): value is number => value != null))].sort((a, b) => higherBetter ? b - a : a - b);
  if (unique.length < 2) return finite.map(() => null);
  const best = unique[0];
  const second = unique.length >= 3 ? unique[1] : null;
  const worst = unique[unique.length - 1];
  return finite.map((value) => {
    if (value == null) return null;
    if (value === best) return "best";
    if (second != null && value === second) return "second";
    if (value === worst) return "worst";
    return null;
  });
}

/** Keep at most `max` characters. A longer name keeps the full string for a tooltip. */
export function clipChars(value: string, max = 25): string {
  if (value.length <= max) return value;
  return `${value.slice(0, max - 1)}…`;
}

/** Aggregate tok/s for one prompt type at concurrency 1. */
export function decodeTypeAtOne(levels: readonly CampaignLevel[], type: string): number | null {
  const hit = levels.find((row) => row.type === type && row.concurrency === 1);
  return hit && Number.isFinite(hit.aggregate) ? hit.aggregate : null;
}

/** Code-prompt aggregate tok/s at concurrency 1. */
export function decodeCodeAtOne(levels: readonly CampaignLevel[]): number | null {
  return decodeTypeAtOne(levels, "code");
}

/** Prose-prompt aggregate tok/s at concurrency 1. */
export function decodeProseAtOne(levels: readonly CampaignLevel[]): number | null {
  return decodeTypeAtOne(levels, "prose");
}

/** JSON-prompt aggregate tok/s at concurrency 1. */
export function decodeJsonAtOne(levels: readonly CampaignLevel[]): number | null {
  return decodeTypeAtOne(levels, "json");
}

/** Prefill tok/s at 1k tokens. */
export function prefillAt1k(rows: readonly CampaignPrefillRow[]): number | null {
  const hit = rows.find((row) => row.tokens === 1024);
  return hit && Number.isFinite(hit.tps) ? hit.tps : null;
}

export function campaignTitle(run: Pick<CampaignRun, "modelId" | "engine"> & { profile?: string | null; label?: string | null }): string {
  const name = run.profile || run.modelId;
  const base = name && run.engine ? `${name} · ${run.engine}` : name || run.engine || "";
  const label = normalizeCampaignLabel(run.label);
  if (!label) return base;
  return base ? `${label} · ${base}` : label;
}

export interface RegistryProfile {
  name: string;
  engine: string;
}

/** The running registry profile on this port. A stopped profile that shares the port is not serving. */
export function registryProfile(
  models: readonly { name?: string | null; endpoint: string | null; runtime: string; engine: string | null }[],
  port: number,
): RegistryProfile | null {
  const hit = models.find((model) => model.runtime === "running" && model.name && model.engine && portOf(model.endpoint) === port);
  return hit?.name && hit.engine ? { name: hit.name, engine: hit.engine } : null;
}

export function registryEngine(
  models: readonly { endpoint: string | null; runtime: string; engine: string | null }[],
  port: number,
): string | null {
  return registryProfile(models, port)?.engine ?? null;
}

/** The Models-page name for an engine string that belongs to exactly one profile. */
export function profileForEngine(
  models: readonly { name: string; engine: string | null }[],
  engine: string | null | undefined,
): string | null {
  if (!engine) return null;
  const hits = models.filter((model) => model.engine === engine && model.name);
  return hits.length === 1 ? hits[0].name : null;
}

function portOf(endpoint: string | null): number | null {
  if (!endpoint) return null;
  try {
    const port = Number(new URL(endpoint).port);
    return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : null;
  } catch {
    return null;
  }
}

export function createCampaign(input: {
  sparkId: string;
  port: number;
  modelId: string | null;
  profile?: string | null;
  engine?: string | null;
  label?: string | null;
  host?: string | null;
  tls?: boolean;
  provider?: string | null;
  config: CampaignConfig;
  now?: number;
}): CampaignRun {
  return {
    id: newCampaignId(input.now),
    sparkId: input.sparkId,
    port: input.port,
    modelId: input.modelId,
    profile: input.profile ?? null,
    engine: input.engine ?? null,
    label: normalizeCampaignLabel(input.label),
    host: input.host ?? null,
    tls: input.tls === true,
    provider: input.provider ?? null,
    startedAt: input.now ?? Date.now(),
    completedAt: null,
    status: "running",
    stage: null,
    config: input.config,
    error: null,
    jobs: {},
    headlines: EMPTY_HEADLINES(),
  };
}

interface DecodeLike {
  results?: Array<{ promptType?: string; concurrency?: number; aggregateDecodeTps?: number; meanDecodeTps?: number; error?: string | null }>;
}

interface PrefillLike {
  results?: Array<{ targetTokens?: number; prefillTps?: number; error?: string | null }>;
}

interface QualityLike {
  results?: { overallPct?: number | null } | null;
}

interface ToolLike {
  summary?: { finalScore?: number | null } | null;
}

function finite(n: unknown): number | null {
  return typeof n === "number" && Number.isFinite(n) ? n : null;
}

/** Fill the headline numbers from the finished child jobs. Missing jobs leave their cells empty. */
export function headlinesFromJobs(jobs: {
  decode?: DecodeLike | null;
  prefill?: PrefillLike | null;
  quality?: QualityLike | null;
  tool?: ToolLike | null;
}): CampaignHeadlines {
  const levels: CampaignLevel[] = [];
  for (const row of jobs.decode?.results ?? []) {
    if (row.error) continue;
    const aggregate = finite(row.aggregateDecodeTps) ?? finite(row.meanDecodeTps);
    if (aggregate == null || aggregate <= 0) continue;
    levels.push({ type: row.promptType || "structured", concurrency: Number(row.concurrency) || 0, aggregate });
  }
  const atOne = levels.filter((row) => row.concurrency === 1);
  const decodeAgg = atOne.length ? atOne.reduce((sum, row) => sum + row.aggregate, 0) / atOne.length : null;
  const prefillRows: CampaignPrefillRow[] = [];
  for (const row of jobs.prefill?.results ?? []) {
    const tps = finite(row.prefillTps);
    if (row.error || tps == null || tps <= 0) continue;
    prefillRows.push({ tokens: Number(row.targetTokens) || 0, tps });
  }
  const largest = prefillRows.reduce<CampaignPrefillRow | null>((best, row) => (!best || row.tokens > best.tokens ? row : best), null);
  return {
    decodeAgg,
    prefillTps: largest?.tps ?? null,
    qualityPct: finite(jobs.quality?.results?.overallPct),
    toolScore: finite(jobs.tool?.summary?.finalScore),
    decodeLevels: levels,
    prefillRows,
  };
}

export { QUALITY_DEFAULT_LONG_ITEMS };
