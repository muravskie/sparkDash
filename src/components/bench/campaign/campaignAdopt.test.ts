import { describe, expect, it } from "vitest";
import type { DecodeBenchJob, PrefillBenchJob, QualityBenchJob, ToolEvalRun } from "../../../api/types";
import { adoptFinishedCampaign, backfillCampaigns } from "./campaignAdopt";
import { createCampaign, fullSweepConfig, type CampaignRun } from "./campaign";

const decode = {
  benchId: "d", sparkId: "spark", status: "completed", startedAt: 100, completedAt: 200,
  config: { port: 8000, modelId: "Qwen/Qwen3.8-Flash-Next", concurrencies: [1, 2], maxTokens: 400, promptTypes: ["prose"], temperature: 0.7, thinking: true, contextTokens: 16384 },
  results: [{ promptType: "prose", concurrency: 1, aggregateDecodeTps: 33 }],
} as DecodeBenchJob;

const prefill = {
  benchId: "p", sparkId: "spark", status: "completed", startedAt: 300, completedAt: 400,
  config: { port: 8000, modelId: "Qwen/Qwen3.8-Flash-Next", contextSizes: [16384] },
  results: [{ targetTokens: 16384, prefillTps: 900 }],
} as PrefillBenchJob;

const quality = {
  benchId: "q", sparkId: "spark", status: "completed", startedAt: 500, completedAt: 600,
  config: { port: 8000, modelId: "Qwen/Qwen3.8-Flash-Next", categories: ["qa", "reason", "arith", "track", "gsm8k", "mmlupro", "math500", "long"], longSizes: [16384], longItems: 3 },
  results: { overallPct: 93.2 },
  engine: { probedAt: 1, capabilities: null, record: { backend: "vllm", engineVersion: "0.30.0", gitCommit: null } },
} as QualityBenchJob;

function tool(partial: Partial<ToolEvalRun>): ToolEvalRun {
  return {
    id: "te-new", sparkId: "spark", type: "tool-eval", status: "completed", startedAt: 700, finishedAt: 800,
    port: 8000, options: { seed: 42 }, summary: { finalScore: 88 }, ...partial,
  } as ToolEvalRun;
}

describe("adopt a finished session", () => {
  it("waits while tool-eval is still running and ignores an older completed run", () => {
    const older = tool({ id: "te-old", startedAt: 1, finishedAt: 50, status: "completed" });
    const live = tool({ id: "te-live", startedAt: 650, status: "running", finishedAt: null, summary: null });
    const result = adoptFinishedCampaign("spark", { decode: [decode], prefill: [prefill], quality: [quality], tool: [older, live] });
    expect(result.kind).toBe("waiting");
  });

  it("records the session once the tool-eval that follows quality has finished", () => {
    const older = tool({ id: "te-old", startedAt: 1, finishedAt: 50, summary: { finalScore: 10 } as ToolEvalRun["summary"] });
    const done = tool({ options: { short: true, seed: 42 } });
    const result = adoptFinishedCampaign("spark", { decode: [decode], prefill: [prefill], quality: [quality], tool: [older, done] });
    expect(result.kind).toBe("ready");
    if (result.kind !== "ready") return;
    expect(result.run.id).toBe("camp-adopted-d");
    expect(result.run.jobs.toolEval).toBe("te-new");
    expect(result.run.headlines.toolScore).toBe(88);
    expect(result.run.headlines.decodeAgg).toBe(33);
    expect(result.run.config.toolEval.template).toBe("short");
    expect(result.run.config.decode.thinking).toBe(true);
    expect(result.run.config.quality.profile).toBe("recorded");
    expect(result.run.engine).toBe("vLLM 0.30.0");
  });
});

