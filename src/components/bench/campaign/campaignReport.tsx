import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { fetchToolEvalResult, fetchToolEvalRun, getDecodeBench, getPrefillBench, getQualityBench } from "../../../api/client";
import type { DecodeBenchJob, DecodeBenchLevelResult, PrefillBenchJob, PrefillBenchSizeResult, QualityBenchJob, QualityCategory, QualityCategorySummary, ToolEvalRun } from "../../../api/types";
import { formatContextSize } from "../../../shared/prefillBench.js";
import { formatTokensCompact } from "../../../shared/tokenFormat.js";
import { QUALITY_CATEGORIES, QUALITY_CATEGORY_LABELS } from "../../../shared/qualityBench.js";
import { normalizeToolResult, type NormToolResult } from "../tooleval/normalize";
import { CAMPAIGN_PROMPT_TYPES, campaignEngine, campaignSectionOpen, campaignTitle, campaignTokensFromJobs, campaignWhen, categoryScorePct, clipChars, decodeCodeAtOne, decodeJsonAtOne, decodeProseAtOne, formatSectionDuration, normalizeCampaignLabel, prefillAt1k, rankColumn, reasoningEffortLabel, rememberCampaignSection, type CampaignRun, type CampaignStage, type CampaignView, type RankMark } from "./campaign";
import { setBenchArchived, useBenchArchive } from "../sparkdash/benchArchive";
import { campaignById, upsertCampaign } from "./campaignStore";

interface LoadedJobs {
  decode: DecodeBenchJob | null;
  prefill: PrefillBenchJob | null;
  quality: QualityBenchJob | null;
  tool: ToolEvalRun | null;
  toolDetail: NormToolResult | null;
}

function useCampaignJobs(run: CampaignRun | null): { jobs: LoadedJobs | null; error: string | null; ready: boolean } {
  const [jobs, setJobs] = useState<LoadedJobs | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const decodeId = run?.jobs.decode ?? "";
  const prefillId = run?.jobs.prefill ?? "";
  const qualityId = run?.jobs.quality ?? "";
  const toolId = run?.jobs.toolEval ?? "";
  const sparkId = run?.sparkId ?? "";

  useEffect(() => {
    if (!run) {
      setJobs(null);
      setReady(true);
      return;
    }
    let stop = false;
    setReady(false);
    setError(null);
    (async () => {
      const [decode, prefill, quality, toolWrap] = await Promise.all([
        decodeId ? getDecodeBench(sparkId, decodeId).catch(() => null) : Promise.resolve(null),
        prefillId ? getPrefillBench(sparkId, prefillId).catch(() => null) : Promise.resolve(null),
        qualityId ? getQualityBench(sparkId, qualityId).catch(() => null) : Promise.resolve(null),
        toolId ? fetchToolEvalRun(sparkId, toolId).then((got) => got.run).catch(() => null) : Promise.resolve(null),
      ]);
      let toolDetail: NormToolResult | null = null;
      if (toolId) {
        try {
          const got = await fetchToolEvalResult(sparkId, toolId);
          toolDetail = normalizeToolResult(got.result);
        } catch {
          toolDetail = null;
        }
      }
      if (!stop) {
        const loaded = { decode, prefill, quality, tool: toolWrap, toolDetail };
        setJobs(loaded);
        setReady(true);
        if (run) backfillCampaignHeadlines(run, loaded);
      }
    })().catch((err: unknown) => {
      if (!stop) {
        setError(err instanceof Error ? err.message : "load");
        setReady(true);
      }
    });
    return () => { stop = true; };
  }, [run, sparkId, decodeId, prefillId, qualityId, toolId]);

  return { jobs, error, ready };
}

function num(value: number | null | undefined): string {
  return value == null || !Number.isFinite(value) ? "—" : value.toFixed(1);
}

function tokensInOut(tokensIn: number | null | undefined, tokensOut: number | null | undefined): string {
  if (tokensIn == null && tokensOut == null) return "—";
  const side = (value: number | null | undefined) => (value == null || !Number.isFinite(value) ? "—" : formatTokensCompact(value));
  return `${side(tokensIn)} / ${side(tokensOut)}`;
}

function jobsReadyForTokens(run: CampaignRun, jobs: LoadedJobs | null | undefined): jobs is LoadedJobs {
  if (!jobs) return false;
  if (run.jobs.decode && !jobs.decode) return false;
  if (run.jobs.prefill && !jobs.prefill) return false;
  if (run.jobs.quality && !jobs.quality) return false;
  if (run.jobs.toolEval && !jobs.toolDetail && !jobs.tool) return false;
  return true;
}

function rosterTokens(run: CampaignRun, jobs: LoadedJobs | null | undefined): { tokensIn: number | null; tokensOut: number | null } {
  const storedIn = run.headlines.tokensIn;
  const storedOut = run.headlines.tokensOut;
  if (typeof storedIn === "number" && Number.isFinite(storedIn) && typeof storedOut === "number" && Number.isFinite(storedOut)) {
    return { tokensIn: storedIn, tokensOut: storedOut };
  }
  if (!jobsReadyForTokens(run, jobs)) return { tokensIn: storedIn ?? null, tokensOut: storedOut ?? null };
  return campaignTokensFromJobs(jobs);
}

function backfillCampaignHeadlines(run: CampaignRun, jobs: LoadedJobs) {
  const current = campaignById(run.id) ?? run;
  const engine = campaignEngine(current.engine, jobs.quality?.engine?.record);
  const tokens = jobsReadyForTokens(current, jobs) ? campaignTokensFromJobs(jobs) : { tokensIn: null, tokensOut: null };
  const nextEngine = engine && engine !== current.engine ? engine : current.engine;
  const tokensChanged = tokens.tokensIn != null && tokens.tokensOut != null
    && (current.headlines.tokensIn !== tokens.tokensIn || current.headlines.tokensOut !== tokens.tokensOut);
  if (nextEngine === current.engine && !tokensChanged) return;
  upsertCampaign({
    ...current,
    engine: nextEngine,
    headlines: tokensChanged
      ? { ...current.headlines, tokensIn: tokens.tokensIn, tokensOut: tokens.tokensOut }
      : current.headlines,
  });
}

function delta(a: number | null | undefined, b: number | null | undefined): string {
  if (a == null || b == null || !Number.isFinite(a) || !Number.isFinite(b)) return "—";
  const d = b - a;
  return `${d > 0 ? "+" : ""}${d.toFixed(1)}`;
}

