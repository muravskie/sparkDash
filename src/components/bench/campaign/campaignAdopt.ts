import type { DecodeBenchJob, PrefillBenchJob, QualityBenchJob, QualityCategory, ToolEvalRun } from "../../../api/types";
import { backendLabel } from "../../../shared/llmBackends.js";
import {
  campaignOrder,
  engineLabel,
  headlinesFromJobs,
  normalizeCampaignLabel,
  normalizeReasoningEffort,
  campaignQualityRun,
  campaignStageOn,
  qualityCategories,
  type CampaignConfig,
  type CampaignRun,
  type ToolEvalTemplate,
} from "./campaign";

export interface AdoptSources {
  decode: DecodeBenchJob[];
  prefill: PrefillBenchJob[];
  quality: QualityBenchJob[];
  tool: ToolEvalRun[];
}

export type AdoptResult = { kind: "ready"; run: CampaignRun } | { kind: "waiting" } | { kind: "missing" };

function newest<T extends { startedAt?: number }>(rows: T[]): T | null {
  return rows.reduce<T | null>((best, row) => (!best || (row.startedAt ?? 0) > (best.startedAt ?? 0) ? row : best), null);
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && [...a].every((item, i) => item === b[i]);
}

function templateOf(options: Record<string, unknown> | undefined): ToolEvalTemplate {
  if (options?.["hardmode-only"] === true) return "hard";
  if (options?.hardmode === true) return "regular-hard";
  if (options?.short === true) return "short";
  return "regular";
}

/**
 * The newest completed decode, prefill, and quality on one port, in that order, plus the tool-eval
 * run that follows them. An older tool-eval does not count. A tool-eval that is still running
 * waits; it is not skipped and it is not cancelled.
 */
export function adoptFinishedCampaign(sparkId: string, sources: AdoptSources): AdoptResult {
  const decode = newest(sources.decode.filter((job) => job.status === "completed" && job.sparkId === sparkId));
  if (!decode) return { kind: "missing" };
  const port = decode.config?.port;
  const prefill = newest(sources.prefill.filter((job) =>
    job.status === "completed" && job.sparkId === sparkId && job.config?.port === port && job.startedAt >= decode.startedAt));
  if (!prefill) return { kind: "missing" };
  const quality = newest(sources.quality.filter((job) =>
    job.status === "completed" && job.sparkId === sparkId && job.config?.port === port && job.startedAt >= prefill.startedAt));
  if (!quality) return { kind: "missing" };

  const tools = sources.tool.filter((run) =>
    run.sparkId === sparkId && run.type === "tool-eval" && run.port === port && run.startedAt >= quality.startedAt);
  const running = tools.find((run) => run.status === "running");
  if (running) return { kind: "waiting" };
  const tool = newest(tools.filter((run) => run.status === "completed"));
  if (!tool) return { kind: "missing" };

  const categories = (quality.config?.categories ?? []) as QualityCategory[];
  const longSizes = quality.config?.longSizes ?? [];
  const defaultCats = qualityCategories("default");
  const longCats = qualityCategories("default-16k");
  const profile = sameList(categories, defaultCats)
    ? "default" as const
    : sameList(categories, longCats) && longSizes.length === 1 && longSizes[0] === 16384
      ? "default-16k" as const
      : "recorded" as const;

  const promptTypes = Array.isArray(decode.config?.promptTypes) && decode.config.promptTypes.length
    ? decode.config.promptTypes
    : decode.config?.promptType ? [decode.config.promptType] : [];

  const run: CampaignRun = {
    id: `camp-adopted-${decode.benchId}`,
    sparkId,
    port,
    modelId: decode.config?.modelId ?? null,
    profile: null,
    engine: engineLabel(quality.engine?.record?.backend, quality.engine?.record?.engineVersion || quality.engine?.record?.gitCommit),
    label: normalizeCampaignLabel(quality.config?.label) === "campaign" ? "" : normalizeCampaignLabel(quality.config?.label),
    host: null,
    tls: false,
    startedAt: decode.startedAt,
    completedAt: tool.finishedAt,
    status: "completed",
    stage: "tool-eval",
    config: {
      preset: "custom",
      reasoningEffort: normalizeReasoningEffort(quality.config?.reasoningEffort),
      decode: {
        thinking: decode.config?.thinking === true,
        temperature: Number(decode.config?.temperature ?? 0),
        concurrencies: [...(decode.config?.concurrencies ?? [])],
        contextTokens: Number(decode.config?.contextTokens ?? 0),
        promptTypes,
        maxTokens: Number(decode.config?.maxTokens ?? 400),
      },
      prefill: { contextSizes: [...(prefill.config?.contextSizes ?? [])] },
      quality: profile === "recorded"
        ? { profile, categories, longSizes: [...longSizes], longItems: quality.config?.longItems }
        : { profile },
      toolEval: {
        template: templateOf(tool.options),
        ...(Number.isInteger(Number(tool.options?.parallel)) && Number(tool.options.parallel) > 1
          ? { concurrency: Number(tool.options.parallel) }
          : {}),
      },
    },
    error: null,
    jobs: { decode: decode.benchId, prefill: prefill.benchId, quality: quality.benchId, toolEval: tool.id },
    headlines: headlinesFromJobs({ decode, prefill, quality, tool }),
  };
  return { kind: "ready", run };
}