function inklingCampaign(): CampaignRun {
  const run = createCampaign({
    sparkId: "spark",
    port: 8000,
    modelId: "thinkingmachines/Inkling-2-Mini",
    engine: "TensorFold 1.3.2",
    config: {
      ...fullSweepConfig(),
      reasoningEffort: "low",
      decode: { ...fullSweepConfig().decode, concurrencies: [1, 2, 3, 4, 5, 6, 8, 10, 12, 16], promptTypes: ["prose", "code", "json"] },
      quality: { profile: "full", longSizes: [262144], longItems: 3 },
    },
    now: 1_000,
  });
  run.status = "completed";
  run.jobs = { decode: "d-ink", prefill: "p-ink", quality: "q-ink" };
  return run;
}

describe("backfill separate runs", () => {
  it("attaches the later Inkling tool-eval when the model and TensorFold build still match", () => {
    const run = inklingCampaign();
    const tool = {
      id: "te-inkling", sparkId: "spark", type: "tool-eval", status: "completed", startedAt: 5_000, finishedAt: 6_000,
      port: 8000, options: { hardmode: true, seed: 42 },
      summary: { finalScore: 87, model: "thinkingmachines/Inkling-2-Mini", backend: "tensorfold" },
    } as unknown as ToolEvalRun;
    const changed = backfillCampaigns([run], { decode: [], prefill: [], quality: [], tool: [tool] });
    expect(changed).toHaveLength(1);
    expect(changed[0].jobs.toolEval).toBe("te-inkling");
    expect(changed[0].headlines.toolScore).toBe(87);
  });

  it("leaves a tool-eval out when the backend is unknown or the model differs", () => {
    const run = inklingCampaign();
    const other = {
      id: "te-other", sparkId: "spark", type: "tool-eval", status: "completed", startedAt: 5_000, port: 8000,
      options: { hardmode: true, seed: 42 },
      summary: { finalScore: 88, model: "RadixArk/Qwen3.8-Flash-Next-NVFP4", backend: "unknown" },
    } as unknown as ToolEvalRun;
    const wrongModel = {
      ...other, id: "te-wrong", summary: { finalScore: 90, model: "Qwen3.8-Flash-Next", backend: "tensorfold" },
    } as unknown as ToolEvalRun;
    expect(backfillCampaigns([run], { decode: [], prefill: [], quality: [], tool: [other, wrongModel] })).toEqual([]);
  });

  it("does not use a tool-eval that follows a different build of the same model", () => {
    const run = inklingCampaign();
    const tool = {
      id: "te-later", sparkId: "spark", type: "tool-eval", status: "completed", startedAt: 9_000, port: 8000,
      options: { hardmode: true, seed: 42 },
      summary: { finalScore: 70, model: "thinkingmachines/Inkling-2-Mini", backend: "tensorfold" },
    } as unknown as ToolEvalRun;
    const rebuilt = {
      benchId: "q-new", sparkId: "spark", status: "completed", startedAt: 7_000,
      config: { port: 8000, modelId: "thinkingmachines/Inkling-2-Mini" },
      engine: { record: { backend: "tensorfold", engineVersion: "1.4.0" } },
    } as QualityBenchJob;
    expect(backfillCampaigns([run], { decode: [], prefill: [], quality: [rebuilt], tool: [tool] })).toEqual([]);
  });

  it("fills a missing decode only when the knobs match", () => {
    const run = inklingCampaign();
    run.jobs = { prefill: "p-ink", quality: "q-ink" };
    const partial = {
      benchId: "d-partial", sparkId: "spark", status: "completed", startedAt: 1_100,
      config: { port: 8000, modelId: "thinkingmachines/Inkling-2-Mini", thinking: true, temperature: 0.7, concurrencies: [1, 5, 8], contextTokens: 16384, promptTypes: ["prose", "code", "json"], maxTokens: 400 },
    } as DecodeBenchJob;
    const full = {
      ...partial,
      benchId: "d-full",
      startedAt: 900,
      config: { ...partial.config, concurrencies: [1, 2, 3, 4, 5, 6, 8, 10, 12, 16], reasoningEffort: "low" },
    } as DecodeBenchJob;
    const changed = backfillCampaigns([run], { decode: [partial, full], prefill: [], quality: [], tool: [] });
    expect(changed[0].jobs.decode).toBe("d-full");
  });
});