function wallMs(start?: number | null, end?: number | null, fallback?: number | null): number | null {
  if (typeof start === "number" && typeof end === "number" && end >= start) return end - start;
  if (typeof fallback === "number" && Number.isFinite(fallback) && fallback >= 0) return fallback;
  return null;
}

type StageKey = "decode" | "prefill" | "quality" | "tool";

function stageMs(jobs: LoadedJobs): Record<StageKey, number | null> {
  return {
    decode: wallMs(jobs.decode?.startedAt, jobs.decode?.completedAt, jobs.decode?.durationMs),
    prefill: wallMs(jobs.prefill?.startedAt, jobs.prefill?.completedAt, jobs.prefill?.durationMs),
    quality: wallMs(jobs.quality?.startedAt, jobs.quality?.completedAt, jobs.quality?.durationMs),
    tool: wallMs(jobs.tool?.startedAt, jobs.tool?.finishedAt),
  };
}

function sumKnown(values: Array<number | null>): number | null {
  if (values.every((value) => value == null)) return null;
  return values.reduce<number>((sum, value) => sum + (value ?? 0), 0);
}

function signedDuration(a: number | null, b: number | null): string {
  if (a == null || b == null) return "—";
  const diff = b - a;
  const text = formatSectionDuration(Math.abs(diff));
  if (diff > 0) return `+${text}`;
  if (diff < 0) return `−${text}`;
  return text;
}

const STAGE_KEYS: readonly StageKey[] = ["decode", "prefill", "quality", "tool"];

function stageLabel(t: (key: string) => string, key: StageKey): string {
  if (key === "decode") return t("campaign.stage.decode");
  if (key === "prefill") return t("campaign.stage.prefill");
  if (key === "quality") return t("campaign.stage.quality");
  return t("campaign.stage.tool-eval");
}

function BenchSection({ sectionId, label, times, hint, children }: { sectionId: string; label: string; times: string[]; hint?: string; children?: ReactNode }) {
  const [open, setOpen] = useState(() => campaignSectionOpen(sectionId));
  return (
    <details className="campaign-section" open={open} onToggle={(event) => {
      const next = (event.currentTarget as HTMLDetailsElement).open;
      setOpen(next);
      rememberCampaignSection(sectionId, next);
    }}>
      <summary className="campaign-section__summary">
        <span className="bench-sheet__section-title">{label}</span>
        {times.map((time, index) => <span key={index} className="bp-section-time">{time}</span>)}
      </summary>
      {hint ? <p className="bench-sheet__hint">{hint}</p> : null}
      {children}
    </details>
  );
}

function StageTimeTable({ a, b }: { a: LoadedJobs; b?: LoadedJobs }) {
  const { t } = useTranslation("benchmarks");
  const left = stageMs(a);
  const right = b ? stageMs(b) : null;
  const leftTotal = sumKnown(STAGE_KEYS.map((key) => left[key]));
  const rightTotal = right ? sumKnown(STAGE_KEYS.map((key) => right[key])) : null;
  return (
    <div className="bp-table-wrap"><table className="bp-table bp-table--fit">
      <thead>
        <tr>
          <th></th>
          <th className="bp-num">{right ? t("campaign.sideA") : t("campaign.sectionTime")}</th>
          {right ? <th className="bp-num">{t("campaign.sideB")}</th> : null}
          {right ? <th className="bp-num">{t("campaign.delta")}</th> : null}
        </tr>
      </thead>
      <tbody>
        {STAGE_KEYS.map((key) => (
          <tr key={key}>
            <td>{stageLabel(t, key)}</td>
            <td className="bp-num">{formatSectionDuration(left[key])}</td>
            {right ? <td className="bp-num">{formatSectionDuration(right[key])}</td> : null}
            {right ? <td className="bp-num">{signedDuration(left[key], right[key])}</td> : null}
          </tr>
        ))}
        <tr>
          <td>{t("campaign.total")}</td>
          <td className="bp-num">{formatSectionDuration(leftTotal)}</td>
          {right ? <td className="bp-num">{formatSectionDuration(rightTotal)}</td> : null}
          {right ? <td className="bp-num">{signedDuration(leftTotal, rightTotal)}</td> : null}
        </tr>
      </tbody>
    </table></div>
  );
}

function meanAtOne(job: DecodeBenchJob | null): number | null {
  const rows = (job?.results ?? []).filter((row) => row.concurrency === 1 && !row.error && Number.isFinite(row.aggregateDecodeTps));
  if (!rows.length) return null;
  return rows.reduce((sum, row) => sum + row.aggregateDecodeTps, 0) / rows.length;
}

function peakDecode(job: DecodeBenchJob | null): { label: string; value: number } | null {
  let best: { label: string; value: number } | null = null;
  for (const row of job?.results ?? []) {
    if (row.error || !Number.isFinite(row.aggregateDecodeTps)) continue;
    if (!best || row.aggregateDecodeTps > best.value) {
      best = { label: `${row.promptType ?? "decode"} ×${row.concurrency}`, value: row.aggregateDecodeTps };
    }
  }
  return best;
}

function prefillAt(job: PrefillBenchJob | null, tokens: number): number | null {
  const row = (job?.results ?? []).find((item) => item.targetTokens === tokens && !item.error);
  return row && Number.isFinite(row.prefillTps) ? row.prefillTps : null;
}

function largestPrefill(job: PrefillBenchJob | null): { tokens: number; tps: number } | null {
  let best: { tokens: number; tps: number } | null = null;
  for (const row of job?.results ?? []) {
    if (row.error || !Number.isFinite(row.prefillTps)) continue;
    if (!best || row.targetTokens > best.tokens) best = { tokens: row.targetTokens, tps: row.prefillTps };
  }
  return best;
}

export function CampaignReport({ run, view }: { run: CampaignRun; view: CampaignView }) {
  const { t } = useTranslation("benchmarks");
  const { jobs, error } = useCampaignJobs(run);
  return (
    <div>
      <SetupLine run={run} />
      {error ? <p>{t("campaign.contact", { message: error })}</p> : null}
      {!jobs ? <p>{t("campaign.loadingResults")}</p> : view === "headline" ? <Headline jobs={jobs} run={run} /> : <Detailed jobs={jobs} />}
    </div>
  );
}

