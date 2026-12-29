import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { benchEngineLabel } from "./benchEngine";
import { decodeBenchSamplingLabel, decodeBenchSamplingMixed } from "./decodeSampling";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import "../../styles/dialogs.css";
import {
  cancelDecodeBench,
  clearDecodeBenchHistory,
  getDecodeBench,
  listDecodeBench,
  startDecodeBench,
} from "../../api/client";
import type { DecodeBenchJob, LlmBenchTarget } from "../../api/types";
import { useModalPresence } from "../../hooks/useModalPresence";
import { BenchCopyButton } from "./BenchCopyButton";
import { BenchSwitcher, type BenchKind } from "./BenchSwitcher";
import { XIcon } from "../ui/icons";
import { buildDecodeShareCard, shareCardFileName } from "./benchShareCard";
import { useShareCardLabels } from "../bench/tooleval/shareCardLabels";
import { HistoryTable, PageCard, PageEmpty, PageLayout, ShowArchivedCheck } from "../bench/sparkdash/pageParts";
import { useBenchArchive, visibleArchived } from "../bench/sparkdash/benchArchive";
import { decodeHistoryRow } from "../bench/sparkdash/historyRows";
import { LiveTps } from "../bench/sparkdash/LiveTps";
import { formatDuration } from "../../shared/formatDuration";
import { formatLlmBaseUrl } from "../../shared/llmTarget.js";
import {
  PREFILL_MAX_CONTEXT_SIZE,
  PREFILL_MIN_CONTEXT_SIZE,
  formatContextSize,
  parseContextSize,
} from "../../shared/prefillBench.js";
import {
  DECODE_BENCH_DEFAULT_TYPE,
  DECODE_BENCH_TYPES,
  DECODE_BENCH_TYPE_META,
  decodeBenchTypeLabel,
  promptTypesOf,
  type DecodeBenchPromptType as PromptType,
} from "../../shared/llmPrompts.js";
import {
  aggregateTps,
  groupDecodeResults,
  overlapRatio,
  streamTps,
  streamWindowTitle,
  streamsDidNotOverlap,
  sumTps,
} from "./decodeRates";
import { RateDelta, ResultBars, ThroughputCompare } from "./ThroughputCompare";
import { checkDecodeComparable, compareDecodeRuns, type ThroughputCompareRow } from "./compareThroughput";

const CONCURRENCY_OPTIONS = [1, 2, 3, 4, 5, 6, 8, 10, 12, 16, 24, 32] as const;
const DEFAULT_SELECTED = [1, 2];
const DEFAULT_MAX_TOKENS = 400;
const DEFAULT_TEMPERATURE = 0.7;
const DEFAULT_THINKING = true;
const DEFAULT_PROMPT_TYPE: PromptType = DECODE_BENCH_DEFAULT_TYPE;
/** Start-context presets (tokens); 0 starts empty. A custom size can be typed too. */
const CONTEXT_PRESETS = [0, 16384, 32768, 65536, 131072, 262144] as const;

/** "128k", "131072" → tokens; "" → 0 (empty context); anything else → null. */
function parseContextDraft(raw: string): number | null {
  const t = raw.trim().toLowerCase();
  if (t === "") return 0;
  const m = /^(\d+)(k?)$/.exec(t);
  if (!m) return null;
  const n = parseInt(m[1], 10) * (m[2] ? 1024 : 1);
  return n === 0 ? 0 : parseContextSize(n);
}

function contextLabel(tokens: number | undefined): string {
  return tokens && tokens > 0 ? ` · ${formatContextSize(tokens)} ctx` : "";
}

function typeListLabel(job: DecodeBenchJob): string {
  const types = promptTypesOf(job.config);
  if (types.length) return types.map((type) => decodeBenchTypeLabel(type)).join(", ");
  return decodeBenchTypeLabel(job.config?.promptType);
}

interface BenchmarkDialogProps {
  /** Modal only; the page variant is always open. */
  open?: boolean;
  onClose?: () => void;
  /** "page" renders the same content inline (no overlay, close button or switcher). */
  variant?: "modal" | "page";
  sparkId: string;
  llmPort: number;
  modelId: string | null;
  /** Exact served request IDs; undefined for targets without model discovery. */
  models?: string[];
  remoteTarget?: LlmBenchTarget | null;
  /** Playground provider id when the page's Remote control is the hosted picker. */
  provider?: string | null;
  /** False when that provider has no key on the server. */
  providerCredential?: boolean | null;
  /** Settings → Benchmark share image: the copy button also carries the card. */
  shareImage?: boolean;
  /** Unit display name for the share-card header. */
  sparkName?: string | null;
  /** Probe backend id for the share card's engine chip. */
  engine?: string | null;
  /** Registry engine string from the Models page, when a profile is serving. */
  profileEngine?: string | null;
  /** Probe exposure/auth posture for the share-card chip. */
  posture?: { label: string; level: "ok" | "warn" | "danger" } | null;
  /** Switch to another benchmark dialog (Decode / Prefill / Quality). Switcher hidden when omitted. */
  onSwitchBench?: (kind: BenchKind) => void;
  /** The engine's current generation tok/s (monitor reading); shown live while a run is in flight. */
  liveTps?: number | null;
}

function useEscape(onClose: () => void, enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [onClose, enabled]);
}

