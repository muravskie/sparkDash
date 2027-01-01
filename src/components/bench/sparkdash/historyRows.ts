import type { DecodeBenchJob, PrefillBenchJob, QualityBenchJob } from "../../../api/types";
import { decodeBenchTypeLabel, promptTypesOf } from "../../../shared/llmPrompts.js";
import { formatContextSize } from "../../../shared/prefillBench.js";
import { qualityProfile } from "../../../shared/qualityBench.js";
import { benchEngineLabel } from "../../SparkPage/benchEngine";
import { decodeBenchSamplingLabel } from "../../SparkPage/decodeSampling";

/** One line of a bench page's run-history table. */
export interface HistoryRow {
  id: string;
  startedAt: number;
  status: "running" | "completed" | "failed" | "cancelled";
  /** Run label (quality) or the bench's own shape, e.g. "×1, 2, 4". */
  label: string;
  model: string | null;
  /** Endpoint port the run used, when the history spans several (quality). */
  port?: number | null;
  /** The number to compare runs by, already formatted. */
  headline: string;
  /** Secondary facts for the same run. */
  detail: string;
  /** Compact sampling label, used by RigMark instead of a single Result column. */
  mode?: string;
  code?: string;
  prose?: string;
  structured?: string;
}

export interface BenchmarkHistoryLabels {
  peakAt: string;
  streamAtOne: string;
  startContext: string;
  bestAt: string;
  category: string;
  categories: string;
}

const DEFAULT_LABELS: BenchmarkHistoryLabels = {
  peakAt: "peak at", streamAtOne: "/stream at ×1", startContext: "start ctx", bestAt: "best at", category: "category", categories: "categories",
};

function aggregate(r: DecodeBenchJob["results"][number]): number {
  return r.aggregateDecodeTps > 0 ? r.aggregateDecodeTps : r.meanDecodeTps;
}

/** Peak aggregate decode tok/s over the levels that produced tokens. */
export function decodeHistoryRow(job: DecodeBenchJob, labels: BenchmarkHistoryLabels = DEFAULT_LABELS, registryEngine?: string | null): HistoryRow {
  const ok = job.results.filter((r) => r.totalDecodeTokens > 0 || r.totalCompletionTokens > 0);
  const best = ok.reduce<DecodeBenchJob["results"][number] | null>(
    (b, r) => (b == null || aggregate(r) > aggregate(b) ? r : b),
    null
  );
  const single = ok.find((r) => r.concurrency === 1);
  const types = promptTypesOf(job.config);
  const typeLabel = types.map((t) => decodeBenchTypeLabel(t)).join(", ");
  const conc = `×${job.config.concurrencies.join(", ")}`;
  return {
    id: job.benchId,
    startedAt: job.startedAt,
    status: job.status,
    label: typeLabel ? `${typeLabel} · ${conc}` : conc,
    model: job.config.modelId ?? job.results.find((r) => r.model)?.model ?? null,
    headline: best ? `${aggregate(best).toFixed(1)} tok/s` : "—",
    detail: [
      best ? `${labels.peakAt} ×${best.concurrency}` : null,
      single ? `${single.meanDecodeTps.toFixed(1)}${labels.streamAtOne}` : null,
      decodeBenchSamplingLabel(job.config),
      benchEngineLabel(job.engine, registryEngine),
      job.config.contextTokens ? `${formatContextSize(job.config.contextTokens)} ${labels.startContext}` : null,
    ]
      .filter(Boolean)
      .join(" · "),
  };
}

/** Fastest prefill tok/s over the context sizes that completed. */
export function prefillHistoryRow(job: PrefillBenchJob, labels: BenchmarkHistoryLabels = DEFAULT_LABELS, registryEngine?: string | null): HistoryRow {
  const ok = job.results.filter((r) => r.prefillTps > 0);
  const best = ok.reduce<PrefillBenchJob["results"][number] | null>(
    (b, r) => (b == null || r.prefillTps > b.prefillTps ? r : b),
    null
  );
  const sizes = job.config.contextSizes;
  return {
    id: job.benchId,
    startedAt: job.startedAt,
    status: job.status,
    label: sizes.length ? sizes.map(formatContextSize).join(", ") : "—",
    model: job.config.modelId ?? job.results.find((r) => r.model)?.model ?? null,
    headline: best ? `${best.prefillTps.toFixed(1)} tok/s` : "—",
    detail: [best ? `${labels.bestAt} ${formatContextSize(best.targetTokens)}` : null, benchEngineLabel(job.engine, registryEngine)].filter(Boolean).join(" · "),
  };
}

export function qualityHistoryRow(job: QualityBenchJob, labels: BenchmarkHistoryLabels = DEFAULT_LABELS): HistoryRow {
  // WP1: only a named profile carries a headline overall; a partial run (also one saved before
  // profiles existed) shows its categories instead.
  const profile = job.config.profile ?? qualityProfile(job.config.categories);
  const overall = profile === "custom" ? null : job.results?.overallPct;
  const ci = profile === "custom" ? null : job.results?.overallCi;
  const cats = Object.keys(job.results?.categories ?? {}).length;
  const catsText = cats ? `${cats} ${cats === 1 ? labels.category : labels.categories}` : "";
  return {
    id: job.benchId,
    startedAt: job.startedAt,
    status: job.status,
    label: job.config.label || "—",
    model: job.config.modelId ?? null,
    port: Number.isInteger(job.config.port) ? job.config.port : null,
    headline: overall == null ? "—" : `${overall.toFixed(1)}%`,
    // WP7: suite and scoring versions on the row, so runs that cannot pair are visible before a compare is refused.
    detail: [catsText, ci ? `${ci[0].toFixed(1)}–${ci[1].toFixed(1)}` : null, `suite v${job.config.suiteVersion ?? 1} · scoring v${job.config.scoringVersion ?? 1}`]
      .filter(Boolean)
      .join(" · "),
  };
}

/** All stored runs, or only the port selected for the next run. */
export function filterHistoryByPort<T extends { config?: { port?: number | null } }>(
  rows: readonly T[],
  scope: "all" | "port",
  port: number
): T[] {
  if (scope !== "port") return [...rows];
  return rows.filter((row) => row.config?.port === port);
}