export function CampaignCompare({ a, b, view }: { a: CampaignRun; b: CampaignRun; view: CampaignView }) {
  const { t } = useTranslation("benchmarks");
  const left = useCampaignJobs(a);
  const right = useCampaignJobs(b);
  if (!left.jobs || !right.jobs) return <p>{t("campaign.loadingResults")}</p>;
  if (view === "headline") return <HeadlineCompare a={left.jobs} b={right.jobs} runA={a} runB={b} />;
  return <DetailedCompare a={left.jobs} b={right.jobs} />;
}

function SetupLine({ run }: { run: CampaignRun }) {
  const { t } = useTranslation("benchmarks");
  const decode = run.config.decode;
  const quality = run.config.quality;
  const long = quality.longSizes?.length ? quality.longSizes.map((n) => formatContextSize(n)).join(", ") : "";
  const conc = decode.concurrencies.length ? `×${decode.concurrencies[0]}–×${decode.concurrencies[decode.concurrencies.length - 1]}` : "—";
  return (
    <p className="bench-sheet__hint">
      {decode.thinking ? t("campaign.thinkingOn") : t("campaign.thinkingOff")}
      {" · "}{reasoningEffortLabel(run.config.reasoningEffort, t)}
      {" · "}{t("campaign.temperature")} {decode.temperature}
      {" · "}{conc}
      {" · "}{decode.contextTokens ? formatContextSize(decode.contextTokens) : t("campaign.emptyContext")}
      {" · "}{t("campaign.stage.prefill")} {run.config.prefill.contextSizes.map((n) => formatContextSize(n)).join(", ")}
      {" · "}{t("campaign.stage.quality")} {qualityProfileLabel(t, quality.profile)}{long ? ` ${long}` : ""}
      {" · "}{toolLabel(t, run.config.toolEval.template)} ×{run.config.toolEval.concurrency ?? 1}
    </p>
  );
}

function Headline({ jobs, run, title }: { jobs: LoadedJobs; run: CampaignRun; title?: string }) {
  const { t } = useTranslation("benchmarks");
  const atOne = meanAtOne(jobs.decode) ?? run.headlines.decodeAgg;
  const peak = peakDecode(jobs.decode);
  const at16 = prefillAt(jobs.prefill, 16384);
  const largest = largestPrefill(jobs.prefill);
  const quality = jobs.quality?.results;
  const long = quality?.categories.long;
  const longSizes = jobs.quality?.config.longSizes ?? run.config.quality.longSizes ?? [];
  const tool = jobs.tool?.summary;
  return (
    <div>
      {title ? <h3 className="bench-sheet__section-title">{title}</h3> : null}
      <StageTimeTable a={jobs} />
      <div className="bp-table-wrap"><table className="bp-table bp-table--fit">
        <tbody>
          <tr><td>{t("campaign.decodeAtOne")}</td><td>{num(atOne)} {t("campaign.toks")}</td></tr>
          <tr><td>{t("campaign.decodePeak")}</td><td>{peak ? `${peak.label} · ${num(peak.value)} ${t("campaign.toks")}` : "—"}</td></tr>
          <tr><td>{t("campaign.prefillAt16k")}</td><td>{at16 == null ? "—" : `${num(at16)} ${t("campaign.toks")}`}</td></tr>
          <tr><td>{t("campaign.prefillLargest")}</td><td>{largest ? `${formatContextSize(largest.tokens)} · ${num(largest.tps)} ${t("campaign.toks")}` : num(run.headlines.prefillTps)}</td></tr>
          <tr><td>{t("campaign.qualityOverall")}</td><td>{num(quality?.overallPct ?? run.headlines.qualityPct)}%{quality?.overallCi ? ` (${num(quality.overallCi[0])}–${num(quality.overallCi[1])})` : ""}</td></tr>
          {quality?.hardSlicePct != null ? <tr><td>{t("campaign.qualityHardSlice")}</td><td>{num(quality.hardSlicePct)}%</td></tr> : null}
          <tr><td>{t("campaign.qualityLongKeys")}</td><td>{long?.keysPct == null ? "—" : `${num(long.keysPct)}% · ${longSizes.map((n) => formatContextSize(n)).join(", ") || "—"}`}</td></tr>
          <tr><td>{t("campaign.toolScore")}</td><td>{num(tool?.finalScore ?? run.headlines.toolScore)}{tool?.rating ? ` · ${tool.rating}` : ""}</td></tr>
          <tr><td>{t("campaign.toolDeploy")}</td><td>{num(tool?.deployability)} / {num(tool?.responsiveness)}</td></tr>
          <tr><td>{t("campaign.toolCounts")}</td><td>{tool?.counts ? `${tool.counts.pass} / ${tool.counts.partial} / ${tool.counts.fail}` : "—"}</td></tr>
        </tbody>
      </table></div>
    </div>
  );
}