/** Lock body scroll while the modal is open (important on iOS). */
function useBodyScrollLock(locked: boolean) {
  useEffect(() => {
    if (!locked) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, [locked]);
}

function statusLabel(status: DecodeBenchJob["status"]): string {
  switch (status) {
    case "running":
      return "Running";
    case "completed":
      return "Completed";
    case "failed":
      return "Failed";
    case "cancelled":
      return "Cancelled";
    default:
      return status;
  }
}

function formatTtft(ms: number): string {
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)}s`;
  return `${Math.round(ms)}ms`;
}

/**
 * Build a plain-text benchmark summary for the clipboard.
 * Format: "<model> | decode tok/s results:" header, then one line per
 * concurrency level with decode tok/s and key metrics.
 */
function buildShareText(job: DecodeBenchJob, modelId: string | null): string {
  const name = modelId || "unknown model";
  const typeLabel = typeListLabel(job);
  const order = promptTypesOf(job.config);
  const multi = order.length > 1;
  const ctx = job.config?.contextTokens ? `, starting at ${formatContextSize(job.config.contextTokens)} context` : "";
  const head = `${name} | decode tok/s results (${typeLabel}, ${decodeBenchSamplingLabel(job.config)}${ctx}):`;

  const lines = job.results
    .slice()
    .sort((a, b) => {
      const ta = order.indexOf((a.promptType ?? order[0]) as PromptType);
      const tb = order.indexOf((b.promptType ?? order[0]) as PromptType);
      if (ta !== tb) return ta - tb;
      return a.concurrency - b.concurrency;
    })
    .map((r) => {
      const kind = multi && r.promptType ? `${decodeBenchTypeLabel(r.promptType)} ` : "";
      if (r.totalDecodeTokens > 0 || r.totalCompletionTokens > 0) {
        return `${kind}×${r.concurrency}  ${aggregateTps(r).toFixed(1)} agg  ${sumTps(r).toFixed(1)} sum  ${streamTps(r).toFixed(1)}/str  · TTFT ${formatTtft(r.meanTtftMs)}`;
      }
      return `${kind}×${r.concurrency}  failed${r.error ? ` — ${r.error}` : ""}`;
    });

  return [head, "", ...lines].join("\n");
}

function ResultRow({
  r,
  max,
  other,
  otherStream,
  level,
  absent,
}: {
  r: DecodeBenchJob["results"][number] | null;
  max: number;
  /** Compared-run aggregate. Undefined means this row is not in a comparison. */
  other?: number | null;
  otherStream?: number | null;
  level?: string;
  /** This run never executed the level, so it shows 0 and an empty bar. */
  absent?: boolean;
}) {
  const { t } = useTranslation("benchmarks");
  const agg = r ? aggregateTps(r) : absent ? 0 : null;
  const stream = r ? streamTps(r) : absent ? 0 : null;
  const sum = r ? sumTps(r) : absent ? 0 : null;
  const overlap = r ? overlapRatio(r) : null;
  const note = r && streamsDidNotOverlap(r) ? "Streams did not overlap." : null;
  const tip = r ? [r.error, streamWindowTitle(r)].filter(Boolean).join("\n") : "";
  const rate = (n: number | null) => (n == null ? "—" : n.toFixed(1));
  return (
    <article className="bench-result-row" title={tip || undefined}>
      <div className="bench-result-row__load">
        <span className="bench-result-row__badge">{r ? `×${r.concurrency}` : level || "×"}</span>
        <div className="bench-result-row__facts">
          {r ? (
            <>
              {r.contextTokens ? (
                <>
                  <span className={r.warning ? "text-warning" : undefined}>
                    {t("decode.contextAbbr")} <strong>{formatContextSize(r.contextTokens)}</strong>
                  </span>
                  <span className="bench-result-row__sep" aria-hidden>
                    ·
                  </span>
                </>
              ) : null}
              <span>
                {t("prefill.ttft")} <strong>{formatTtft(r.meanTtftMs)}</strong>
              </span>
              <span className="bench-result-row__sep" aria-hidden>
                ·
              </span>
              <span className={r.streamsFailed ? "text-warning" : undefined}>
                <strong>
                  {r.streamsOk}/{r.streamsOk + r.streamsFailed}
                </strong>{" "}
                {t("decode.streams")}
              </span>
              {overlap != null ? (
                <>
                  <span className="bench-result-row__sep" aria-hidden>
                    ·
                  </span>
                  <span>
                    overlap <strong>{overlap.toFixed(2)}</strong>
                  </span>
                </>
              ) : null}
            </>
          ) : (
            <span>{absent ? "0" : "—"}</span>
          )}
        </div>
      </div>

      <div className="bench-result-row__speeds bench-speeds--three">
        <div className="bench-result-row__metric">
          <span className="bench-result-row__label">{t("dialog.stream")}</span>
          <span className="bench-result-row__value">
            <RateDelta mine={stream} other={otherStream} />
            {rate(stream)}
            <span className="bench-result-row__unit">tok/s</span>
          </span>
        </div>
        <div className="bench-result-row__metric">
          <span className="bench-result-row__label">Sum</span>
          <span className="bench-result-row__value">
            {rate(sum)}
            <span className="bench-result-row__unit">tok/s</span>
          </span>
        </div>
        <div className="bench-result-row__metric">
          <span className="bench-result-row__label">Aggregate</span>
          <span className="bench-result-row__value bench-result-row__value--accent">
            <RateDelta mine={agg} other={other} />
            {rate(agg)}
            <span className="bench-result-row__unit">tok/s</span>
          </span>
        </div>
      </div>

      {note ? <p className="bench-result-row__note">{note}</p> : null}

      <ResultBars mine={agg} other={other} max={max} />
      {r?.warning && <p className="bench-sheet__hint text-warning">{r.warning}</p>}
    </article>
  );
}

function decodeResultFor(job: DecodeBenchJob, key: string): DecodeBenchJob["results"][number] | null {
  const split = key.indexOf(":");
  const type = split >= 0 ? key.slice(0, split) : key;
  const concurrency = Number(split >= 0 ? key.slice(split + 1) : "");
  const fallback = promptTypesOf(job.config)[0] ?? "default";
  return (
    job.results.find((r) => (r.promptType ?? fallback) === type && r.concurrency === concurrency) ?? null
  );
}

function ResultGroups({ job, max, compare }: { job: DecodeBenchJob; max: number; compare?: ThroughputCompareRow[] | null }) {
  if (!compare?.length) {
    return (
      <>
        {groupDecodeResults(job).map((g) => (
          <div key={g.label ?? g.type ?? "levels"}>
            {g.label ? <div className="bench-results__caption">{g.label}</div> : null}
            {g.rows.map((r) => (
              <ResultRow key={`${r.promptType ?? g.type ?? "t"}-${r.concurrency}`} r={r} max={max} />
            ))}
          </div>
        ))}
      </>
    );
  }
  let lastGroup: string | null = null;
  return (
    <>
      {compare.map((row) => {
        const showGroup = Boolean(row.group) && row.group !== lastGroup;
        lastGroup = row.group;
        const found = decodeResultFor(job, row.key);
        return (
          <div key={row.key}>
            {showGroup ? <div className="bench-results__caption">{row.group}</div> : null}
            <ResultRow
              r={found}
              absent={!found && row.primaryA === 0}
              level={row.level}
              max={max}
              other={row.primaryB}
              otherStream={row.secondaryB}
            />
          </div>
        );
      })}
    </>
  );
}

export function BenchmarkDialog({
  open: openProp = true,
  onClose = () => {},
  variant = "modal",
  sparkId,
  llmPort,
  modelId,
  models,
  remoteTarget = null,
  provider = null,
  providerCredential = null,
  shareImage = false,
  sparkName = null,
  engine = null,
  profileEngine = null,
  posture = null,
  onSwitchBench,
  liveTps = null,
}: BenchmarkDialogProps) {
  const { t } = useTranslation("benchmarks");
  const shareCardLabels = useShareCardLabels();
  const historyLabels = { peakAt: t("history.peakAt"), streamAtOne: t("history.streamAtOne"), startContext: t("history.startContext"), bestAt: t("history.bestAt"), category: t("history.category"), categories: t("history.categories") };
  const isPage = variant === "page";
  const open = isPage || openProp;
  const [history, setHistory] = useState<DecodeBenchJob[]>([]);
  const [showArchived, setShowArchived] = useState(false);
  const archivedDecode = useBenchArchive("decode");
  const [selected, setSelected] = useState<number[]>([...DEFAULT_SELECTED]);
  const [maxTokensDraft, setMaxTokensDraft] = useState(String(DEFAULT_MAX_TOKENS));
  const [promptTypes, setPromptTypes] = useState<PromptType[]>([DEFAULT_PROMPT_TYPE]);
  const [temperatureDraft, setTemperatureDraft] = useState(String(DEFAULT_TEMPERATURE));
  const [thinking, setThinking] = useState(DEFAULT_THINKING);
  const [reasoningEffort, setReasoningEffort] = useState<"" | "low" | "medium" | "high" | "xhigh">("");
  const [contextDraft, setContextDraft] = useState("");
  const [job, setJob] = useState<DecodeBenchJob | null>(null);
  const [compareId, setCompareId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [loadingLast, setLoadingLast] = useState(false);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const copyResetRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const benchPort = remoteTarget?.port ?? llmPort;
  const [selectedModel, setSelectedModel] = useState<string | null>(null);
  const [modelNotice, setModelNotice] = useState<string | null>(null);
  const selectionTargetRef = useRef<string | null>(null);
  const selectionTarget = JSON.stringify([sparkId, llmPort, remoteTarget?.host, remoteTarget?.port, remoteTarget?.tls, provider, provider ? modelId : null]);
  const hostedAway = Boolean(remoteTarget || provider);
  const availableModels = useMemo(() => hostedAway ? [] : [...new Set(
    (models ?? []).filter((id) => typeof id === "string" && id.trim().length > 0)
  )], [models, hostedAway]);
  const hasModelDiscovery = !hostedAway && models !== undefined;
  const providerBlocked = Boolean(provider) && (!modelId || providerCredential === false);
  const modelSelectionValid = !hasModelDiscovery || (selectedModel !== null && availableModels.includes(selectedModel));

  useEffect(() => {
    if (!open) {
      selectionTargetRef.current = null;
      return;
    }
    const targetChanged = selectionTargetRef.current !== selectionTarget;
    selectionTargetRef.current = selectionTarget;
    if (!targetChanged && hasModelDiscovery && selectedModel && availableModels.includes(selectedModel)) return;
    const next = hasModelDiscovery
      ? (targetChanged && modelId && availableModels.includes(modelId) ? modelId : availableModels[0] ?? null)
      : provider ? modelId : remoteTarget ? null : modelId;
    if (targetChanged) setModelNotice(null);
    else if (hasModelDiscovery && selectedModel && selectedModel !== next) {
      setModelNotice(next ? `Selected model is no longer served. Switched to ${next}.` : "No models are currently served by this target.");
    } else setModelNotice(null);
    setSelectedModel(next);
  }, [open, selectionTarget, hasModelDiscovery, availableModels, modelId, remoteTarget, provider, selectedModel]);

  const stopPoll = useCallback(() => {
    if (pollRef.current != null) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  const isRunning = job?.status === "running";
  // A saved run belongs to the model it ran against, which may not be the one loaded now (or any).
  const resultModelId = job?.config?.modelId || job?.results?.find((r) => r.model)?.model || modelId;

  const { mounted, visible } = useModalPresence(open);

  useEscape(onClose, open && !starting && !isPage);
  useBodyScrollLock(mounted && !isPage);

  const refreshHistory = useCallback(() => {
    void listDecodeBench(sparkId, benchPort)
      .then((data) => setHistory(data.history ?? []))
      .catch(() => {
        /* history is optional */
      });
  }, [sparkId, benchPort]);

  const applyJobConfig = useCallback((j: DecodeBenchJob) => {
    if (Array.isArray(j.config?.concurrencies) && j.config.concurrencies.length > 0) {
      setSelected([...j.config.concurrencies].sort((a, b) => a - b));
    }
    if (j.config?.maxTokens != null) {
      setMaxTokensDraft(String(j.config.maxTokens));
    }
    setContextDraft(j.config?.contextTokens ? String(j.config.contextTokens) : "");
    // Last-run types are shown on results; the picker always defaults to Structured
    // for the next Run. Only a still-running job pins the picker.
    if (j.status === "running") {
      const types = promptTypesOf(j.config);
      if (types.length) setPromptTypes(types);
    } else {
      setPromptTypes([DEFAULT_PROMPT_TYPE]);
    }
  }, []);

  const startPolling = useCallback(
    (benchId: string) => {
      stopPoll();
      pollRef.current = setInterval(() => {
        void getDecodeBench(sparkId, benchId)
          .then((j) => {
            setJob(j);
            setError(null);
            if (j.status !== "running") {
              stopPoll();
              refreshHistory();
            }
          })
          .catch((err: Error) => {
            // Server --watch / restart can drop the in-memory job for a moment.
            // Recover via list, or show a clear interrupt message instead of a bare 404.
            void listDecodeBench(sparkId, benchPort)
              .then((data) => {
                if (data.active) {
                  setJob(data.active);
                  setError(null);
                  if (data.active.benchId !== benchId) {
                    startPolling(data.active.benchId);
                  } else if (data.active.status !== "running") {
                    stopPoll();
                  }
                  return;
                }
                const finished =
                  data.history?.find((j) => j.benchId === benchId) ||
                  (data.last?.benchId === benchId ? data.last : null);
                if (finished) {
                  setJob(finished);
                  setError(null);
                  stopPoll();
                  return;
                }
                setError(
                  err.message === "Benchmark not found"
                    ? "Benchmark interrupted — server restarted during the run"
                    : err.message
                );
                stopPoll();
              })
              .catch(() => {
                setError(
                  err.message === "Benchmark not found"
                    ? "Benchmark interrupted — server restarted during the run"
                    : err.message
                );
                stopPoll();
              });
          });
      }, 800);
    },
    [sparkId, benchPort, stopPoll, refreshHistory]
  );

  useEffect(() => {
    if (!open) {
      stopPoll();
      setPromptTypes([DEFAULT_PROMPT_TYPE]);
      return;
    }
    setError(null);
    setJob(null);
    let cancelled = false;
    setLoadingLast(true);
    listDecodeBench(sparkId, benchPort)
      .then((data) => {
        if (cancelled) return;
        setHistory(data.history ?? []);
        if (data.active) {
          setJob(data.active);
          applyJobConfig(data.active);
          if (data.active.status === "running") {
            startPolling(data.active.benchId);
          }
          return;
        }
        if (data.last) {
          setJob(data.last);
          applyJobConfig(data.last);
          return;
        }
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message);
      })
      .finally(() => {
        if (!cancelled) setLoadingLast(false);
      });
    return () => {
      cancelled = true;
      stopPoll();
    };
  }, [open, sparkId, benchPort, remoteTarget?.host, remoteTarget?.tls, stopPoll, startPolling, applyJobConfig]);

  useEffect(() => () => stopPoll(), [stopPoll]);

  useEffect(
    () => () => {
      if (copyResetRef.current != null) clearTimeout(copyResetRef.current);
    },
    []
  );

  const toggleType = (id: PromptType) => {
    if (isRunning || starting) return;
    setPromptTypes((prev) => {
      if (prev.includes(id)) {
        if (prev.length === 1) return prev;
        return DECODE_BENCH_TYPES.filter((t) => t !== id && prev.includes(t));
      }
      return DECODE_BENCH_TYPES.filter((t) => t === id || prev.includes(t));
    });
  };

  const toggleConcurrency = (n: number) => {
    if (isRunning || starting) return;
    setSelected((prev) => {
      if (prev.includes(n)) {
        if (prev.length === 1) return prev;
        return prev.filter((x) => x !== n).sort((a, b) => a - b);
      }
      return [...prev, n].sort((a, b) => a - b);
    });
  };

  const startLockRef = useRef(false);

  // Page only: a run started from the Spark page's dialog (or another tab) shows up here too.
  useEffect(() => {
    if (!isPage) return;
    const t = setInterval(() => {
      if (pollRef.current != null || startLockRef.current) return;
      void listDecodeBench(sparkId, benchPort)
        .then((data) => {
          setHistory(data.history ?? []);
          if (data.active?.status === "running" && pollRef.current == null && !startLockRef.current) {
            setJob(data.active);
            setCompareId("");
            applyJobConfig(data.active);
            startPolling(data.active.benchId);
          }
        })
        .catch(() => {
          /* next tick */
        });
    }, 5000);
    return () => clearInterval(t);
  }, [isPage, sparkId, benchPort, applyJobConfig, startPolling]);

  const handleStart = async () => {
    if (startLockRef.current) return;
    if (providerBlocked) {
      setError(providerCredential === false ? "This provider has no API key on the server" : "Choose a model");
      return;
    }
    if (!modelSelectionValid) {
      setError(t("decode.errorModel"));
      return;
    }
    if (selected.length === 0) {
      setError(t("decode.errorConcurrency"));
      return;
    }
    if (promptTypes.length === 0) {
      setError("Select at least one prompt type");
      return;
    }
    const maxTokens = parseInt(maxTokensDraft.trim(), 10);
    if (!Number.isInteger(maxTokens) || maxTokens < 64 || maxTokens > 2048) {
      setError(t("decode.errorMaxTokens"));
      return;
    }
    const temperature = Number(temperatureDraft.trim());
    if (temperatureDraft.trim() === "" || !Number.isFinite(temperature) || temperature < 0 || temperature > 2) {
      setError(t("decode.errorTemperature"));
      return;
    }
    const contextTokens = parseContextDraft(contextDraft);
    if (contextTokens == null) {
      setError(
        `Start context must be ${PREFILL_MIN_CONTEXT_SIZE} to ${PREFILL_MAX_CONTEXT_SIZE.toLocaleString()} tokens (e.g. 131072 or 128k), or empty`
      );
      return;
    }
    startLockRef.current = true;
    setStarting(true);
    setError(null);
    setJob(null);
    setCompareId("");
    try {
      const started = await startDecodeBench(sparkId, {
        port: benchPort,
        concurrencies: selected,
        maxTokens,
        modelId: provider ? modelId || undefined : selectedModel || undefined,
        promptTypes,
        temperature,
        thinking,
        reasoningEffort: thinking ? reasoningEffort : "",
        ...(contextTokens > 0 ? { contextTokens } : {}),
        ...(provider
          ? { provider }
          : remoteTarget
            ? { host: remoteTarget.host, tls: remoteTarget.tls }
            : {}),
      });
      setJob(started);
      startPolling(started.benchId);
      if (isPage) refreshHistory();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      startLockRef.current = false;
      setStarting(false);
    }
  };

  const handleCancel = async () => {
    if (!job || job.status !== "running") return;
    try {
      const j = await cancelDecodeBench(sparkId, job.benchId);
      setJob(j);
      startPolling(job.benchId);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleNewRun = () => {
    stopPoll();
    setJob(null);
    setError(null);
    setCompareId("");
  };

  const handleClear = async () => {
    if (!job || job.status === "running") return;
    setError(null);
    try {
      await clearDecodeBenchHistory(sparkId, benchPort);
      stopPoll();
      setJob(null);
      setCompareId("");
      setHistory([]);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleView = (id: string) => {
    const found = history.find((h) => h.benchId === id);
    if (!found || isRunning) return;
    stopPoll();
    setError(null);
    setJob(found);
    setCompareId("");
  };

  if (!mounted) return null;

  const progressPct =
    job && job.progress.totalLevels > 0
      ? Math.round(
          ((job.progress.completedLevels + (job.status === "running" ? 0.35 : 0)) /
            job.progress.totalLevels) *
            100
        )
      : 0;

  const maxAgg = job ? Math.max(0, ...job.results.map((r) => (aggregateTps(r) > 0 ? aggregateTps(r) : 0))) : 0;
  const compareJob =
    compareId && job && compareId !== job.benchId ? history.find((h) => h.benchId === compareId) ?? null : null;
  const compareCheck = compareId
    ? compareJob && job
      ? checkDecodeComparable(job, compareJob)
      : { ok: false, reason: "That run is no longer in history.", notes: [] }
    : null;
  const compareRows = compareJob && job && compareCheck?.ok ? compareDecodeRuns(job, compareJob) : [];
  const showConfig = (isPage || !job || job.status === "running") && !loadingLast;
  const showResults = job && job.status !== "running";

  const configNode = (
    <>
          {showConfig && (
            <section className="bench-sheet__section">
              {availableModels.length > 1 && (
                <div className="bench-field">
                  <div className="bench-field__head">
                    <label htmlFor="bench-model-select" className="bench-sheet__section-title">{t("dialog.model")}</label>
                    <p className="bench-sheet__hint">{t("decode.modelHint")}</p>
                  </div>
                  <select
                    id="bench-model-select"
                    className="bench-select"
                    value={selectedModel ?? ""}
                    disabled={isRunning || starting}
                    onChange={(e) => {
                      setSelectedModel(e.target.value);
                      setModelNotice(null);
                    }}
                  >
                    {availableModels.map((id) => <option key={id} value={id}>{id}</option>)}
                  </select>
                </div>
              )}
              {modelNotice && availableModels.length > 0 && <p className="bench-sheet__hint" role="status">{modelNotice}</p>}
              {hasModelDiscovery && availableModels.length === 0 && (
                <p className="bench-sheet__hint" role="status">{t("decode.noModels")}</p>
              )}
              <div className="bench-field">
                <div className="bench-field__head">
                  <h3 className="bench-sheet__section-title">{t("decode.type")}</h3>
                  <p className="bench-sheet__hint">
                    {promptTypes.length === 1
                      ? DECODE_BENCH_TYPE_META.find((meta) => meta.id === promptTypes[0])?.hint
                      : "Selected types run in order, then each concurrency level."}
                    {` · temp ${temperatureDraft || "?"}, thinking ${thinking ? "on" : "off"}, effort ${thinking ? (reasoningEffort || "default") : "0"}`}
                  </p>
                </div>
                <div className="bench-type-grid" role="group" aria-label={t("decode.typeAria")}>
                  <button
                    type="button"
                    aria-pressed={promptTypes.length === DECODE_BENCH_TYPES.length}
                    title="Select structured, prose, code, and JSON"
                    disabled={isRunning || starting}
                    onClick={() => setPromptTypes([...DECODE_BENCH_TYPES])}
                    className={`bench-conc-btn${promptTypes.length === DECODE_BENCH_TYPES.length ? " is-on" : ""}`}
                  >
                    All types
                  </button>
                  {DECODE_BENCH_TYPE_META.map((t) => {
                    const on = promptTypes.includes(t.id);
                    return (
                      <button
                        key={t.id}
                        type="button"
                        aria-pressed={on}
                        title={t.hint}
                        disabled={isRunning || starting}
                        onClick={() => toggleType(t.id)}
                        className={`bench-conc-btn${on ? " is-on" : ""}`}
                      >
                        {t.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="bench-field">
                <div className="bench-field__head">
                  <h3 className="bench-sheet__section-title">{t("decode.thinking")}</h3>
                  <p className="bench-sheet__hint">
                    {t("decode.thinkingHint")}
                  </p>
                </div>
                <div className="bench-type-grid" role="radiogroup" aria-label={t("decode.thinking")}>
                  {([true, false] as const).map((on) => (
                    <button
                      key={String(on)}
                      type="button"
                      role="radio"
                      aria-checked={thinking === on}
                      disabled={isRunning || starting}
                      onClick={() => {
                        setThinking(on);
                        if (!on) setReasoningEffort("");
                      }}
                      className={`bench-conc-btn${thinking === on ? " is-on" : ""}`}
                    >
                      {on ? t("decode.withThinking") : t("decode.withoutThinking")}
                    </button>
                  ))}
                </div>
              </div>

              <div className="bench-field">
                <div className="bench-field__head">
                  <label htmlFor="bench-effort" className="bench-sheet__section-title">{t("decode.reasoningEffort")}</label>
                  <p className="bench-sheet__hint">{thinking ? t("decode.reasoningEffortHint") : t("decode.reasoningEffortOff")}</p>
                </div>
                <select
                  id="bench-effort"
                  className="bench-select"
                  aria-label={t("decode.reasoningEffort")}
                  value={thinking ? reasoningEffort : ""}
                  disabled={!thinking || isRunning || starting}
                  onChange={(e) => setReasoningEffort(e.target.value as "" | "low" | "medium" | "high" | "xhigh")}
                >
                  {thinking ? (
                    <>
                      <option value="">{t("campaign.effort.default")}</option>
                      <option value="low">{t("campaign.effort.low")}</option>
                      <option value="medium">{t("campaign.effort.medium")}</option>
                      <option value="high">{t("campaign.effort.high")}</option>
                      <option value="xhigh">{t("campaign.effort.xhigh")}</option>
                    </>
                  ) : (
                    <option value="">{t("decode.effortZero")}</option>
                  )}
                </select>
              </div>

              <div className="bench-field">
                <div className="bench-field__head">
                  <label htmlFor="bench-temperature" className="bench-sheet__section-title">
                    {t("decode.temperature")}
                  </label>
                  <p className="bench-sheet__hint">
                    {t("decode.temperatureHint")}
                  </p>
                </div>
                <input
                  id="bench-temperature"
                  type="text"
                  inputMode="decimal"
                  className="bench-input"
                  size={6}
                  disabled={isRunning || starting}
                  value={temperatureDraft}
                  onChange={(e) => {
                    const raw = e.target.value;
                    if (raw === "" || /^\d*\.?\d{0,2}$/.test(raw)) setTemperatureDraft(raw);
                  }}
                />
              </div>

              <div className="bench-field">
                <div className="bench-field__head">
                  <h3 className="bench-sheet__section-title">{t("decode.concurrency")}</h3>
                  <p className="bench-sheet__hint">
                    {t("decode.concurrencyHint")}
                  </p>
                </div>
                <div className="bench-conc-grid">
                  {CONCURRENCY_OPTIONS.map((n) => {
                    const on = selected.includes(n);
                    return (
                      <button
                        key={n}
                        type="button"
                        disabled={isRunning || starting}
                        onClick={() => toggleConcurrency(n)}
                        className={`bench-conc-btn${on ? " is-on" : ""}`}
                      >
                        {n}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="bench-field">
                <div className="bench-field__head">
                  <label htmlFor="bench-start-context" className="bench-sheet__section-title">
                    {t("decode.startContext")}
                  </label>
                  <p className="bench-sheet__hint">
                    {t("decode.contextHint")}
                  </p>
                </div>
                  <div className="bench-conc-grid" role="group" aria-label={t("decode.startContextAria")}>
                  {CONTEXT_PRESETS.map((n) => {
                    const on = (parseContextDraft(contextDraft) ?? -1) === n;
                    return (
                      <button
                        key={n}
                        type="button"
                        disabled={isRunning || starting}
                        onClick={() => setContextDraft(n === 0 ? "" : String(n))}
                        className={`bench-conc-btn${on ? " is-on" : ""}`}
                      >
                        {n === 0 ? t("decode.empty") : formatContextSize(n)}
                      </button>
                    );
                  })}
                </div>
                <div className="bench-custom-size">
                  <input
                    id="bench-start-context"
                    type="text"
                    inputMode="text"
                    placeholder={t("dialog.customExample")}
                    disabled={isRunning || starting}
                    value={contextDraft}
                    onChange={(e) => {
                      const raw = e.target.value;
                      if (/^\d*k?$/i.test(raw)) setContextDraft(raw);
                    }}
                    className="bench-input"
                    size={14}
                  />
                </div>
              </div>

              <div className="bench-field">
                <div className="bench-field__head">
                  <label htmlFor="bench-max-tokens" className="bench-sheet__section-title">
                    {t("decode.maxTokens")}
                  </label>
                  <p className="bench-sheet__hint">
                    {promptTypes.includes("structured") ? t("decode.maxStructuredHint") : t("decode.maxHint")}
                  </p>
                </div>
                <input
                  id="bench-max-tokens"
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  disabled={isRunning || starting}
                  value={maxTokensDraft}
                  onChange={(e) => {
                    const raw = e.target.value;
                    if (raw === "" || /^\d+$/.test(raw)) setMaxTokensDraft(raw);
                  }}
                  className="bench-input"
                  size={6}
                />
              </div>
            </section>
          )}

    </>
  );
  const progressNode = (
    <>
          {job && job.status === "running" && (
            <section className="bench-sheet__section">
              <div className="bench-progress">
                <div className="bench-progress__row">
                  <span className="bench-progress__status">
                    {t("dialog.running")}
                    {job.progress.currentPromptType
                      ? ` · ${decodeBenchTypeLabel(job.progress.currentPromptType)}`
                      : ""}
                    {job.progress.currentConcurrency != null
                      ? ` · ×${job.progress.currentConcurrency}`
                      : ""}
                    {contextLabel(job.config?.contextTokens)}
                  </span>
                  <span className="bench-progress__meta">
                    {job.progress.completedLevels}/{job.progress.totalLevels}
                    {job.durationMs != null ? ` · ${formatDuration(job.durationMs)}` : ""}
                  </span>
                </div>
                <div className="bench-progress__track">
                  <div
                    className="bench-progress__fill"
                    style={{ width: `${Math.min(100, progressPct)}%` }}
                  />
                </div>
                {job.progress.message ? (
                  <p className="bench-sheet__hint">{job.progress.message}</p>
                ) : null}
              </div>
              <LiveTps tps={job.progress.liveTps ?? liveTps} active />
              {job.results.length > 0 && (
                <div className="bench-results">
                  <div className="bench-results__caption">{t("dialog.completedLevels")}</div>
                  <ResultGroups job={job} max={compareRows.length ? Math.max(maxAgg, ...compareRows.flatMap((r) => [r.primaryA ?? 0, r.primaryB ?? 0])) : maxAgg} compare={compareRows} />
                </div>
              )}
            </section>
          )}

    </>
  );
  const resultsNode = (
    <>
          {showResults && (
            <section className="bench-sheet__section">
              <div className="bench-status-row">
                <span
                  className={`bench-status-pill bench-status-pill--${job.status}`}
                >
                  {statusLabel(job.status)}
                </span>
                <span className="bench-status-meta">
                  {typeListLabel(job)} · {job.config.maxTokens} tok ·{" "}
                  {decodeBenchSamplingLabel(job.config)}
                  {benchEngineLabel(job.engine, profileEngine) ? ` · ${benchEngineLabel(job.engine, profileEngine)}` : ""}
                  {contextLabel(job.config.contextTokens)} ·{" "}
                  {job.config.concurrencies.join(", ")} conc
                  {job.durationMs != null ? ` · ${formatDuration(job.durationMs)}` : ""}
                </span>
              </div>

              {job.error && <p className="bench-sheet__error">{job.error}</p>}

              {compareCheck ? (
                <ThroughputCompare
                  reason={compareCheck.ok ? null : compareCheck.reason}
                  notes={compareCheck.notes}
                  rows={compareRows}
                  primaryLabel="Aggregate"
                  secondaryLabel="Stream"
                  thisLabel={job.config.modelId || "this run"}
                  otherLabel={compareJob?.config.modelId || "other run"}
                  onClear={() => setCompareId("")}
                />
              ) : null}

              {job.results.length > 0 && (
                <div className="bench-results bench-results--table">
                  <div className="bench-results__head" aria-hidden="true">
                    <span>{t("dialog.load")}</span>
                    <span className="bench-results__head-speeds bench-speeds--three">
                      <span>{t("dialog.stream")}</span>
                      <span>Sum</span>
                      <span>{t("dialog.aggregate")}</span>
                    </span>
                  </div>
                  <ResultGroups job={job} max={compareRows.length ? Math.max(maxAgg, ...compareRows.flatMap((r) => [r.primaryA ?? 0, r.primaryB ?? 0])) : maxAgg} compare={compareRows} />
                </div>
              )}

              {job.results.length > 0 && (
                <p className="bench-legend">
                  <strong>{t("dialog.stream")}</strong> — mean of each stream&apos;s own tok/s, from its first token to its last.{" "}
                  <strong>Sum</strong> — that mean times the streams that produced tokens. The rates added, not a claim
                  they ran at the same instant. <strong>{t("dialog.aggregate")}</strong> — every decode token from those streams
                  divided by one shared clock, from the earliest first token to the latest last token.{" "}
                  <strong>Overlap</strong> — aggregate ÷ sum. When overlap is clearly below 1 and time-to-first-token
                  is spread out, the streams did not overlap.
                </p>
              )}
            </section>
          )}
    </>
  );

  const copyButton =
    job && job.results.length > 0 ? (
      <BenchCopyButton
        text={buildShareText(job, resultModelId)}
        buildCard={() =>
          buildDecodeShareCard(job, {
            llmPort: benchPort,
            modelId: resultModelId,
            sparkName,
            engine: benchEngineLabel(job.engine, profileEngine) || profileEngine || engine,
            posture,
            remoteHost: remoteTarget?.host ?? null,
            labels: shareCardLabels,
          })
        }
        kind="decode"
        shareImage={shareImage}
        onError={setError}
      />
    ) : null;

  if (isPage) {
    return (
      <PageLayout
        config={
          <>
            {loadingLast && !job && <p className="bench-sheet__hint">{t("dialog.loadingLast")}</p>}
            {configNode}
          </>
        }
        runBar={
          isRunning ? (
            <button type="button" className="btn" onClick={() => void handleCancel()}>
              {t("dialog.cancelRun")}
            </button>
          ) : (
            <button
              type="button"
              className="btn btn--primary"
              onClick={() => void handleStart()}
              disabled={starting || providerBlocked || selected.length === 0 || promptTypes.length === 0}
            >
              {starting ? t("dialog.starting") : t("dialog.run")}
            </button>
          )
        }
      >
        {error && <p className="bench-sheet__error">{error}</p>}
        {isRunning && <PageCard title={t("dialog.progress")}>{progressNode}</PageCard>}
        {showResults && (
          <PageCard
            title={t("dialog.results")}
            tools={
              <>
                {copyButton}
                {job.results.length > 0 && (
                  <button
                    type="button"
                    className="btn btn--sm btn--ghost"
                    onClick={() => void handleClear()}
                    title={t("dialog.clearTitle")}
                  >
                    {t("dialog.clearHistory")}
                  </button>
                )}
              </>
            }
          >
            {resultsNode}
          </PageCard>
        )}
        {!job && !loadingLast && (
          <PageEmpty title={t("dialog.noRuns")}>
            Pick prompt types and concurrency levels, then run. Each type walks the selected levels. Each level
            opens that many parallel streams and reports stream, sum, and aggregate decode tok/s.
          </PageEmpty>
        )}
        {history.length > 0 && (
          <PageCard
            title={t("dialog.history", { count: visibleArchived(history, archivedDecode, (entry) => entry.benchId, showArchived).length })}
            tools={<ShowArchivedCheck checked={showArchived} onChange={setShowArchived} />}
          >
            {decodeBenchSamplingMixed(history.map((h) => h.config)) && (
              <p className="bench-sheet__hint" role="note">
                {t("decode.mixedHistory")}
              </p>
            )}
            <HistoryTable
              rows={history.map((entry) => decodeHistoryRow(entry, historyLabels, profileEngine))}
              activeId={job?.benchId ?? null}
              labelHeader="Run"
              onView={handleView}
              onCompare={showResults && job.results.length > 0 ? setCompareId : undefined}
              compareId={compareId}
              busy={isRunning || starting}
              archiveKind="decode"
              showArchived={showArchived}
            />
          </PageCard>
        )}
      </PageLayout>
    );
  }

  const dialog = (
    <div className={`bench-overlay${visible ? " is-open" : ""}`} role="presentation">
      {/* Scrim — click to close when not running */}
      <button
        type="button"
        className="bench-overlay__scrim"
        aria-label={t("dialog.closeDialog")}
        onClick={() => {
          if (!isRunning) onClose();
        }}
      />

      <div
        className="bench-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="bench-title"
      >
        <header className="bench-sheet__header">
          <div className="bench-sheet__header-text">
            <h2 id="bench-title" className="bench-sheet__title">
              {t("decode.title")}
            </h2>
            <p className="bench-sheet__subtitle">
              {provider
                ? (modelId || provider)
                : remoteTarget
                  ? formatLlmBaseUrl(remoteTarget)
                  : `Port ${llmPort}`}
              {resultModelId ? ` · ${resultModelId}` : ""}
            </p>
          </div>
          <BenchSwitcher active="decode" onSwitch={onSwitchBench} disabled={isRunning || starting} />
          <button
            type="button"
            className="bench-sheet__close"
            onClick={onClose}
            aria-label={t("dialog.close")}
          >
            <XIcon className="h-4 w-4" />
          </button>
        </header>

        <div className="bench-sheet__body">
          {loadingLast && !job && (
            <p className="bench-sheet__hint">{t("dialog.loadingLast")}</p>
          )}

          {configNode}

          {error && <p className="bench-sheet__error">{error}</p>}

          {progressNode}

          {resultsNode}
        </div>

        <footer className="bench-sheet__footer">
          {job?.status === "running" ? (
            <button type="button" className="bench-btn bench-btn--ghost" onClick={() => void handleCancel()}>
              {t("dialog.cancel")}
            </button>
          ) : job ? (
            <>
              {job.results.length > 0 && (
                <button
                  type="button"
                  className="bench-btn bench-btn--ghost"
                  onClick={() => void handleClear()}
                  title={t("dialog.clearTitle")}
                >
                  {t("dialog.clear")}
                </button>
              )}
              {job.results.length > 0 && (
                <BenchCopyButton
                  text={buildShareText(job, resultModelId)}
                  buildCard={() =>
                    buildDecodeShareCard(job, {
                      llmPort: benchPort,
                      modelId: resultModelId,
                      sparkName,
                      engine: benchEngineLabel(job.engine, profileEngine) || profileEngine || engine,
                      posture,
                      remoteHost: remoteTarget?.host ?? null,
                      labels: shareCardLabels,
                    })
                  }
                  kind="decode"
                  shareImage={shareImage}
                  onError={setError}
                />
              )}
              <button type="button" className="bench-btn bench-btn--ghost" onClick={onClose}>
                {t("dialog.done")}
              </button>
              <button type="button" className="bench-btn bench-btn--primary" onClick={handleNewRun}>
                {t("dialog.runAgain")}
              </button>
            </>
          ) : (
            <>
              <button type="button" className="bench-btn bench-btn--ghost" onClick={onClose}>
                {t("dialog.close")}
              </button>
              <button
                type="button"
                className="bench-btn bench-btn--primary"
                onClick={() => void handleStart()}
                disabled={starting || providerBlocked || selected.length === 0 || promptTypes.length === 0 || !modelSelectionValid}
              >
                {starting ? t("dialog.starting") : t("dialog.run")}
              </button>
            </>
          )}
        </footer>
      </div>
    </div>
  );

  return createPortal(dialog, document.body);
}
