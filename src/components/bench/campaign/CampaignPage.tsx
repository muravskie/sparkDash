import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { SparkSnapshot } from "../../../api/types";
import { formatContextSize } from "../../../shared/prefillBench.js";
import { BenchTargetFrame, type BenchTargetProps } from "../sparkdash/BenchTargetFrame";
import { PageCard, PageEmpty, PageLayout, ShowArchivedCheck } from "../sparkdash/pageParts";
import { useBenchArchive, visibleArchived } from "../sparkdash/benchArchive";
import {
  CAMPAIGN_CONCURRENCIES,
  CAMPAIGN_DECODE_CONTEXTS,
  CAMPAIGN_LONG_SIZES,
  CAMPAIGN_PREFILL_SIZES,
  CAMPAIGN_PROMPT_TYPES,
  CAMPAIGN_STAGES,
  asCustom,
  campaignDefaultLongSizes,
  campaignDiffs,
  campaignEngine,
  campaignHasStage,
  campaignLongRecallOn,
  campaignOrder,
  campaignPartOn,
  campaignStageOn,
  campaignTitle,
  campaignsComparable,
  createCampaign,
  engineLabel,
  profileForEngine,
  registryProfile,
  campaignSectionOpen,
  fullSweepConfig,
  sprintConfig,
  toolEvalConcurrency,
  CAMPAIGN_TOOL_CONCURRENCY_MAX,
  reasoningEffortLabel,
  rememberCampaignSection,
  REASONING_EFFORTS,
  type CampaignConfig,
  type ReasoningEffort,
  type CampaignDiffField,
  type CampaignRun,
  type CampaignStage,
  type ToolEvalTemplate,
} from "./campaign";
import { CampaignCompare, CampaignMatrix } from "./campaignReport";
import { remoteOf } from "./campaignClient";
import { kickCampaign, requestCampaignStop, resumeRunningCampaigns } from "./campaignSession";
import { listDecodeBench, listPrefillBench, listQualityBench, fetchToolEvalRuns } from "../../../api/client";
import { fetchModels } from "../../models/api";
import { adoptFinishedCampaign, backfillCampaigns } from "./campaignAdopt";
import { listCampaigns, upsertCampaign, useCampaigns } from "./campaignStore";

const TOOL_TEMPLATES: ToolEvalTemplate[] = ["short", "regular", "regular-hard", "hard"];

function toggleNumber(list: number[], value: number): number[] {
  const next = list.includes(value) ? list.filter((item) => item !== value) : [...list, value];
  return next.sort((a, b) => a - b);
}

export function CampaignPage({ spark, benchShareImage = false }: { spark: SparkSnapshot | null; benchShareImage?: boolean }) {
  return (
    <BenchTargetFrame spark={spark} benchShareImage={benchShareImage} registryIdentity remoteForm="provider">
      {(target) => <CampaignBody target={target} />}
    </BenchTargetFrame>
  );
}