function Detailed({ jobs }: { jobs: LoadedJobs }) {
  const { t } = useTranslation("benchmarks");
  const decode = [...(jobs.decode?.results ?? [])].sort((a, b) => (a.promptType ?? "").localeCompare(b.promptType ?? "") || a.concurrency - b.concurrency);
  const prefill = [...(jobs.prefill?.results ?? [])].sort((a, b) => a.targetTokens - b.targetTokens);
  const categories = Object.entries(jobs.quality?.results?.categories ?? {}) as Array<[QualityCategory, NonNullable<QualityBenchJob["results"]>["categories"][QualityCategory]]>;
  const times = stageMs(jobs);
  return (
    <div>
      <BenchSection sectionId="decode" label={t("campaign.stage.decode")} times={[formatSectionDuration(times.decode)]}>
        <div className="bp-table-wrap"><table className="bp-table bp-table--fit">
          <thead>
            <tr>
              <th>{t("campaign.colType")}</th>
              <th>{t("campaign.colConc")}</th>
              <th>{t("campaign.colAggregate")}</th>
              <th>{t("campaign.colStream")}</th>
              <th>{t("campaign.colTtft")}</th>
            </tr>
          </thead>
          <tbody>
            {decode.map((row) => (
              <tr key={`${row.promptType}-${row.concurrency}`}>
                <td>{promptLabel(t, row.promptType ?? "")}</td>
                <td>×{row.concurrency}</td>
                <td>{row.error ? row.error : num(row.aggregateDecodeTps)}</td>
                <td>{num(row.meanDecodeTps)}</td>
                <td>{num(row.meanTtftMs)}</td>
              </tr>
            ))}
          </tbody>
        </table></div>
      </BenchSection>
      <BenchSection sectionId="prefill" label={t("campaign.stage.prefill")} times={[formatSectionDuration(times.prefill)]}>
        <div className="bp-table-wrap"><table className="bp-table bp-table--fit">
          <thead>
            <tr><th>{t("campaign.colSize")}</th><th>{t("campaign.toks")}</th><th>{t("campaign.colTtft")}</th></tr>
          </thead>
          <tbody>
            {prefill.map((row) => (
              <tr key={row.targetTokens}>
                <td>{formatContextSize(row.targetTokens)}</td>
                <td>{row.error ? row.error : num(row.prefillTps)}</td>
                <td>{num(row.ttftMs)}</td>
              </tr>
            ))}
          </tbody>
        </table></div>
      </BenchSection>
      <BenchSection sectionId="quality" label={t("campaign.stage.quality")} times={[formatSectionDuration(times.quality)]}>
        <p className="bench-sheet__hint">
          {t("campaign.qualityLongKeys")} { (jobs.quality?.config.longSizes ?? []).map((n) => formatContextSize(n)).join(", ") || "—" }
        </p>
        <div className="bp-table-wrap"><table className="bp-table bp-table--fit">
          <thead>
            <tr><th>{t("campaign.colCategory")}</th><th>{t("campaign.colPct")}</th><th>{t("campaign.colPassed")}</th></tr>
          </thead>
          <tbody>
            {categories.map(([cat, summary]) => summary ? (
              <tr key={cat}>
                <td>{QUALITY_CATEGORY_LABELS[cat] ?? cat}</td>
                <td>{num(categoryScorePct(cat, summary))}{summary.ci ? ` (${num(summary.ci[0])}–${num(summary.ci[1])})` : ""}{summary.keysPct != null ? ` · ${num(summary.keysPct)}%` : ""}</td>
                <td>{summary.passed}/{summary.scored ?? summary.total}</td>
              </tr>
            ) : null)}
          </tbody>
        </table></div>
        {jobs.quality?.results?.hardSlicePct != null ? (
          <p className="bench-sheet__hint">{t("campaign.qualityHardSlice")} {num(jobs.quality.results.hardSlicePct)}%</p>
        ) : null}
      </BenchSection>
      <ToolDetail tool={jobs.tool} detail={jobs.toolDetail} time={formatSectionDuration(times.tool)} />
    </div>
  );
}

function ToolDetail({ tool, detail, time }: { tool: ToolEvalRun | null; detail: NormToolResult | null; time: string }) {
  const { t } = useTranslation("benchmarks");
  const summary = tool?.summary;
  const categories = detail?.categories ?? [];
  return (
    <BenchSection sectionId="tool-eval" label={t("campaign.stage.tool-eval")} times={[time]}>
      <p>
        {num(summary?.finalScore ?? detail?.score)}
        {summary?.rating || detail?.rating ? ` · ${summary?.rating || detail?.rating}` : ""}
        {" · "}{t("campaign.toolDeploy")} {num(summary?.deployability ?? detail?.deployability)}
        {" · "}{t("campaign.toolResponse")} {num(summary?.responsiveness ?? detail?.responsiveness)}
      </p>
      {categories.length ? (
        <div className="bp-table-wrap"><table className="bp-table bp-table--fit">
          <thead><tr><th>{t("campaign.colCategory")}</th><th>{t("campaign.colPct")}</th></tr></thead>
          <tbody>
            {categories.map((row) => (
              <tr key={row.id}>
                <td>{row.name || row.id}</td>
                <td>{num(row.percent)}</td>
              </tr>
            ))}
          </tbody>
        </table></div>
      ) : null}
    </BenchSection>
  );
}

function HeadlineCompare({ a, b, runA, runB }: { a: LoadedJobs; b: LoadedJobs; runA: CampaignRun; runB: CampaignRun }) {
  const { t } = useTranslation("benchmarks");
  const rows: Array<[string, number | null, number | null]> = [
    [t("campaign.decodeAtOne"), meanAtOne(a.decode) ?? runA.headlines.decodeAgg, meanAtOne(b.decode) ?? runB.headlines.decodeAgg],
    [t("campaign.prefillAt16k"), prefillAt(a.prefill, 16384), prefillAt(b.prefill, 16384)],
    [t("campaign.prefillLargest"), largestPrefill(a.prefill)?.tps ?? runA.headlines.prefillTps, largestPrefill(b.prefill)?.tps ?? runB.headlines.prefillTps],
    [t("campaign.qualityOverall"), a.quality?.results?.overallPct ?? runA.headlines.qualityPct, b.quality?.results?.overallPct ?? runB.headlines.qualityPct],
    [t("campaign.toolScore"), a.tool?.summary?.finalScore ?? runA.headlines.toolScore, b.tool?.summary?.finalScore ?? runB.headlines.toolScore],
  ];
  const hardA = a.quality?.results?.hardSlicePct ?? null;
  const hardB = b.quality?.results?.hardSlicePct ?? null;
  if (hardA != null || hardB != null) {
    rows.splice(4, 0, [t("campaign.qualityHardSlice"), hardA, hardB]);
  }
  return (
    <>
      <StageTimeTable a={a} b={b} />
      <div className="bp-table-wrap"><table className="bp-table bp-table--fit">
      <thead>
        <tr><th>{t("campaign.headlineCard")}</th><th className="bp-num">{t("campaign.sideA")}</th><th className="bp-num">{t("campaign.sideB")}</th><th className="bp-num">{t("campaign.delta")}</th></tr>
      </thead>
      <tbody>
        {rows.map(([label, left, right]) => (
          <tr key={label}><td>{label}</td><td className="bp-num">{num(left)}</td><td className="bp-num">{num(right)}</td><td className="bp-num">{delta(left, right)}</td></tr>
        ))}
      </tbody>
    </table></div>
    </>
  );
}

