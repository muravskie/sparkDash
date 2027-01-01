import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { SparkSnapshot } from "../../../api/types";
import {
  cancelRigMarkBench,
  clearRigMarkBenchHistory,
  getRigMarkBench,
  listRigMarkBench,
  startRigMarkBench,
} from "../../../api/client";
import type { RigMarkBenchJob, RigMarkEffort, RigMarkLane } from "../../../api/types";
import { BenchTargetFrame, type BenchTargetProps } from "./BenchTargetFrame";
import { HistoryTable, PageCard, PageEmpty, PageLayout, ShowArchivedCheck } from "./pageParts";
import { useBenchArchive, visibleArchived } from "./benchArchive";
import type { HistoryRow } from "./historyRows";
import { formatRigmarkRate, rigmarkCellIsReceipt, rigmarkLaneMedian, rigmarkModeLabel, rigmarkProtocolNumber, rigmarkReceiptCell } from "./rigmarkHistory";
import { formatDuration } from "../../../shared/formatDuration";
import {
  defaultRigmarkMaxTokens,
  parseRigmarkContextLength,
  rigmarkMaxTokenChoices,
} from "../../../shared/rigmarkLimits.js";

const LANES: RigMarkLane[] = ["code", "prose", "structured"];
const TEMPERATURES = [0, 0.2, 0.7, 1] as const;
const EFFORTS: RigMarkEffort[] = ["", "low", "medium", "high", "xhigh"];

function toggleValue<T>(list: T[], value: T): T[] {
  return list.includes(value) ? list.filter((item) => item !== value) : [...list, value];
}

function laneLabel(lane: RigMarkLane, t: (key: string) => string) {
  if (lane === "code") return t("rigmark.lane.code");
  if (lane === "prose") return t("rigmark.lane.prose");
  return t("rigmark.lane.structured");
}

function effortLabel(effort: RigMarkEffort, t: (key: string) => string) {
  if (effort === "low") return t("campaign.effort.low");
  if (effort === "medium") return t("campaign.effort.medium");
  if (effort === "high") return t("campaign.effort.high");
  if (effort === "xhigh") return t("campaign.effort.xhigh");
  return t("campaign.effort.default");
}

function cellLabel(
  cell: { thinking: boolean; effort: RigMarkEffort; temperature: number; receipt?: boolean; protocol5?: boolean },
  protocol: string,
  t: (key: string, options?: Record<string, string | number>) => string
) {
  const effort = cell.thinking ? effortLabel(cell.effort, t) : t("decode.effortZero");
  return t("rigmark.cellLabel", {
    temperature: cell.temperature,
    thinking: cell.thinking ? t("rigmark.on") : t("rigmark.off"),
    effort,
    receipt: rigmarkCellIsReceipt(cell) ? protocol : t("rigmark.sweepCell"),
  });
}

function rateText(summary: { median: number | null; minimum: number | null; maximum: number | null } | undefined) {
  if (!summary || summary.median == null) return "—";
  return `${summary.median.toFixed(1)} (${summary.minimum?.toFixed(1)}–${summary.maximum?.toFixed(1)})`;
}

function flagIssue(job: RigMarkBenchJob) {
  return job.results.some((cell) =>
    cell.samples.some((sample) => sample.flagStatus === "fallback" || sample.flagStatus === "rejected")
  );
}

function protocolCellLabel(job: RigMarkBenchJob, t: (key: string) => string) {
  return rigmarkProtocolNumber(job) === 5 ? t("rigmark.protocol5Cell") : t("rigmark.protocol6Cell");
}

function historyRow(job: RigMarkBenchJob, t: (key: string, options?: Record<string, string | number>) => string): HistoryRow {
  const receipt = rigmarkReceiptCell(job);
  const code = formatRigmarkRate(rigmarkLaneMedian(receipt, "code"));
  const prose = formatRigmarkRate(rigmarkLaneMedian(receipt, "prose"));
  const structured = formatRigmarkRate(rigmarkLaneMedian(receipt, "structured"));
  const sweep = (job.config.cells ?? []).some((cell) => !rigmarkCellIsReceipt(cell)) || (job.config.cells?.length ?? 0) > 1;
  return {
    id: job.benchId,
    startedAt: job.startedAt,
    status: job.status,
    label: sweep
      ? t("rigmark.historySweep", { count: job.config.cells.length })
      : protocolCellLabel(job, t),
    model: job.config.modelId,
    headline: code,
    detail: flagIssue(job) ? t("rigmark.flagRejected") : "",
    mode: rigmarkModeLabel(job),
    code,
    prose,
    structured,
  };
}