function CampaignBody({ target }: { target: BenchTargetProps }) {
  const { t } = useTranslation("benchmarks");
  const runs = useCampaigns();
  const [config, setConfig] = useState<CampaignConfig>(() => fullSweepConfig());
  const [pickA, setPickA] = useState("");
  const [pickB, setPickB] = useState("");
  const [focusId, setFocusId] = useState("");
  const [waitingForTool, setWaitingForTool] = useState(false);
  const [label, setLabel] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  const archived = useBenchArchive("campaign");

  useEffect(() => {
    resumeRunningCampaigns();
  }, []);

  useEffect(() => {
    let stop = false;
    const tick = async () => {
      try {
        const [decode, prefill, quality, tool] = await Promise.all([
          listDecodeBench(target.sparkId),
          listPrefillBench(target.sparkId),
          listQualityBench(target.sparkId),
          fetchToolEvalRuns(target.sparkId),
        ]);
        if (stop) return;
        const adopted = adoptFinishedCampaign(target.sparkId, {
          decode: decode.active ? [decode.active, ...decode.history] : decode.history,
          prefill: prefill.active ? [prefill.active, ...prefill.history] : prefill.history,
          quality: quality.active ? [quality.active, ...quality.history] : quality.history,
          tool: tool.runs,
        });
        const jobs = quality.active ? [quality.active, ...quality.history] : quality.history;
        const decodeJobs = decode.active ? [decode.active, ...decode.history] : decode.history;
        const saved = listCampaigns().filter((run) => run.sparkId === target.sparkId);
        const models = await fetchModels(target.sparkId).then((board) => board.models).catch(() => []);
        for (const run of saved) {
          const record = jobs.find((job) => job.benchId === run.jobs.quality)?.engine?.record;
          const decodeJob = decodeJobs.find((job) => job.benchId === run.jobs.decode);
          const key = run.profile || decodeJob?.config?.modelId || run.modelId;
          const row = models.find((model) => model.id === key || model.name === key);
          const versioned = Boolean(record?.engineVersion?.trim() || record?.gitCommit?.trim());
          const engine = versioned || !row?.engine ? campaignEngine(run.engine, record) : row.engine;
          const profile = row?.name || profileForEngine(models, engine) || run.profile;
          if ((engine && engine !== run.engine) || (profile && profile !== run.profile)) {
            upsertCampaign({ ...run, engine: engine ?? run.engine, profile: profile ?? run.profile });
          }
        }
        const sources = {
          decode: decode.active ? [decode.active, ...decode.history] : decode.history,
          prefill: prefill.active ? [prefill.active, ...prefill.history] : prefill.history,
          quality: quality.active ? [quality.active, ...quality.history] : quality.history,
          tool: tool.runs,
        };
        for (const filled of backfillCampaigns(listCampaigns().filter((run) => run.sparkId === target.sparkId), sources)) {
          upsertCampaign(filled);
        }
        if (adopted.kind === "ready") {
          const decodeId = adopted.run.jobs.decode;
          const already = listCampaigns().some((run) => run.id === adopted.run.id || (decodeId != null && run.jobs.decode === decodeId));
          if (!already) upsertCampaign(adopted.run);
          setWaitingForTool(false);
          return;
        }
        setWaitingForTool(adopted.kind === "waiting");
      } catch {
        /* the history stays as it was */
      }
    };
    void tick();
    const timer = window.setInterval(() => { void tick(); }, 10000);
    return () => {
      stop = true;
      window.clearInterval(timer);
    };
  }, [target.sparkId]);

  const mine = runs.filter((run) => run.sparkId === target.sparkId);
  const ordered = campaignOrder(mine);
  const numbered = ordered.map((run, index) => ({ run, ordinal: index + 1 }));
  const visible = visibleArchived(numbered, archived, (row) => row.run.id, showArchived);
  const visibleRuns = visible.map((row) => row.run);
  const visibleOrdinals = visible.map((row) => row.ordinal);
  const active = mine.find((run) => run.status === "running") ?? null;
  const invalid = !configValid(config);

  const edit = (next: CampaignConfig) => setConfig(asCustom(next));
  const focused = visibleRuns.find((run) => run.id === focusId) ?? visibleRuns.find((run) => run.status === "completed") ?? visibleRuns[0] ?? null;

  const start = () => {
    if (active || invalid || (target.provider && !target.modelId) || target.providerCredential === false) return;
    const remote = remoteOf(target.remoteTarget);
    const port = remote.port ?? target.llmPort;
    const fallback = engineLabel(target.engine, target.engineVersion);
    const known = target.provider
      ? { name: target.providerModel?.name ?? target.modelId, engine: fallback }
      : target.profileName && target.profileEngine
        ? { name: target.profileName, engine: target.profileEngine }
        : null;
    const lookup = target.provider
      ? Promise.resolve(known)
      : known
        ? Promise.resolve(known)
        : fetchModels(target.sparkId).then((board) => registryProfile(board.models, port)).catch(() => null);
    void lookup.then((serving) => {
      const run = createCampaign({
        sparkId: target.sparkId,
        port,
        modelId: target.modelId,
        profile: serving?.name ?? null,
        engine: serving?.engine ?? fallback,
        label,
        host: target.provider ? null : remote.host,
        tls: target.provider ? false : remote.tls,
        provider: target.provider,
        config,
      });
      upsertCampaign(run);
      kickCampaign(run.id);
    });
  };

  const runA = runs.find((run) => run.id === pickA) ?? null;
  const runB = runs.find((run) => run.id === pickB) ?? null;
  const diffs = runA && runB ? campaignDiffs(runA.config, runB.config) : [];
  const paired = runA && runB ? campaignsComparable(runA.config, runB.config) : false;

  return (
    <PageLayout
      collapsible
      config={
        <div className="campaign-config">
          <label className="bp-field campaign-label">
            <span className="eyebrow">{t("campaign.label")}</span>
            <input className="bench-input bench-input--wide" type="text" maxLength={80} value={label}
              placeholder={t("campaign.labelPlaceholder")}
              onChange={(e) => setLabel(e.target.value.slice(0, 80))} />
          </label>
          <div className="bench-conc-grid" role="group" aria-label={t("campaign.presets")}>
            <button type="button" className={`bench-conc-btn${config.preset === "full" ? " is-on" : ""}`} aria-pressed={config.preset === "full"} onClick={() => setConfig(fullSweepConfig())}>{t("campaign.fullSweep")}</button>
            <button type="button" className={`bench-conc-btn${config.preset === "sprint" ? " is-on" : ""}`} aria-pressed={config.preset === "sprint"} onClick={() => setConfig(sprintConfig())}>{t("campaign.sprint")}</button>
          </div>
          <p className="bench-sheet__hint">{config.preset === "sprint" ? t("campaign.sprintHelp") : config.preset === "custom" ? t("campaign.custom") : t("campaign.fullSweepHelp")}</p>

          <ConfigSection id="config-decode" label={t("campaign.stage.decode")} checked={campaignPartOn(config.decode.enabled)}
            onChecked={(enabled) => edit({ ...config, decode: { ...config.decode, enabled } })}>
          <div className="campaign-think">
            <label className="qrun__check">
              <input type="checkbox" checked={config.decode.thinking} onChange={(e) => edit({ ...config, decode: { ...config.decode, thinking: e.target.checked } })} />
              <span>{t("campaign.thinking")}</span>
            </label>
            <label className="bp-field">
              <span className="eyebrow">{t("campaign.reasoningEffort")}</span>
              <select className="bench-input campaign-effort" aria-label={t("campaign.reasoningEffort")}
                value={config.reasoningEffort || ""}
                onChange={(e) => edit({ ...config, reasoningEffort: e.target.value as ReasoningEffort })}>
                {REASONING_EFFORTS.map((effort) => (
                  <option key={effort || "default"} value={effort}>{reasoningEffortLabel(effort, t)}</option>
                ))}
              </select>
            </label>
          </div>
          <div className="bp-field">
            <span className="eyebrow">{t("campaign.temperature")}</span>
            <input className="bench-input" type="number" min={0} max={2} step={0.1} value={config.decode.temperature}
              onChange={(e) => edit({ ...config, decode: { ...config.decode, temperature: Number(e.target.value) } })} />
          </div>
          <div className="bp-field">
            <span className="eyebrow">{t("campaign.maxTokens")}</span>
            <input className="bench-input" type="number" min={64} max={2048} step={1} value={config.decode.maxTokens}
              onChange={(e) => edit({ ...config, decode: { ...config.decode, maxTokens: Number(e.target.value) } })} />
          </div>
          <p className="eyebrow">{t("campaign.concurrency")}</p>
          <div className="bench-conc-grid" role="group" aria-label={t("campaign.concurrency")}>
            {CAMPAIGN_CONCURRENCIES.map((n) => (
              <button key={n} type="button" className={`bench-conc-btn${config.decode.concurrencies.includes(n) ? " is-on" : ""}`} aria-pressed={config.decode.concurrencies.includes(n)}
                onClick={() => edit({ ...config, decode: { ...config.decode, concurrencies: toggleNumber(config.decode.concurrencies, n) } })}>×{n}</button>
            ))}
          </div>
          <p className="eyebrow">{t("campaign.startContext")}</p>
          <div className="bench-conc-grid" role="group" aria-label={t("campaign.startContext")}>
            {CAMPAIGN_DECODE_CONTEXTS.map((n) => (
              <button key={n} type="button" className={`bench-conc-btn${config.decode.contextTokens === n ? " is-on" : ""}`} aria-pressed={config.decode.contextTokens === n}
                onClick={() => edit({ ...config, decode: { ...config.decode, contextTokens: n } })}>{n === 0 ? t("campaign.emptyContext") : formatContextSize(n)}</button>
            ))}
          </div>
          <p className="eyebrow">{t("campaign.promptTypes")}</p>
          <div className="bench-conc-grid" role="group" aria-label={t("campaign.promptTypes")}>
            {CAMPAIGN_PROMPT_TYPES.map((type) => (
              <button key={type} type="button" className={`bench-conc-btn${config.decode.promptTypes.includes(type) ? " is-on" : ""}`} aria-pressed={config.decode.promptTypes.includes(type)}
                onClick={() => {
                  const has = config.decode.promptTypes.includes(type);
                  const promptTypes = has ? config.decode.promptTypes.filter((item) => item !== type) : [...config.decode.promptTypes, type];
                  edit({ ...config, decode: { ...config.decode, promptTypes } });
                }}>{promptLabel(t, type)}</button>
            ))}
          </div>

          </ConfigSection>
          <ConfigSection id="config-prefill" label={t("campaign.stage.prefill")} checked={campaignPartOn(config.prefill.enabled)}
            onChecked={(enabled) => edit({ ...config, prefill: { ...config.prefill, enabled } })}>
          <div className="bench-conc-grid" role="group" aria-label={t("campaign.prefillSizes")}>
            {CAMPAIGN_PREFILL_SIZES.map((n) => (
              <button key={n} type="button" className={`bench-conc-btn${config.prefill.contextSizes.includes(n) ? " is-on" : ""}`} aria-pressed={config.prefill.contextSizes.includes(n)}
                onClick={() => edit({ ...config, prefill: { ...config.prefill, contextSizes: toggleNumber(config.prefill.contextSizes, n) } })}>{formatContextSize(n)}</button>
            ))}
          </div>

          </ConfigSection>
          <ConfigSection id="config-quality" label={t("campaign.stage.quality")} checked={campaignPartOn(config.quality.enabled)}
            onChecked={(enabled) => edit({ ...config, quality: { ...config.quality, enabled } })}>
          <label className="bp-field">
            <span className="eyebrow">{t("campaign.qualityProfile")}</span>
            <select className="bench-input" value={config.quality.profile === "default" ? "default" : config.quality.profile === "sprint" ? "sprint" : "full"} onChange={(e) => {
              const enabled = config.quality.enabled;
              const longRecall = config.quality.longRecall;
              if (e.target.value === "default") edit({ ...config, quality: { enabled, profile: "default" } });
              else if (e.target.value === "sprint") edit({ ...config, quality: { enabled, profile: "sprint", longRecall: longRecall !== false, longSizes: [262144], longItems: config.quality.longItems ?? 3 } });
              else edit({ ...config, quality: { enabled, profile: "full", longRecall: longRecall !== false, longSizes: Array.isArray(config.quality.longSizes) ? config.quality.longSizes : [131072], longItems: config.quality.longItems ?? 3 } });
            }}>
              <option value="full">{t("campaign.qualityFull")}</option>
              <option value="sprint">{t("campaign.qualitySprint")}</option>
              <option value="default">{t("campaign.qualityDefault")}</option>
            </select>
          </label>
          <p className="bench-sheet__hint">{config.quality.profile === "sprint" ? t("campaign.qualitySprintHelp") : config.quality.profile === "default" ? t("campaign.qualityDefaultHelp") : t("campaign.qualityFullHelp")}</p>
          {config.quality.profile !== "default" ? (
            <div className="campaign-category">
              <label className="campaign-category__title">
                <input type="checkbox" checked={campaignLongRecallOn(config.quality)} disabled={!campaignPartOn(config.quality.enabled)}
                  onChange={(e) => {
                    const on = e.target.checked;
                    const kept = Array.isArray(config.quality.longSizes) ? config.quality.longSizes : [];
                    const longSizes = on ? (kept.length ? kept : campaignDefaultLongSizes(config.quality.profile)) : kept;
                    edit({ ...config, quality: { ...config.quality, profile: config.quality.profile === "sprint" ? "sprint" : "full", longRecall: on, longSizes, longItems: config.quality.longItems ?? 3 } });
                  }} />
                <span className="bench-sheet__section-title">{t("campaign.longRecall")}</span>
              </label>
              <div className="bench-conc-grid" role="group" aria-label={t("campaign.longRecall")}>
                {CAMPAIGN_LONG_SIZES.map((n) => {
                  const on = campaignLongRecallOn(config.quality) && (config.quality.longSizes ?? []).includes(n);
                  return (
                    <button key={n} type="button" className={`bench-conc-btn${on ? " is-on" : ""}`} aria-pressed={on}
                      disabled={!campaignPartOn(config.quality.enabled)}
                      onClick={() => {
                        const current = campaignLongRecallOn(config.quality) ? (config.quality.longSizes ?? []) : [];
                        const longSizes = current.includes(n) ? current.filter((size) => size !== n) : [...current, n].sort((a, b) => a - b);
                        edit({ ...config, quality: { ...config.quality, profile: config.quality.profile === "sprint" ? "sprint" : "full", longRecall: longSizes.length > 0, longSizes, longItems: config.quality.longItems ?? 3 } });
                      }}>{formatContextSize(n)}</button>
                  );
                })}
              </div>
              <p className="bench-sheet__hint">{t("campaign.longRecallHelp")}</p>
            </div>
          ) : null}

          </ConfigSection>
          <ConfigSection id="config-tool-eval" label={t("campaign.stage.tool-eval")} checked={campaignPartOn(config.toolEval.enabled) && !target.provider}
            disabled={Boolean(target.provider)}
            onChecked={(enabled) => edit({ ...config, toolEval: { ...config.toolEval, enabled } })}>
          <label className="bp-field">
            <span className="eyebrow">{t("campaign.toolProfile")}</span>
            <select className="bench-input" value={config.toolEval.template} onChange={(e) => edit({ ...config, toolEval: { ...config.toolEval, template: e.target.value as ToolEvalTemplate } })}>
              {TOOL_TEMPLATES.map((id) => <option key={id} value={id}>{toolLabel(t, id)}</option>)}
            </select>
          </label>
          <p className="bench-sheet__hint">{toolHelp(t, config.toolEval.template)}</p>
          <label className="bp-field">
            <span className="eyebrow">{t("campaign.toolConcurrency")}</span>
            <input className="bench-input" type="number" min={1} max={CAMPAIGN_TOOL_CONCURRENCY_MAX} step={1}
              value={toolEvalConcurrency(config.toolEval)}
              onChange={(e) => edit({ ...config, toolEval: { ...config.toolEval, concurrency: Math.min(CAMPAIGN_TOOL_CONCURRENCY_MAX, Math.max(1, parseInt(e.target.value, 10) || 1)) } })} />
          </label>
          <p className="bench-sheet__hint">{t("campaign.toolConcurrencyHint")}</p>
          </ConfigSection>
        </div>
      }
      runBar={
        <>
          {active ? (
            <button type="button" className="btn" onClick={() => requestCampaignStop(active.id)}>{t("campaign.stop")}</button>
          ) : (
            <button type="button" className="btn btn--primary" disabled={invalid || Boolean(target.provider && !target.modelId) || target.providerCredential === false} onClick={start}>{t("campaign.run")}</button>
          )}
          <p className="bench-sheet__hint">{t("campaign.stopHelp")}</p>
        </>
      }
    >
      {waitingForTool ? (
        <PageCard title={t("campaign.waitingTool")}>
          <p>{t("campaign.waitingToolBody")}</p>
        </PageCard>
      ) : null}
      {active ? (
        <PageCard title={t("campaign.runningStage", { stage: stageLabel(t, active.stage) })}>
          <StageList run={active} />
          {active.error ? <p>{explainError(t, active.error)}</p> : null}
        </PageCard>
      ) : null}

      <PageCard title={t("campaign.table")} tools={<ShowArchivedCheck checked={showArchived} onChange={setShowArchived} />}>
        {ordered.length === 0 ? <PageEmpty title={t("campaign.history")}>{t("campaign.empty")}</PageEmpty>
          : visibleRuns.length === 0 ? <p className="bench-sheet__hint">{t("campaign.archivedHidden")}</p>
          : (
          <CampaignMatrix runs={visibleRuns} ordinals={visibleOrdinals} focusId={focused?.id ?? ""} onFocus={setFocusId} />
        )}
      </PageCard>

      <PageCard title={t("campaign.compare")}>
        <div className="campaign-picks">
          <RunSelect label={t("campaign.compareA")} value={pickA} runs={runs} onChange={setPickA} />
          <RunSelect label={t("campaign.compareB")} value={pickB} runs={runs} onChange={setPickB} />
        </div>
        {runA && runB && !paired ? (
          <div>
            <p>{t("campaign.notComparable")}</p>
            <ul>{diffs.map((field) => <li key={field}>{diffLabel(t, field)}</li>)}</ul>
          </div>
        ) : null}
        {runA && runB ? <CampaignCompare a={runA} b={runB} view="detailed" /> : null}
      </PageCard>
    </PageLayout>
  );
}