function DetailedCompare({ a, b }: { a: LoadedJobs; b: LoadedJobs }) {
  const { t } = useTranslation("benchmarks");
  const decodeKeys = new Map<string, { type: string; concurrency: number; left?: number; right?: number }>();
  const takeDecode = (job: DecodeBenchJob | null, side: "left" | "right") => {
    for (const row of job?.results ?? []) {
      const key = `${row.promptType ?? ""}:${row.concurrency}`;
      const slot = decodeKeys.get(key) ?? { type: row.promptType ?? "", concurrency: row.concurrency };
      if (!row.error && Number.isFinite(row.aggregateDecodeTps)) slot[side] = row.aggregateDecodeTps;
      decodeKeys.set(key, slot);
    }
  };
  takeDecode(a.decode, "left");
  takeDecode(b.decode, "right");
  const prefillKeys = new Map<number, { left?: number; right?: number }>();
  const takePrefill = (job: PrefillBenchJob | null, side: "left" | "right") => {
    for (const row of job?.results ?? []) {
      const slot = prefillKeys.get(row.targetTokens) ?? {};
      if (!row.error && Number.isFinite(row.prefillTps)) slot[side] = row.prefillTps;
      prefillKeys.set(row.targetTokens, slot);
    }
  };
  takePrefill(a.prefill, "left");
  takePrefill(b.prefill, "right");
  const qualityKeys = new Set<QualityCategory>([
    ...Object.keys(a.quality?.results?.categories ?? {}),
    ...Object.keys(b.quality?.results?.categories ?? {}),
  ] as QualityCategory[]);
  const leftTimes = stageMs(a);
  const rightTimes = stageMs(b);
  const pair = (key: StageKey) => [`${t("campaign.sideA")} ${formatSectionDuration(leftTimes[key])}`, `${t("campaign.sideB")} ${formatSectionDuration(rightTimes[key])}`];
  return (
    <div>
      <BenchSection sectionId="decode" label={t("campaign.stage.decode")} times={pair("decode")}>
        <div className="bp-table-wrap"><table className="bp-table bp-table--fit">
          <thead><tr><th>{t("campaign.colType")}</th><th className="bp-num">{t("campaign.colConc")}</th><th className="bp-num">{t("campaign.sideA")}</th><th className="bp-num">{t("campaign.sideB")}</th><th className="bp-num">{t("campaign.delta")}</th></tr></thead>
          <tbody>
            {[...decodeKeys.values()].sort((x, y) => x.type.localeCompare(y.type) || x.concurrency - y.concurrency).map((row) => (
              <tr key={`${row.type}-${row.concurrency}`}><td>{promptLabel(t, row.type)}</td><td className="bp-num">×{row.concurrency}</td><td className="bp-num">{num(row.left)}</td><td className="bp-num">{num(row.right)}</td><td className="bp-num">{delta(row.left, row.right)}</td></tr>
            ))}
          </tbody>
        </table></div>
      </BenchSection>
      <BenchSection sectionId="prefill" label={t("campaign.stage.prefill")} times={pair("prefill")}>
        <div className="bp-table-wrap"><table className="bp-table bp-table--fit">
          <thead><tr><th>{t("campaign.colSize")}</th><th className="bp-num">{t("campaign.sideA")}</th><th className="bp-num">{t("campaign.sideB")}</th><th className="bp-num">{t("campaign.delta")}</th></tr></thead>
          <tbody>
            {[...prefillKeys.entries()].sort((x, y) => x[0] - y[0]).map(([tokens, row]) => (
              <tr key={tokens}><td>{formatContextSize(tokens)}</td><td className="bp-num">{num(row.left)}</td><td className="bp-num">{num(row.right)}</td><td className="bp-num">{delta(row.left, row.right)}</td></tr>
            ))}
          </tbody>
        </table></div>
      </BenchSection>
      <BenchSection sectionId="quality" label={t("campaign.stage.quality")} times={pair("quality")}>
        <div className="bp-table-wrap"><table className="bp-table bp-table--fit">
          <thead><tr><th>{t("campaign.colCategory")}</th><th className="bp-num">{t("campaign.sideA")}</th><th className="bp-num">{t("campaign.sideB")}</th><th className="bp-num">{t("campaign.delta")}</th></tr></thead>
          <tbody>
            {[...qualityKeys].map((cat) => {
              const left = categoryScorePct(cat, a.quality?.results?.categories[cat]);
              const right = categoryScorePct(cat, b.quality?.results?.categories[cat]);
              return <tr key={cat}><td>{QUALITY_CATEGORY_LABELS[cat] ?? cat}</td><td className="bp-num">{num(left)}</td><td className="bp-num">{num(right)}</td><td className="bp-num">{delta(left, right)}</td></tr>;
            })}
          </tbody>
        </table></div>
      </BenchSection>
      <BenchSection sectionId="tool-eval" label={t("campaign.stage.tool-eval")} times={pair("tool")} />
    </div>
  );
}

function JobSlot({ run, onJobs }: { run: CampaignRun; onJobs: (id: string, jobs: LoadedJobs | null, ready: boolean) => void }) {
  const { jobs, ready } = useCampaignJobs(run);
  const onJobsRef = useRef(onJobs);
  onJobsRef.current = onJobs;
  useEffect(() => {
    onJobsRef.current(run.id, jobs, ready);
  }, [run.id, jobs, ready]);
  return null;
}

function rankName(mark: RankMark | null): string {
  return mark ? `campaign-rank campaign-rank--${mark}` : "";
}