function sameNumbers(a: readonly number[] | undefined, b: readonly number[] | undefined): boolean {
  const left = [...(a ?? [])].map(Number).filter((n) => Number.isFinite(n)).sort((x, y) => x - y);
  const right = [...(b ?? [])].map(Number).filter((n) => Number.isFinite(n)).sort((x, y) => x - y);
  return left.length === right.length && left.every((n, i) => n === right[i]);
}

function sameStrings(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  const left = [...(a ?? [])].sort();
  const right = [...(b ?? [])].sort();
  return left.length === right.length && left.every((n, i) => n === right[i]);
}

function sameEngineFamily(engine: string | null, backend: string | null): boolean {
  const label = backendLabel(backend);
  if (!label || !engine || label === "unknown") return false;
  return engine === label || engine.startsWith(`${label} `);
}

/** Model ids this campaign is known to have served. Exact strings only. */
function modelNames(run: CampaignRun, sources: AdoptSources): Set<string> {
  const names = new Set<string>();
  if (run.modelId) names.add(run.modelId);
  if (run.profile) names.add(run.profile);
  const quality = sources.quality.find((job) => job.benchId === run.jobs.quality);
  if (quality?.config?.modelId) names.add(quality.config.modelId);
  const decode = sources.decode.find((job) => job.benchId === run.jobs.decode);
  if (decode?.config?.modelId) names.add(decode.config.modelId);
  return names;
}

function decodeMatches(job: DecodeBenchJob, run: CampaignRun, names: Set<string>): boolean {
  const cfg = job.config;
  if (!cfg || job.status !== "completed" || job.sparkId !== run.sparkId || cfg.port !== run.port) return false;
  if (!cfg.modelId || !names.has(cfg.modelId)) return false;
  const want = run.config.decode;
  const types = Array.isArray(cfg.promptTypes) && cfg.promptTypes.length ? cfg.promptTypes : cfg.promptType ? [cfg.promptType] : [];
  const effort = cfg.thinking ? normalizeReasoningEffort(cfg.reasoningEffort) : "";
  const wantEffort = want.thinking ? normalizeReasoningEffort(run.config.reasoningEffort) : "";
  return cfg.thinking === want.thinking
    && effort === wantEffort
    && Number(cfg.temperature) === want.temperature
    && sameNumbers(cfg.concurrencies, want.concurrencies)
    && Number(cfg.contextTokens) === want.contextTokens
    && sameStrings(types, want.promptTypes)
    && Number(cfg.maxTokens) === want.maxTokens;
}

function prefillMatches(job: PrefillBenchJob, run: CampaignRun, names: Set<string>): boolean {
  const cfg = job.config;
  if (!cfg || job.status !== "completed" || job.sparkId !== run.sparkId || cfg.port !== run.port) return false;
  if (!cfg.modelId || !names.has(cfg.modelId)) return false;
  return sameNumbers(cfg.contextSizes, run.config.prefill.contextSizes);
}

function wantedCategories(quality: CampaignConfig["quality"]): string[] {
  return campaignQualityRun(quality).categories;
}

function wantedLong(quality: CampaignConfig["quality"]): number[] {
  return campaignQualityRun(quality).longSizes;
}

function qualityMatches(job: QualityBenchJob, run: CampaignRun, names: Set<string>): boolean {
  const cfg = job.config;
  if (!cfg || job.status !== "completed" || job.sparkId !== run.sparkId || cfg.port !== run.port) return false;
  if (!cfg.modelId || !names.has(cfg.modelId)) return false;
  const want = run.config.quality;
  if (normalizeReasoningEffort(cfg.reasoningEffort) !== normalizeReasoningEffort(run.config.reasoningEffort)) return false;
  if (!sameStrings(cfg.categories, wantedCategories(want))) return false;
  if (!sameNumbers(cfg.longSizes, wantedLong(want))) return false;
  if (want.longItems != null && cfg.longItems !== want.longItems) return false;
  const measured = engineLabel(job.engine?.record?.backend, job.engine?.record?.engineVersion || job.engine?.record?.gitCommit);
  if (run.engine && measured && measured !== run.engine) return false;
  if (run.engine && /\d/.test(run.engine) && !measured) return false;
  return true;
}