function generationRequestCount(modelId: string | null | undefined) {
  const id = String(modelId || "").toLowerCase();
  if (id.includes("inkling-2-mini") || id.includes("qwen4-35b-a3b") || id.includes("nemochonk-nano-95b-a7b")) return 32;
  return 48;
}

function isProtocolReceiptSelection(
  lanes: RigMarkLane[],
  thinkings: boolean[],
  efforts: RigMarkEffort[],
  temperatures: number[],
  maxTokens: number
) {
  return (
    lanes.length === 3 &&
    thinkings.length === 1 &&
    thinkings[0] === true &&
    efforts.length === 1 &&
    efforts[0] === "low" &&
    temperatures.length === 1 &&
    temperatures[0] === 0 &&
    maxTokens === 8192
  );
}

function targetContextLength(target: BenchTargetProps) {
  return target.contextLength ?? parseRigmarkContextLength(target.providerModel?.context);
}

function RigMarkPanel(target: BenchTargetProps) {
  const { t } = useTranslation("benchmarks");
  const [lanes, setLanes] = useState<RigMarkLane[]>([...LANES]);
  const [thinkings, setThinkings] = useState<boolean[]>([true]);
  const [efforts, setEfforts] = useState<RigMarkEffort[]>(["low"]);
  const [temperatures, setTemperatures] = useState<number[]>([0]);
  const contextLength = targetContextLength(target);
  const maxTokenChoices = useMemo(() => rigmarkMaxTokenChoices(contextLength), [contextLength]);
  const [maxTokens, setMaxTokens] = useState(() => defaultRigmarkMaxTokens(contextLength));
  const [job, setJob] = useState<RigMarkBenchJob | null>(null);
  const [history, setHistory] = useState<RigMarkBenchJob[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const archived = useBenchArchive("rigmark");

  const effortCount = thinkings.includes(true) ? efforts.length : 0;
  const cellCount = temperatures.length * ((thinkings.includes(false) ? 1 : 0) + effortCount);
  const receiptSelection = isProtocolReceiptSelection(lanes, thinkings, efforts, temperatures, maxTokens);
  const generationRequests = receiptSelection
    ? generationRequestCount(target.providerModel?.id || target.modelId)
    : 0;
  const requestCount = cellCount * lanes.length * 5 + generationRequests;

  useEffect(() => {
    setMaxTokens((current) => (maxTokenChoices.includes(current) ? current : defaultRigmarkMaxTokens(contextLength)));
  }, [contextLength, maxTokenChoices]);

  const refresh = useCallback(async () => {
    const list = await listRigMarkBench(target.sparkId, target.remoteTarget ? undefined : target.llmPort);
    setHistory(list.history);
    setJob((current) => list.active ?? current ?? list.last);
  }, [target.sparkId, target.llmPort, target.remoteTarget]);

  useEffect(() => {
    setJob(null);
    setHistory([]);
    void refresh().catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
  }, [refresh]);

  useEffect(() => {
    if (!job || job.status !== "running") {
      if (pollRef.current) clearInterval(pollRef.current);
      pollRef.current = null;
      return;
    }
    pollRef.current = setInterval(() => {
      void getRigMarkBench(target.sparkId, job.benchId).then((next) => {
        setJob(next);
        if (next.status !== "running") void refresh();
      }).catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
    }, 1000);
    return () => {
      if (pollRef.current) clearInterval(pollRef.current);
    };
  }, [job, target.sparkId, refresh]);

  const running = job?.status === "running";
  const flagIssues = useMemo(
    () => job?.results.flatMap((cell) => cell.samples.filter((sample) => sample.flagStatus === "fallback" || sample.flagStatus === "rejected")) ?? [],
    [job]
  );
  const visibleHistory = visibleArchived(history, archived, (entry) => entry.benchId, showArchived);

  const start = async (trial?: string) => {
    setStarting(true);
    setError(null);
    try {
      const started = await startRigMarkBench(target.sparkId, {
        port: target.llmPort,
        modelId: target.providerModel?.id || target.modelId,
        lanes,
        thinkings,
        efforts: thinkings.includes(true) ? efforts : [],
        temperatures,
        maxTokens,
        ...(trial ? { trial } : {}),
        ...(target.provider
          ? { provider: target.provider }
          : target.remoteTarget
            ? { host: target.remoteTarget.host, tls: target.remoteTarget.tls }
            : {}),
      });
      setJob(started);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setStarting(false);
    }
  };

  return (
    <PageLayout
      collapsible
      config={
        <>
          <div className="bench-field">
            <div className="bench-field__head">
              <h3 className="bench-sheet__section-title">{t("rigmark.lanes")}</h3>
              <p className="bench-sheet__hint">{t("rigmark.lanesHint")}</p>
            </div>
            <div className="bench-type-grid" role="group" aria-label={t("rigmark.lanes")}>
              {LANES.map((lane) => (
                <button
                  key={lane}
                  type="button"
                  aria-pressed={lanes.includes(lane)}
                  disabled={running || starting}
                  onClick={() => setLanes((prev) => toggleValue(prev, lane))}
                  className={`bench-conc-btn${lanes.includes(lane) ? " is-on" : ""}`}
                >
                  {laneLabel(lane, t)}
                </button>
              ))}
            </div>
          </div>

          <div className="bench-field">
            <div className="bench-field__head">
              <h3 className="bench-sheet__section-title">{t("decode.thinking")}</h3>
              <p className="bench-sheet__hint">{t("rigmark.thinkingHint")}</p>
            </div>
            <div className="bench-type-grid" role="group" aria-label={t("decode.thinking")}>
              {([true, false] as const).map((on) => (
                <button
                  key={String(on)}
                  type="button"
                  aria-pressed={thinkings.includes(on)}
                  disabled={running || starting}
                  onClick={() => setThinkings((prev) => toggleValue(prev, on))}
                  className={`bench-conc-btn${thinkings.includes(on) ? " is-on" : ""}`}
                >
                  {on ? t("decode.withThinking") : t("decode.withoutThinking")}
                </button>
              ))}
            </div>
          </div>

          <div className="bench-field">
            <div className="bench-field__head">
              <h3 className="bench-sheet__section-title">{t("decode.reasoningEffort")}</h3>
              <p className="bench-sheet__hint">{thinkings.includes(true) ? t("rigmark.effortHint") : t("decode.reasoningEffortOff")}</p>
            </div>
            <div className="bench-type-grid" role="group" aria-label={t("decode.reasoningEffort")}>
              {EFFORTS.map((effort) => (
                <button
                  key={effort || "default"}
                  type="button"
                  aria-pressed={efforts.includes(effort)}
                  disabled={running || starting || !thinkings.includes(true)}
                  onClick={() => setEfforts((prev) => toggleValue(prev, effort))}
                  className={`bench-conc-btn${efforts.includes(effort) ? " is-on" : ""}`}
                >
                  {effortLabel(effort, t)}
                </button>
              ))}
            </div>
          </div>

          <div className="bench-field">
            <div className="bench-field__head">
              <h3 className="bench-sheet__section-title">{t("decode.temperature")}</h3>
              <p className="bench-sheet__hint">{t("rigmark.temperatureHint")}</p>
            </div>
            <div className="bench-type-grid" role="group" aria-label={t("decode.temperature")}>
              {TEMPERATURES.map((temp) => (
                <button
                  key={temp}
                  type="button"
                  aria-pressed={temperatures.includes(temp)}
                  disabled={running || starting}
                  onClick={() => setTemperatures((prev) => toggleValue(prev, temp))}
                  className={`bench-conc-btn${temperatures.includes(temp) ? " is-on" : ""}`}
                >
                  {temp}
                </button>
              ))}
            </div>
          </div>

          <div className="bench-field">
            <div className="bench-field__head">
              <label htmlFor="rigmark-max-tokens" className="bench-sheet__section-title">{t("rigmark.maxTokens")}</label>
              <p className="bench-sheet__hint">{t("rigmark.maxTokensHint")}</p>
            </div>
            <select
              id="rigmark-max-tokens"
              className="bench-select"
              aria-label={t("rigmark.maxTokens")}
              value={maxTokens}
              disabled={running || starting}
              onChange={(event) => setMaxTokens(Number(event.target.value))}
            >
              {maxTokenChoices.map((choice) => (
                <option key={choice} value={choice}>{choice.toLocaleString()}</option>
              ))}
            </select>
          </div>

          <p className="bench-sheet__hint">
            {receiptSelection ? t("rigmark.protocol6Selection") : t("rigmark.sweepSelection")}
          </p>
          <p className="bench-sheet__hint">
            {t("rigmark.sweepEstimate", { cells: cellCount, requests: requestCount, tokens: requestCount * maxTokens })}
          </p>
          {error && <p className="bench-sheet__error">{error}</p>}
        </>
      }
      runBar={
        <>
          <button
            type="button"
            className="btn btn--primary"
            disabled={starting || running || lanes.length === 0 || thinkings.length === 0 || temperatures.length === 0 || (thinkings.includes(true) && efforts.length === 0)}
            onClick={() => void start()}
          >
            {t("rigmark.run")}
          </button>
          {running && job && (
            <button type="button" className="btn btn--ghost" onClick={() => void cancelRigMarkBench(target.sparkId, job.benchId).then(setJob)}>
              {t("rigmark.cancel")}
            </button>
          )}
          {job?.config.trial && job.status !== "running" && (
            <button type="button" className="btn btn--ghost" disabled={starting} onClick={() => void start(job.config.trial)}>
              {t("rigmark.replayTrial")}
            </button>
          )}
        </>
      }
    >
      {running && job && (
        <PageCard title={t("dialog.progress")}>
          <p>{job.progress.message}</p>
          <p className="bench-sheet__hint">
            {job.progress.completedSamples}/{job.progress.totalSamples}
            {job.progress.liveTps != null ? ` · ${job.progress.liveTps.toFixed(1)} tok/s` : ""}
            {` · ${formatDuration(job.durationMs)}`}
          </p>
        </PageCard>
      )}

      {job && job.results.length > 0 && (
        <PageCard title={t("dialog.results")}>
          <p className="bench-sheet__hint">
            {protocolCellLabel(job, t)} · {t("rigmark.trial")}: {job.config.trial} · {t("rigmark.seed", { seed: job.config.seed })} · {t("rigmark.cap", { tokens: job.config.maxTokens })}
          </p>
          {flagIssues.length > 0 && (
            <p className="bench-sheet__error" role="status">
              {t("rigmark.flagsRejected", { count: flagIssues.length })}
              {flagIssues[0]?.flagRejections[0]?.error ? ` ${flagIssues[0].flagRejections[0].error}` : ""}
            </p>
          )}
          {job.results.map((cell) => (
            <div key={`${cell.thinking}-${cell.effort}-${cell.temperature}`} className="bench-field">
              <h3 className="bench-sheet__section-title">{cellLabel(cell, protocolCellLabel(job, t), t)}</h3>
              <table className="bp-table">
                <thead>
                  <tr>
                    <th>{t("rigmark.lanes")}</th>
                    <th>{t("rigmark.medianRange")}</th>
                    <th>{t("rigmark.lastOutput")}</th>
                    <th>{t("rigmark.gates")}</th>
                  </tr>
                </thead>
                <tbody>
                  {LANES.filter((lane) => cell.lanes[lane]).map((lane) => {
                    const summary = cell.lanes[lane]!;
                    return (
                      <tr key={lane}>
                        <td>{laneLabel(lane, t)}</td>
                        <td>{rateText(summary.decodeTps)}</td>
                        <td>{summary.timeToLastOutputSeconds.median != null ? `${summary.timeToLastOutputSeconds.median.toFixed(1)} s` : "—"}</td>
                        <td>
                          {summary.gate.passed}/{summary.gate.total}
                          {summary.flagRejected ? ` · ${t("rigmark.flagRejected")}` : ""}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <details>
                <summary>{t("rigmark.samples")}</summary>
                <ul>
                  {cell.samples.map((sample) => (
                    <li key={`${sample.kind}-${sample.run}`}>
                      {laneLabel(sample.kind, t)} {sample.run}: {sample.decodeTps.toFixed(1)} tok/s · {sample.gate.valid ? t("rigmark.gatePass") : sample.gate.error || t("rigmark.gateFail")}
                      {sample.flagStatus !== "accepted" ? ` · ${t("rigmark.flagStatus", { status: sample.flagStatus, wiring: sample.wiring })}` : ""}
                      {sample.flagRejections[0] ? ` · ${sample.flagRejections[0].error}` : ""}
                    </li>
                  ))}
                </ul>
              </details>
            </div>
          ))}
          {job.generation && (
            <div className="bench-field">
              <h3 className="bench-sheet__section-title">{t("rigmark.generation")}</h3>
              <p className="bench-sheet__hint">
                {t("rigmark.generationProbe", { probe: job.generation.probe || "—" })}
                {job.generation.family ? ` · ${job.generation.family}` : ""}
              </p>
              {job.generation.error && <p className="bench-sheet__error">{job.generation.error}</p>}
              <table className="bp-table">
                <thead>
                  <tr>
                    <th>{t("rigmark.generationLoad")}</th>
                    <th>{t("rigmark.generationPairs")}</th>
                    <th>{t("rigmark.generationOverlap")}</th>
                  </tr>
                </thead>
                <tbody>
                  {(["1", "4"] as const).map((width) => {
                    const load = job.generation?.readiness?.[width];
                    return (
                      <tr key={width}>
                        <td>{width === "1" ? t("rigmark.generationSerial") : t("rigmark.generationFour")}</td>
                        <td>
                          {load ? `${load.paired}/${load.expected}` : "—"}
                          {load?.exact != null ? ` · ${t("rigmark.generationExact", { count: load.exact })}` : ""}
                        </td>
                        <td>{load ? (load.overlap ? t("rigmark.generationOverlapYes") : t("rigmark.generationOverlapNo")) : "—"}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {job.telemetry?.peakSmClockMHz != null && (
                <p className="bench-sheet__hint">{t("rigmark.telemetryPeak", { mhz: job.telemetry.peakSmClockMHz })}</p>
              )}
            </div>
          )}
        </PageCard>
      )}

      {!job && (
        <PageEmpty title={t("dialog.noRuns")}>{t("rigmark.emptyBody")}</PageEmpty>
      )}

      {history.length > 0 && (
        <PageCard
          title={t("dialog.history", { count: visibleHistory.length })}
          tools={<ShowArchivedCheck checked={showArchived} onChange={setShowArchived} />}
        >
          <HistoryTable
            rows={history.map((entry) => historyRow(entry, t))}
            activeId={job?.benchId ?? null}
            labelHeader={t("rigmark.receipt")}
            modeHeader={t("rigmark.mode")}
            codeHeader={t("rigmark.lane.code")}
            proseHeader={t("rigmark.lane.prose")}
            structuredHeader={t("rigmark.lane.structured")}
            archiveKind="rigmark"
            busy={running || starting}
            showArchived={showArchived}
            onView={(id) => {
              const found = history.find((entry) => entry.benchId === id);
              if (found) setJob(found);
            }}
          />
          <button
            type="button"
            className="btn btn--sm btn--ghost"
            disabled={running}
            onClick={() => void clearRigMarkBenchHistory(target.sparkId, target.llmPort).then(() => refresh())}
          >
            {t("dialog.clearHistory")}
          </button>
        </PageCard>
      )}
    </PageLayout>
  );
}

export function RigMarkBenchPage({ spark, benchShareImage = false }: { spark: SparkSnapshot | null; benchShareImage?: boolean }) {
  return (
    <BenchTargetFrame spark={spark} benchShareImage={benchShareImage} remoteForm="provider">
      {(target) => <RigMarkPanel {...target} />}
    </BenchTargetFrame>
  );
}