function CampaignRoster({ runs, ordinals, focusId, onFocus, jobsById }: { runs: CampaignRun[]; ordinals: readonly number[]; focusId: string; onFocus: (id: string) => void; jobsById: Record<string, { jobs: LoadedJobs | null; ready: boolean }> }) {
  const { t } = useTranslation("benchmarks");
  const archived = useBenchArchive("campaign");
  const code = rankColumn(runs.map((run) => decodeCodeAtOne(run.headlines.decodeLevels)));
  const prose = rankColumn(runs.map((run) => decodeProseAtOne(run.headlines.decodeLevels)));
  const json = rankColumn(runs.map((run) => decodeJsonAtOne(run.headlines.decodeLevels)));
  const prefill = rankColumn(runs.map((run) => prefillAt1k(run.headlines.prefillRows)));
  const quality = rankColumn(runs.map((run) => run.headlines.qualityPct));
  const tool = rankColumn(runs.map((run) => run.headlines.toolScore));
  return (
    <div className="bp-table-wrap"><table className="bp-table campaign-roster">
      <thead>
        <tr>
          <th>#</th>
          <th>{t("campaign.colWhen")}</th>
          <th>{t("campaign.colModel")}</th>
          <th>{t("campaign.colEngine")}</th>
          <th className="bp-num">{t("campaign.colCode1")}</th>
          <th className="bp-num">{t("campaign.colProse1")}</th>
          <th className="bp-num">{t("campaign.colJson1")}</th>
          <th className="bp-num">{t("campaign.colPrefill1k")}</th>
          <th className="bp-num">{t("campaign.colQualityScore")}</th>
          <th className="bp-num">{t("campaign.colToolScore")}</th>
          <th>{t("campaign.colStatus")}</th>
          <th className="bp-num">{t("campaign.colTokens")}</th>
          <th className="bp-archive">{t("campaign.colArchive")}</th>
        </tr>
      </thead>
      <tbody>
        {runs.map((run, index) => {
          const model = run.profile || run.modelId || t("campaign.unknownModel");
          const label = normalizeCampaignLabel(run.label);
          const engine = run.engine?.trim() || "";
          const status = rosterStatus(t, run);
          const tokens = rosterTokens(run, jobsById[run.id]?.jobs);
          return (
            <tr key={run.id} className={run.id === focusId ? "is-active" : ""} onClick={() => onFocus(run.id)}>
              <td>{ordinals[index] ?? index + 1}</td>
              <td title={new Date(run.startedAt).toLocaleString()}>{campaignWhen(run.startedAt)}</td>
              <td title={label && label !== model ? `${label} · ${model}` : model}>{model}</td>
              <td className="campaign-engine" title={engine.length > 25 ? engine : undefined}>{engine ? clipChars(engine) : "—"}</td>
              <td className={`bp-num ${rankName(code[index])}`.trim()}>{num(decodeCodeAtOne(run.headlines.decodeLevels))}</td>
              <td className={`bp-num ${rankName(prose[index])}`.trim()}>{num(decodeProseAtOne(run.headlines.decodeLevels))}</td>
              <td className={`bp-num ${rankName(json[index])}`.trim()}>{num(decodeJsonAtOne(run.headlines.decodeLevels))}</td>
              <td className={`bp-num ${rankName(prefill[index])}`.trim()}>{num(prefillAt1k(run.headlines.prefillRows))}</td>
              <td className={`bp-num ${rankName(quality[index])}`.trim()}>{num(run.headlines.qualityPct)}</td>
              <td className={`bp-num ${rankName(tool[index])}`.trim()}>{num(run.headlines.toolScore)}</td>
              <td title={status.title}>{status.label}</td>
              <td className="bp-num">{tokensInOut(tokens.tokensIn, tokens.tokensOut)}</td>
              <td className="bp-archive" onClick={(event) => event.stopPropagation()}>
                <input
                  type="checkbox"
                  checked={archived.has(run.id)}
                  aria-label={t("campaign.archiveRun", { n: ordinals[index] ?? index + 1 })}
                  onChange={(event) => setBenchArchived("campaign", run.id, event.target.checked)}
                />
              </td>
            </tr>
          );
        })}
      </tbody>
    </table></div>
  );
}

function rosterStatus(t: (key: string, options?: Record<string, unknown>) => string, run: CampaignRun): { label: string; title?: string } {
  const status = run.status === "running" ? t("campaign.status.running")
    : run.status === "failed" ? t("campaign.status.failed")
    : run.status === "stopped" ? t("campaign.status.stopped")
    : t("campaign.status.completed");
  const stage = run.status === "running" && run.stage ? ` · ${rosterStage(t, run.stage)}` : "";
  return { label: `${status}${stage}`, title: run.error ? rosterError(t, run.error) : undefined };
}

function rosterStage(t: (key: string) => string, stage: CampaignStage): string {
  if (stage === "decode") return t("campaign.stage.decode");
  if (stage === "prefill") return t("campaign.stage.prefill");
  if (stage === "quality") return t("campaign.stage.quality");
  return t("campaign.stage.tool-eval");
}

function rosterError(t: (key: string, options?: Record<string, unknown>) => string, error: string): string {
  if (error === "busy:decode") return t("campaign.busy.decode");
  if (error === "busy:prefill") return t("campaign.busy.prefill");
  if (error === "busy:quality") return t("campaign.busy.quality");
  if (error === "busy:tool-eval") return t("campaign.busy.toolEval");
  if (error === "busy:install") return t("campaign.busy.install");
  if (error === "decode" || error === "prefill" || error === "quality" || error === "tool-eval") {
    return t("campaign.leftRunning", { stage: rosterStage(t, error) });
  }
  return t("campaign.contact", { message: error });
}

function MatrixCell({ primary, secondary, rank }: { primary: string; secondary?: string; rank?: RankMark | null }) {
  return (
    <span className="campaign-cell">
      <span className={rankName(rank ?? null)}>{primary}</span>
      {secondary ? <span className="campaign-cell__sub">{secondary}</span> : null}
    </span>
  );
}

function typeRank(type: string): number {
  const index = CAMPAIGN_PROMPT_TYPES.indexOf(type as (typeof CAMPAIGN_PROMPT_TYPES)[number]);
  return index < 0 ? CAMPAIGN_PROMPT_TYPES.length : index;
}

function categoryRank(cat: string): number {
  const index = (QUALITY_CATEGORIES as readonly string[]).indexOf(cat);
  return index < 0 ? QUALITY_CATEGORIES.length : index;
}

function decodeHit(job: DecodeBenchJob | null, type: string, concurrency: number): DecodeBenchLevelResult | undefined {
  return (job?.results ?? []).find((row) => (row.promptType ?? "") === type && row.concurrency === concurrency);
}

function prefillHit(job: PrefillBenchJob | null, tokens: number): PrefillBenchSizeResult | undefined {
  return (job?.results ?? []).find((row) => row.targetTokens === tokens);
}

function qualityText(cat: QualityCategory, summary: QualityCategorySummary | null | undefined): { primary: string; secondary: string } {
  if (!summary) return { primary: "—", secondary: "" };
  const pct = categoryScorePct(cat, summary);
  const ci = summary.ci ? ` (${num(summary.ci[0])}–${num(summary.ci[1])})` : "";
  const keys = summary.keysPct != null ? ` · ${num(summary.keysPct)}%` : "";
  return {
    primary: `${num(pct)}${ci}${keys}`,
    secondary: `${summary.passed}/${summary.scored ?? summary.total}`,
  };
}