function toolBlocked(run: CampaignRun, tool: ToolEvalRun, sources: AdoptSources): boolean {
  const model = tool.summary?.model;
  if (!model) return true;
  for (const job of sources.quality) {
    if (job.sparkId !== run.sparkId || job.config?.port !== run.port || job.config?.modelId !== model) continue;
    if ((job.startedAt ?? 0) <= run.startedAt || (job.startedAt ?? 0) >= tool.startedAt) continue;
    const measured = engineLabel(job.engine?.record?.backend, job.engine?.record?.engineVersion || job.engine?.record?.gitCommit);
    if (measured && run.engine && measured !== run.engine) return true;
  }
  return false;
}

/**
 * Fill empty campaign stages from separate runs of the same model, engine family, and knobs.
 * A job already stored on a campaign is left where it is. Unknown backends and a later build of
 * the same model are not used.
 */
export function backfillCampaigns(runs: readonly CampaignRun[], sources: AdoptSources): CampaignRun[] {
  const claimed = new Set<string>();
  for (const run of runs) {
    for (const id of [run.jobs.decode, run.jobs.prefill, run.jobs.quality, run.jobs.toolEval]) {
      if (id) claimed.add(id);
    }
  }
  const changed: CampaignRun[] = [];
  for (const run of campaignOrder(runs)) {
    const jobs = { ...run.jobs };
    const headlines = { ...run.headlines };
    let dirty = false;
    const names = modelNames(run, sources);
    if (!jobs.decode && campaignStageOn(run.config, "decode")) {
      const job = sources.decode
        .filter((item) => !claimed.has(item.benchId) && decodeMatches(item, run, names))
        .sort((a, b) => Math.abs(a.startedAt - run.startedAt) - Math.abs(b.startedAt - run.startedAt))[0];
      if (job) {
        jobs.decode = job.benchId;
        claimed.add(job.benchId);
        const fresh = headlinesFromJobs({ decode: job });
        headlines.decodeAgg = fresh.decodeAgg;
        headlines.decodeLevels = fresh.decodeLevels;
        dirty = true;
      }
    }
    if (!jobs.prefill && campaignStageOn(run.config, "prefill")) {
      const job = sources.prefill
        .filter((item) => !claimed.has(item.benchId) && prefillMatches(item, run, names))
        .sort((a, b) => Math.abs(a.startedAt - run.startedAt) - Math.abs(b.startedAt - run.startedAt))[0];
      if (job) {
        jobs.prefill = job.benchId;
        claimed.add(job.benchId);
        const fresh = headlinesFromJobs({ prefill: job });
        headlines.prefillTps = fresh.prefillTps;
        headlines.prefillRows = fresh.prefillRows;
        dirty = true;
      }
    }
    if (!jobs.quality && campaignStageOn(run.config, "quality")) {
      const job = sources.quality
        .filter((item) => !claimed.has(item.benchId) && qualityMatches(item, run, names))
        .sort((a, b) => Math.abs(a.startedAt - run.startedAt) - Math.abs(b.startedAt - run.startedAt))[0];
      if (job) {
        jobs.quality = job.benchId;
        claimed.add(job.benchId);
        headlines.qualityPct = headlinesFromJobs({ quality: job }).qualityPct;
        dirty = true;
      }
    }
    if (!jobs.toolEval && campaignStageOn(run.config, "tool-eval")) {
      const tool = sources.tool
        .filter((item) => item.status === "completed" && item.type === "tool-eval" && item.sparkId === run.sparkId && item.port === run.port)
        .filter((item) => !claimed.has(item.id) && item.startedAt >= run.startedAt)
        .filter((item) => templateOf(item.options) === run.config.toolEval.template)
        .filter((item) => item.summary?.model != null && names.has(item.summary.model))
        .filter((item) => sameEngineFamily(run.engine, item.summary?.backend ?? null))
        .filter((item) => !toolBlocked(run, item, sources))
        .sort((a, b) => a.startedAt - b.startedAt)[0];
      if (tool) {
        jobs.toolEval = tool.id;
        claimed.add(tool.id);
        const score = tool.summary?.finalScore;
        headlines.toolScore = typeof score === "number" && Number.isFinite(score) ? score : headlines.toolScore;
        dirty = true;
      }
    }
    if (dirty) changed.push({ ...run, jobs, headlines });
  }
  return changed;
}