function ConfigSection({ id, label, checked, disabled, onChecked, children }: {
  id: string;
  label: string;
  checked: boolean;
  disabled?: boolean;
  onChecked: (checked: boolean) => void;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(() => campaignSectionOpen(id));
  return (
    <details className={`campaign-section${checked ? "" : " is-skipped"}`} open={open} onToggle={(event) => {
      const next = (event.currentTarget as HTMLDetailsElement).open;
      setOpen(next);
      rememberCampaignSection(id, next);
    }}>
      <summary className="campaign-section__summary">
        <input type="checkbox" checked={checked} disabled={disabled} aria-label={label}
          onClick={(event) => event.stopPropagation()}
          onChange={(event) => onChecked(event.target.checked)} />
        <span className="bench-sheet__section-title">{label}</span>
      </summary>
      {children}
    </details>
  );
}

function promptLabel(t: (key: string) => string, type: string): string {
  switch (type) {
    case "structured": return t("campaign.prompt.structured");
    case "prose": return t("campaign.prompt.prose");
    case "code": return t("campaign.prompt.code");
    case "json": return t("campaign.prompt.json");
    default: return type;
  }
}

function toolLabel(t: (key: string) => string, template: ToolEvalTemplate): string {
  switch (template) {
    case "short": return t("campaign.tool.short");
    case "regular": return t("campaign.tool.regular");
    case "regular-hard": return t("campaign.tool.regular-hard");
    case "hard": return t("campaign.tool.hard");
  }
}

function toolHelp(t: (key: string) => string, template: ToolEvalTemplate): string {
  switch (template) {
    case "short": return t("campaign.toolHelp.short");
    case "regular": return t("campaign.toolHelp.regular");
    case "regular-hard": return t("campaign.toolHelp.regular-hard");
    case "hard": return t("campaign.toolHelp.hard");
  }
}

function configValid(config: CampaignConfig): boolean {
  if (!campaignHasStage(config)) return false;
  if (campaignStageOn(config, "decode")) {
    const temp = config.decode.temperature;
    const tokens = config.decode.maxTokens;
    if (!(config.decode.concurrencies.length > 0
      && config.decode.promptTypes.length > 0
      && Number.isFinite(temp) && temp >= 0 && temp <= 2
      && Number.isInteger(tokens) && tokens >= 64 && tokens <= 2048)) return false;
  }
  if (campaignStageOn(config, "prefill") && config.prefill.contextSizes.length === 0) return false;
  return true;
}

function stageLabel(t: (key: string, options?: Record<string, unknown>) => string, stage: CampaignStage | null): string {
  if (stage === "decode") return t("campaign.stage.decode");
  if (stage === "prefill") return t("campaign.stage.prefill");
  if (stage === "quality") return t("campaign.stage.quality");
  if (stage === "tool-eval") return t("campaign.stage.tool-eval");
  return t("campaign.stage.waiting");
}

function explainError(t: (key: string, options?: Record<string, unknown>) => string, error: string): string {
  if (error === "busy:decode") return t("campaign.busy.decode");
  if (error === "busy:prefill") return t("campaign.busy.prefill");
  if (error === "busy:quality") return t("campaign.busy.quality");
  if (error === "busy:tool-eval") return t("campaign.busy.toolEval");
  if (error === "busy:install") return t("campaign.busy.install");
  if (error === "decode" || error === "prefill" || error === "quality" || error === "tool-eval") {
    return t("campaign.leftRunning", { stage: stageLabel(t, error) });
  }
  return t("campaign.contact", { message: error });
}

function StageList({ run }: { run: CampaignRun }) {
  const { t } = useTranslation("benchmarks");
  return (
    <ol>
      {CAMPAIGN_STAGES.map((stage) => {
        const id = stage === "tool-eval" ? run.jobs.toolEval : run.jobs[stage];
        const mark = !campaignStageOn(run.config, stage) ? t("campaign.stageSkipped")
          : id ? (run.stage === stage && run.status === "running" ? t("campaign.stageNow") : t("campaign.stageDone")) : t("campaign.stageWaiting");
        return <li key={stage}>{stageLabel(t, stage)} — {mark}</li>;
      })}
    </ol>
  );
}

function RunSelect({ label, value, runs, onChange }: { label: string; value: string; runs: CampaignRun[]; onChange: (id: string) => void }) {
  return (
    <label className="bp-field">
      <span className="eyebrow">{label}</span>
      <select className="bench-input campaign-pick" value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">—</option>
        {runs.map((run) => (
          <option key={run.id} value={run.id}>
            {new Date(run.startedAt).toLocaleString()} · {campaignTitle(run) || run.sparkId}
          </option>
        ))}
      </select>
    </label>
  );
}

function diffLabel(t: (key: string) => string, field: CampaignDiffField): string {
  switch (field) {
    case "reasoningEffort": return t("campaign.diff.reasoningEffort");
    case "decode.thinking": return t("campaign.diff.decodeThinking");
    case "decode.temperature": return t("campaign.diff.decodeTemperature");
    case "decode.concurrencies": return t("campaign.diff.decodeConcurrency");
    case "decode.context": return t("campaign.diff.decodeContext");
    case "decode.promptTypes": return t("campaign.diff.decodePrompts");
    case "decode.maxTokens": return t("campaign.diff.decodeMaxTokens");
    case "prefill.context": return t("campaign.diff.prefillContext");
    case "quality.profile": return t("campaign.diff.qualityProfile");
    case "toolEval.template": return t("campaign.diff.toolProfile");
    case "toolEval.concurrency": return t("campaign.diff.toolConcurrency");
    case "decode.enabled": return t("campaign.diff.decodeEnabled");
    case "prefill.enabled": return t("campaign.diff.prefillEnabled");
    case "quality.enabled": return t("campaign.diff.qualityEnabled");
    case "quality.longRecall": return t("campaign.diff.longRecall");
    case "toolEval.enabled": return t("campaign.diff.toolEnabled");
    default: return field;
  }
}