export function CampaignMatrix({ runs, ordinals, focusId, onFocus }: { runs: CampaignRun[]; ordinals?: readonly number[]; focusId: string; onFocus: (id: string) => void }) {
  const { t } = useTranslation("benchmarks");
  const [loaded, setLoaded] = useState<Record<string, { jobs: LoadedJobs | null; ready: boolean }>>({});
  const onJobs = useCallback((id: string, jobs: LoadedJobs | null, ready: boolean) => {
    setLoaded((prev) => {
      const slot = prev[id];
      if (slot && slot.jobs === jobs && slot.ready === ready) return prev;
      return { ...prev, [id]: { jobs, ready } };
    });
  }, []);
  const columns = runs.map((run) => loaded[run.id]?.jobs ?? null);
  const pending = runs.some((run) => !loaded[run.id]?.ready);
  const times = columns.map((jobs) => (jobs ? stageMs(jobs) : null));

  const decodeKeys = new Map<string, { type: string; concurrency: number }>();
  for (const jobs of columns) {
    for (const row of jobs?.decode?.results ?? []) {
      const type = row.promptType ?? "";
      decodeKeys.set(`${type}:${row.concurrency}`, { type, concurrency: row.concurrency });
    }
  }
  const decodeRows = [...decodeKeys.values()].sort((a, b) => typeRank(a.type) - typeRank(b.type) || a.type.localeCompare(b.type) || a.concurrency - b.concurrency);

  const prefillTokens = new Set<number>();
  for (const jobs of columns) {
    for (const row of jobs?.prefill?.results ?? []) prefillTokens.add(row.targetTokens);
  }
  const prefillRows = [...prefillTokens].sort((a, b) => a - b);

  const qualityKeys = new Set<QualityCategory>();
  for (const jobs of columns) {
    for (const cat of Object.keys(jobs?.quality?.results?.categories ?? {}) as QualityCategory[]) qualityKeys.add(cat);
  }
  const qualityRows = [...qualityKeys].sort((a, b) => categoryRank(a) - categoryRank(b));

  const toolKeys = new Map<string, string>();
  for (const jobs of columns) {
    for (const row of jobs?.toolDetail?.categories ?? []) toolKeys.set(row.id, row.name || row.id);
  }
  const toolRows = [...toolKeys.entries()].sort((a, b) => a[1].localeCompare(b[1]));

  const decodeMarks = decodeRows.map((row) => rankColumn(columns.map((jobs) => {
    const hit = decodeHit(jobs?.decode ?? null, row.type, row.concurrency);
    return hit && !hit.error && Number.isFinite(hit.aggregateDecodeTps) ? hit.aggregateDecodeTps : null;
  })));
  const prefillMarks = prefillRows.map((tokens) => rankColumn(columns.map((jobs) => {
    const hit = prefillHit(jobs?.prefill ?? null, tokens);
    return hit && !hit.error && Number.isFinite(hit.prefillTps) ? hit.prefillTps : null;
  })));
  const qualityMarks = qualityRows.map((cat) => rankColumn(columns.map((jobs) => categoryScorePct(cat, jobs?.quality?.results?.categories[cat]))));
  const toolMarks = toolRows.map(([id]) => rankColumn(columns.map((jobs) => {
    const hit = (jobs?.toolDetail?.categories ?? []).find((row) => row.id === id);
    return hit && Number.isFinite(hit.percent ?? NaN) ? hit.percent : null;
  })));
  const toolScoreMarks = rankColumn(columns.map((jobs) => jobs?.tool?.summary?.finalScore ?? jobs?.toolDetail?.score ?? null));
  const toolDeployMarks = rankColumn(columns.map((jobs) => jobs?.tool?.summary?.deployability ?? jobs?.toolDetail?.deployability ?? null));
  const toolResponseMarks = rankColumn(columns.map((jobs) => jobs?.tool?.summary?.responsiveness ?? jobs?.toolDetail?.responsiveness ?? null));

  const numbers = ordinals ?? runs.map((_, index) => index + 1);
  const focusClass = (id: string) => (id === focusId ? " is-focus" : "");
  const timeRow = (key: StageKey) => {
    const marks = rankColumn(times.map((row) => row?.[key] ?? null), false);
    return (
      <tr>
        <td className="campaign-matrix__pin">{t("campaign.sectionTime")}</td>
        {runs.map((run, index) => (
          <td key={run.id} className={`bp-num${focusClass(run.id)}`}>
            <span className={rankName(marks[index])}>{formatSectionDuration(times[index]?.[key])}</span>
          </td>
        ))}
      </tr>
    );
  };

  return (
    <div>
      {runs.map((run) => <JobSlot key={run.id} run={run} onJobs={onJobs} />)}
      <CampaignRoster runs={runs} ordinals={numbers} focusId={focusId} onFocus={onFocus} jobsById={loaded} />
      <p className="bench-sheet__hint">{t("campaign.tableHint")}</p>
      {pending ? <p>{t("campaign.loadingResults")}</p> : null}
      <BenchSection sectionId="decode" label={t("campaign.stage.decode")} times={[]} hint={t("campaign.cellDecode")}>
        <MatrixTable runs={runs} ordinals={numbers} focusClass={focusClass} onFocus={onFocus} label={t("campaign.colType")}>
          {decodeRows.map((row, rowIndex) => (
            <tr key={`${row.type}-${row.concurrency}`}>
              <td className="campaign-matrix__pin">{promptLabel(t, row.type)} ×{row.concurrency}</td>
              {columns.map((jobs, index) => {
                const hit = decodeHit(jobs?.decode ?? null, row.type, row.concurrency);
                return (
                  <td key={runs[index].id} className={`bp-num${focusClass(runs[index].id)}`}>
                    {hit?.error ? hit.error : (
                      <MatrixCell rank={decodeMarks[rowIndex]?.[index]} primary={num(hit?.aggregateDecodeTps)} secondary={hit ? `${num(hit.meanDecodeTps)} · ${num(hit.meanTtftMs)}` : undefined} />
                    )}
                  </td>
                );
              })}
            </tr>
          ))}
          {timeRow("decode")}
        </MatrixTable>
      </BenchSection>
      <BenchSection sectionId="prefill" label={t("campaign.stage.prefill")} times={[]} hint={t("campaign.cellPrefill")}>
        <MatrixTable runs={runs} ordinals={numbers} focusClass={focusClass} onFocus={onFocus} label={t("campaign.colSize")}>
          {prefillRows.map((tokens, rowIndex) => (
            <tr key={tokens}>
              <td className="campaign-matrix__pin">{formatContextSize(tokens)}</td>
              {columns.map((jobs, index) => {
                const hit = prefillHit(jobs?.prefill ?? null, tokens);
                return (
                  <td key={runs[index].id} className={`bp-num${focusClass(runs[index].id)}`}>
                    {hit?.error ? hit.error : <MatrixCell rank={prefillMarks[rowIndex]?.[index]} primary={num(hit?.prefillTps)} secondary={hit ? num(hit.ttftMs) : undefined} />}
                  </td>
                );
              })}
            </tr>
          ))}
          {timeRow("prefill")}
        </MatrixTable>
      </BenchSection>
      <BenchSection sectionId="quality" label={t("campaign.stage.quality")} times={[]} hint={t("campaign.cellQuality")}>
        <MatrixTable runs={runs} ordinals={numbers} focusClass={focusClass} onFocus={onFocus} label={t("campaign.colCategory")}>
          {qualityRows.map((cat, rowIndex) => (
            <tr key={cat}>
              <td className="campaign-matrix__pin">{QUALITY_CATEGORY_LABELS[cat] ?? cat}</td>
              {columns.map((jobs, index) => {
                const text = qualityText(cat, jobs?.quality?.results?.categories[cat]);
                return (
                  <td key={runs[index].id} className={`bp-num${focusClass(runs[index].id)}`}>
                    <MatrixCell rank={qualityMarks[rowIndex]?.[index]} primary={text.primary} secondary={text.secondary || undefined} />
                  </td>
                );
              })}
            </tr>
          ))}
          {columns.some((jobs) => jobs?.quality?.results?.hardSlicePct != null) ? (
            <tr>
              <td className="campaign-matrix__pin">{t("campaign.qualityHardSlice")}</td>
              {columns.map((jobs, index) => (
                <td key={runs[index].id} className={`bp-num${focusClass(runs[index].id)}`}>
                  <MatrixCell primary={jobs?.quality?.results?.hardSlicePct != null ? `${num(jobs.quality.results.hardSlicePct)}%` : "—"} />
                </td>
              ))}
            </tr>
          ) : null}
          {timeRow("quality")}
        </MatrixTable>
      </BenchSection>
      <BenchSection sectionId="tool-eval" label={t("campaign.stage.tool-eval")} times={[]}>
        <MatrixTable runs={runs} ordinals={numbers} focusClass={focusClass} onFocus={onFocus} label={t("campaign.colCategory")}>
          <ToolSummaryRow label={t("campaign.toolScore")} runs={runs} columns={columns} focusClass={focusClass} marks={toolScoreMarks} pick={(tool, detail) => ({
            primary: num(tool?.summary?.finalScore ?? detail?.score),
            secondary: tool?.summary?.rating || detail?.rating || undefined,
          })} />
          <ToolSummaryRow label={t("campaign.toolDeploy")} runs={runs} columns={columns} focusClass={focusClass} marks={toolDeployMarks} pick={(tool, detail) => ({
            primary: num(tool?.summary?.deployability ?? detail?.deployability),
          })} />
          <ToolSummaryRow label={t("campaign.toolResponse")} runs={runs} columns={columns} focusClass={focusClass} marks={toolResponseMarks} pick={(tool, detail) => ({
            primary: num(tool?.summary?.responsiveness ?? detail?.responsiveness),
          })} />
          <ToolSummaryRow label={t("campaign.toolCounts")} runs={runs} columns={columns} focusClass={focusClass} pick={(tool, detail) => {
            const counts = tool?.summary?.counts ?? detail?.counts;
            return { primary: counts ? `${counts.pass} / ${counts.partial} / ${counts.fail}` : "—" };
          }} />
          {toolRows.map(([id, name], rowIndex) => (
            <tr key={id}>
              <td className="campaign-matrix__pin">{name}</td>
              {columns.map((jobs, index) => {
                const hit = (jobs?.toolDetail?.categories ?? []).find((row) => row.id === id);
                return (
                  <td key={runs[index].id} className={`bp-num${focusClass(runs[index].id)}`}>
                    <MatrixCell rank={toolMarks[rowIndex]?.[index]} primary={num(hit?.percent)} />
                  </td>
                );
              })}
            </tr>
          ))}
          {timeRow("tool")}
        </MatrixTable>
      </BenchSection>
    </div>
  );
}

function MatrixTable({ runs, ordinals, label, focusClass, onFocus, children }: {
  runs: CampaignRun[];
  ordinals: readonly number[];
  label: string;
  focusClass: (id: string) => string;
  onFocus: (id: string) => void;
  children: ReactNode;
}) {
  const { t } = useTranslation("benchmarks");
  return (
    <div className="bp-table-wrap campaign-matrix"><table className="bp-table">
      <thead>
        <tr>
          <th className="campaign-matrix__pin">{label}</th>
          {runs.map((run, index) => (
            <th key={run.id} className={`bp-num${focusClass(run.id)}`}>
              <button type="button" className="campaign-colhead" title={`${new Date(run.startedAt).toLocaleString()} · ${campaignTitle(run) || t("campaign.unknownModel")}`}
                onClick={() => onFocus(run.id)}>{ordinals[index] ?? index + 1}</button>
            </th>
          ))}
        </tr>
      </thead>
      <tbody>{children}</tbody>
    </table></div>
  );
}

function ToolSummaryRow({ label, runs, columns, focusClass, marks, pick }: {
  label: string;
  runs: CampaignRun[];
  columns: Array<LoadedJobs | null>;
  focusClass: (id: string) => string;
  marks?: Array<RankMark | null>;
  pick: (tool: ToolEvalRun | null, detail: NormToolResult | null) => { primary: string; secondary?: string };
}) {
  return (
    <tr>
      <td className="campaign-matrix__pin">{label}</td>
      {columns.map((jobs, index) => {
        const cell = pick(jobs?.tool ?? null, jobs?.toolDetail ?? null);
        return (
          <td key={runs[index].id} className={`bp-num${focusClass(runs[index].id)}`}>
            <MatrixCell rank={marks?.[index]} primary={cell.primary} secondary={cell.secondary} />
          </td>
        );
      })}
    </tr>
  );
}

function promptLabel(t: (key: string) => string, type: string): string {
  switch (type) {
    case "structured": return t("campaign.prompt.structured");
    case "prose": return t("campaign.prompt.prose");
    case "code": return t("campaign.prompt.code");
    case "json": return t("campaign.prompt.json");
    default: return type || "—";
  }
}

function toolLabel(t: (key: string) => string, template: CampaignRun["config"]["toolEval"]["template"]): string {
  switch (template) {
    case "short": return t("campaign.tool.short");
    case "regular": return t("campaign.tool.regular");
    case "regular-hard": return t("campaign.tool.regular-hard");
    case "hard": return t("campaign.tool.hard");
  }
}

function qualityProfileLabel(t: (key: string) => string, profile: CampaignRun["config"]["quality"]["profile"]): string {
  switch (profile) {
    case "full": return t("campaign.qualityFull");
    case "default": return t("campaign.qualityDefault");
    case "default-16k": return t("campaign.qualityLong");
    case "recorded": return t("campaign.qualityRecorded");
    case "sprint": return t("campaign.qualitySprint");
  }
}
