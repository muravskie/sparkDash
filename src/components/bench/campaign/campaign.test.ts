import { describe, expect, it } from "vitest";
import {
  campaignDiffs,
  campaignEngine,
  campaignQualityRun,
  campaignStageOn,
  campaignOrder,
  campaignSectionOpen,
  campaignTitle,
  rememberCampaignSection,
  campaignWhen,
  clipChars,
  decodeCodeAtOne,
  decodeJsonAtOne,
  decodeProseAtOne,
  rankColumn,
  prefillAt1k,
  categoryScorePct,
  isRetiredCampaign,
  campaignsComparable,
  createCampaign,
  engineLabel,
  profileForEngine,
  registryProfile,
  dedupeCampaigns,
  formatSectionDuration,
  fullSweepConfig,
  sprintConfig,
  campaignTokensFromJobs,
  headlinesFromJobs,
  qualityCategories,
  toolEvalOptions,
} from "./campaign";
import { runCampaign, type CampaignClient } from "./campaignRunner";

function client(partial: Partial<CampaignClient> = {}): CampaignClient {
  const started: string[] = [];
  const base: CampaignClient = {
    busy: async () => null,
    startDecode: async () => { started.push("decode"); return "d1"; },
    pollDecode: async () => ({ status: "completed", job: { results: [{ promptType: "prose", concurrency: 1, aggregateDecodeTps: 40 }] } }),
    startPrefill: async () => { started.push("prefill"); return "p1"; },
    pollPrefill: async () => ({ status: "completed", job: { results: [{ targetTokens: 16384, prefillTps: 1000 }] } }),
    startQuality: async () => { started.push("quality"); return "q1"; },
    pollQuality: async () => ({ status: "completed", job: { results: { overallPct: 80 } } }),
    startToolEval: async () => { started.push("tool-eval"); return "t1"; },
    pollToolEval: async () => ({ status: "completed", job: { summary: { finalScore: 70 } } }),
  };
  const merged = { ...base, ...partial };
  (merged as CampaignClient & { started: string[] }).started = started;
  return merged;
}

describe("campaign sections", () => {
  it("remembers a closed section after the page is left", () => {
    localStorage.clear();
    expect(campaignSectionOpen("decode")).toBe(true);
    rememberCampaignSection("decode", false);
    expect(campaignSectionOpen("decode")).toBe(false);
    expect(campaignSectionOpen("prefill")).toBe(true);
  });
});

describe("campaign order", () => {
  it("numbers from the oldest and breaks ties by id", () => {
    const order = campaignOrder([
      { id: "b", startedAt: 20 },
      { id: "c", startedAt: 10 },
      { id: "a", startedAt: 10 },
    ]);
    expect(order.map((run) => run.id)).toEqual(["a", "c", "b"]);
  });

  it("formats the roster time as mm/dd HH:mm and clips the engine to 25 characters", () => {
    const when = campaignWhen(Date.UTC(2026, 10, 30, 22, 5));
    expect(when).toMatch(/^\d{2}\/\d{2} \d{2}:\d{2}$/);
    expect(clipChars("vLLM 0.19.0-extra-long-name", 25)).toHaveLength(25);
    expect(clipChars("vLLM 0.19.0")).toBe("vLLM 0.19.0");
    expect(decodeCodeAtOne([{ type: "prose", concurrency: 1, aggregate: 10 }, { type: "code", concurrency: 1, aggregate: 22 }])).toBe(22);
    expect(decodeCodeAtOne([{ type: "code", concurrency: 2, aggregate: 40 }])).toBeNull();
    expect(decodeProseAtOne([{ type: "prose", concurrency: 1, aggregate: 10 }, { type: "code", concurrency: 1, aggregate: 22 }])).toBe(10);
    expect(decodeJsonAtOne([{ type: "json", concurrency: 1, aggregate: 18 }, { type: "json", concurrency: 4, aggregate: 40 }])).toBe(18);
    expect(decodeJsonAtOne([{ type: "code", concurrency: 1, aggregate: 22 }])).toBeNull();
    expect(prefillAt1k([{ tokens: 1024, tps: 400 }, { tokens: 131072, tps: 90 }])).toBe(400);
  });

  it("marks the best, second-best, and worst value in one row of campaigns", () => {
    expect(rankColumn([10, 40, 40, 25, null, 5])).toEqual([null, "best", "best", "second", null, "worst"]);
    expect(rankColumn([10, 40, 25, 5])).toEqual([null, "best", "second", "worst"]);
    expect(rankColumn([3, 1, 2], false)).toEqual(["worst", "best", "second"]);
    expect(rankColumn([8, 8, null])).toEqual([null, null, null]);
    expect(rankColumn([1, 9])).toEqual(["worst", "best"]);
  });
});

describe("campaign config", () => {
  it("describes the full sweep, not a short preset", () => {
    const config = fullSweepConfig();
    expect(config.decode).toMatchObject({ thinking: true, temperature: 0.7, contextTokens: 16384, maxTokens: 400 });
    expect(config.decode.concurrencies).toEqual([1, 2, 3, 4, 5, 6, 8, 10, 12, 16, 24, 32]);
    expect(config.prefill.contextSizes).toEqual([1024, 2048, 4096, 8192, 16384, 32768, 65536, 131072]);
    expect(config.quality).toMatchObject({ enabled: true, profile: "full", longRecall: true, longSizes: [131072] });
    expect(campaignStageOn(config, "decode")).toBe(true);
    expect(qualityCategories("full")).toEqual(expect.arrayContaining(["long", "math500", "tokenizer", "fidelity", "divergence"]));
    expect(qualityCategories("default")).not.toContain("long");
    expect(config.toolEval).toEqual({ enabled: true, template: "regular-hard", concurrency: 4 });
    expect(toolEvalOptions("regular-hard")).toEqual({ hardmode: true, seed: 42 });
    expect(toolEvalOptions("regular-hard", 4)).toEqual({ hardmode: true, seed: 42, parallel: 4 });
    const sprint = sprintConfig();
    expect(sprint.preset).toBe("sprint");
    expect(sprint.decode.concurrencies).toEqual([1, 4, 8, 12]);
    expect(sprint.decode.contextTokens).toBe(0);
    expect(sprint.decode.promptTypes).toEqual(["prose", "code", "json"]);
    expect(sprint.prefill.contextSizes).toEqual([1024, 2048, 4096, 8192, 16384, 32768, 65536, 131072, 262144]);
    expect(sprint.quality).toMatchObject({ enabled: true, profile: "sprint", longRecall: true, longSizes: [262144] });
    expect(sprint.toolEval).toEqual({ enabled: true, template: "regular-hard", concurrency: 4 });
    expect(campaignDiffs(config, sprint).sort()).toEqual(["decode.concurrencies", "decode.context", "decode.promptTypes", "prefill.context", "quality.profile"].sort());
    expect(toolEvalOptions("regular")).toEqual({ seed: 42 });
    expect(toolEvalOptions("short")).toEqual({ short: true, seed: 42 });
    expect(toolEvalOptions("hard")).toEqual({ "hardmode-only": true, seed: 42 });
  });

  it("skips long-context recall when no size is selected", () => {
    const skipped = campaignQualityRun({ profile: "full", longSizes: [], longItems: 3 });
    expect(skipped.categories).not.toContain("long");
    expect(skipped.longSizes).toEqual([]);
    expect(skipped.suite).toBe("");
    const sprint = campaignQualityRun({ profile: "sprint", longSizes: [], longItems: 3 });
    expect(sprint.categories).not.toContain("long");
    expect(sprint.suite).toBe("sprint");
    expect(campaignQualityRun({ profile: "full", longSizes: [131072] }).categories).toContain("long");
    const cleared = { ...fullSweepConfig(), quality: { profile: "full" as const, longSizes: [], longItems: 3 } };
    expect(campaignDiffs(fullSweepConfig(), cleared)).toEqual(["quality.longRecall", "quality.profile"]);
    expect(campaignsComparable(fullSweepConfig(), cleared)).toBe(false);
    const noRecall = campaignQualityRun({ profile: "full", longRecall: false, longSizes: [131072], longItems: 3 });
    expect(noRecall.categories).not.toContain("long");
    expect(noRecall.longSizes).toEqual([]);
  });

  it("formats section times in hours when a stage runs long", () => {
    expect(formatSectionDuration(3_725_000)).toBe("1h 2m");
    expect(formatSectionDuration(65_000)).toBe("1m 5s");
    expect(formatSectionDuration(4_400)).toBe("4s");
    expect(formatSectionDuration(null)).toBe("—");
  });

  it("keeps one row when a started campaign and an adopted copy share a decode job", () => {
    const started = createCampaign({ sparkId: "s", port: 8000, modelId: "Qwen3.8-Flash-Next", config: fullSweepConfig(), now: 1 });
    started.status = "completed";
    started.stage = "tool-eval";
    started.jobs = { decode: "d1", prefill: "p1", quality: "q1", toolEval: "t1" };
    const adopted = { ...started, id: "camp-adopted-d1" };
    const kept = dedupeCampaigns([adopted, started]);
    expect(kept).toHaveLength(1);
    expect(kept[0].id).toBe(started.id);
  });

  it("names a campaign with the engine and its version", () => {
    expect(engineLabel("tensorfold", "zig-db28187")).toBe("TensorFold zig-db28187");
    expect(engineLabel("vLLM 0.30.0", "0.30.0")).toBe("vLLM 0.30.0");
    expect(engineLabel("tensorfold", null)).toBe("TensorFold");
    expect(engineLabel("bare", null)).toBe("BARE");
    expect(engineLabel("bare", "0.4.0")).toBe("BARE 0.4.0");
    const run = createCampaign({ sparkId: "s", port: 8000, modelId: "Qwen3.8-Flash-Next", profile: "qwen3.8-flash-next-fp4-az", engine: "vLLM 0.32.0", config: fullSweepConfig(), now: 1 });
    expect(campaignTitle(run)).toBe("qwen3.8-flash-next-fp4-az · vLLM 0.32.0");
    expect(campaignTitle({ ...run, label: "  low effort  " })).toBe("low effort · qwen3.8-flash-next-fp4-az · vLLM 0.32.0");
    expect(fullSweepConfig().reasoningEffort).toBe("");
    const models = [
      { name: "qwen3.8-flash-next", endpoint: "http://spark.local:8000/v1", runtime: "exited", engine: "vLLM 0.30.0" },
      { name: "qwen3.8-flash-next-fp4-az", endpoint: "http://spark.local:8000/v1", runtime: "running", engine: "vLLM 0.32.0" },
    ];
    expect(registryProfile(models, 8000)).toEqual({ name: "qwen3.8-flash-next-fp4-az", engine: "vLLM 0.32.0" });
    expect(profileForEngine(models, "vLLM 0.30.0")).toBe("qwen3.8-flash-next");
    expect(campaignEngine("TensorFold zig-db28187", { backend: "vllm", engineVersion: "0.30.0" })).toBe("vLLM 0.30.0");
    expect(campaignEngine(null, { backend: "vllm", engineVersion: "0.30.0" })).toBe("vLLM 0.30.0");
    expect(campaignEngine("TensorFold zig-db28187", { backend: "tensorfold", engineVersion: null })).toBe("TensorFold zig-db28187");
    expect(campaignEngine("TandemEngine 0.16.0", { backend: "vllm", engineVersion: null })).toBe("TandemEngine 0.16.0");
    expect(campaignEngine("vLLM", { backend: "vllm", engineVersion: null })).toBe("vLLM");
    expect(categoryScorePct("math500", { pct: 93.1, passed: 465, scored: 500 })).toBe(93.1);
    expect(categoryScorePct("divergence", { pct: null, passed: 107, scored: 107, total: 120, divergence: { terminatedPct: 89.9 } })).toBe(89.9);
    expect(categoryScorePct("divergence", { pct: null, passed: 107, scored: 107 })).toBe(100);
    const failed = createCampaign({ sparkId: "s", port: 8000, modelId: "Qwen/Qwen3.8-Flash-Next", profile: "qwen3.8-flash-next-fp4-az", engine: "vLLM 0.32.0", config: fullSweepConfig(), now: Date.parse("2026-11-22T21:20:24.525Z") });
    failed.status = "failed";
    failed.jobs.decode = "ed299200-14fd-46f9-969b-77ccf2a85ee5";
    expect(isRetiredCampaign(failed)).toBe(true);
    const kept = { ...failed, status: "completed" as const, jobs: { decode: "other" } };
    expect(isRetiredCampaign(kept)).toBe(false);
  });

  it("does not pair a full sweep with a shorter custom run", () => {
    const full = fullSweepConfig();
    const shorter = {
      ...full,
      decode: { ...full.decode, concurrencies: [1, 2] },
      quality: { profile: "default" as const },
    };
    expect(campaignsComparable(full, shorter)).toBe(false);
    expect(campaignDiffs(full, shorter)).toEqual(["decode.concurrencies", "quality.profile"]);
    expect(campaignDiffs(full, { ...full, reasoningEffort: "low" })).toEqual(["reasoningEffort"]);
  });

  it("reads the four headline numbers from the child jobs", () => {
    const headlines = headlinesFromJobs({
      decode: { results: [
        { promptType: "prose", concurrency: 1, aggregateDecodeTps: 40 },
        { promptType: "code", concurrency: 1, aggregateDecodeTps: 60 },
        { promptType: "prose", concurrency: 2, aggregateDecodeTps: 70 },
      ] },
      prefill: { results: [
        { targetTokens: 4096, prefillTps: 2000 },
        { targetTokens: 16384, prefillTps: 800 },
      ] },
      quality: { results: { overallPct: 81.5 } },
      tool: { summary: { finalScore: 66 } },
    });
    expect(headlines.decodeAgg).toBe(50);
    expect(headlines.prefillTps).toBe(800);
    expect(headlines.qualityPct).toBe(81.5);
    expect(headlines.toolScore).toBe(66);
    expect(headlines.tokensIn).toBeNull();
    expect(headlines.tokensOut).toBeNull();
  });

  it("sums prompt and completion tokens from the child jobs", () => {
    const tokens = campaignTokensFromJobs({
      decode: {
        config: { contextTokens: 0, thinking: true },
        results: [{
          concurrency: 1,
          totalPrefillTokens: 24,
          totalCompletionTokens: 400,
          streams: [{ prefillTokens: 24, completionTokens: 400 }],
        }],
      },
      prefill: {
        results: [{ targetTokens: 1024, promptTokens: 1042, completionTokens: 3, samples: 3 }],
      },
      quality: {
        results: {
          items: [
            { promptTokens: 17, completionTokens: 3 },
            { promptTokens: 40, completionTokens: 12 },
          ],
        },
      },
      toolDetail: {
        scenarios: [
          { raw: { prompt_tokens: 100, completion_tokens: 20 } },
          { raw: { prompt_tokens: 50, completion_tokens: 10 } },
        ],
      },
    });
    expect(tokens.tokensIn).toBe(24 + 1042 * 3 + 17 + 40 + 100 + 50);
    expect(tokens.tokensOut).toBe(400 + 3 * 3 + 3 + 12 + 20 + 10);
  });

  it("leaves campaign tokens unknown when a present job has no token counts", () => {
    expect(campaignTokensFromJobs({
      decode: { results: [{ concurrency: 1, aggregateDecodeTps: 40 }] },
      quality: { results: { overallPct: 80 } },
    })).toEqual({ tokensIn: null, tokensOut: null });
  });
});

describe("campaign runner", () => {
  const run = createCampaign({ sparkId: "s", port: 8000, modelId: "m", config: fullSweepConfig(), now: 1 });

  it("does not start when a benchmark is already running", async () => {
    let starts = 0;
    const done = await runCampaign(run, client({
      busy: async () => "decode",
      startDecode: async () => { starts += 1; return "d"; },
    }), { sleep: async () => {}, isStopped: () => false, onUpdate: () => {} });
    expect(done.status).toBe("failed");
    expect(done.error).toBe("busy:decode");
    expect(starts).toBe(0);
  });

  it("runs tool eval when the run targets a hosted provider", async () => {
    const hosted = createCampaign({ sparkId: "s", port: 8000, modelId: "openai/gpt-4o-mini", provider: "openrouter", config: fullSweepConfig(), now: 2 });
    let tool = 0;
    const done = await runCampaign(hosted, client({
      startToolEval: async () => { tool += 1; return "t"; },
    }), { sleep: async () => {}, isStopped: () => false, onUpdate: () => {} });
    expect(tool).toBe(1);
    expect(done.status).toBe("completed");
    expect(done.jobs.toolEval).toBe("t");
    expect(done.provider).toBe("openrouter");
  });

  it("skips a stage whose checkbox is off", async () => {
    const skipped = createCampaign({
      sparkId: "s",
      port: 8000,
      modelId: "m",
      config: { ...fullSweepConfig(), decode: { ...fullSweepConfig().decode, enabled: false } },
      now: 3,
    });
    const order: string[] = [];
    const done = await runCampaign(skipped, client({
      startDecode: async () => { order.push("decode"); return "d1"; },
      startPrefill: async () => { order.push("prefill"); return "p1"; },
      startQuality: async () => { order.push("quality"); return "q1"; },
      startToolEval: async () => { order.push("tool-eval"); return "t1"; },
    }), { sleep: async () => {}, isStopped: () => false, onUpdate: () => {} });
    expect(order).toEqual(["prefill", "quality", "tool-eval"]);
    expect(done.status).toBe("completed");
    expect(done.jobs.decode).toBeUndefined();
    expect(done.jobs).toEqual({ prefill: "p1", quality: "q1", toolEval: "t1" });
  });

  it("runs the four benchmarks in order and keeps their ids", async () => {
    const order: string[] = [];
    const done = await runCampaign(run, client({
      startDecode: async () => { order.push("decode"); return "d1"; },
      startPrefill: async () => { order.push("prefill"); return "p1"; },
      startQuality: async () => { order.push("quality"); return "q1"; },
      startToolEval: async () => { order.push("tool-eval"); return "t1"; },
    }), { sleep: async () => {}, isStopped: () => false, onUpdate: () => {} });
    expect(order).toEqual(["decode", "prefill", "quality", "tool-eval"]);
    expect(done.status).toBe("completed");
    expect(done.jobs).toEqual({ decode: "d1", prefill: "p1", quality: "q1", toolEval: "t1" });
    expect(done.headlines.decodeAgg).toBe(40);
  });

  it("stops the campaign when a stage fails and does not start the next one", async () => {
    let prefill = 0;
    const done = await runCampaign(run, client({
      pollDecode: async () => ({ status: "failed", error: "decode broke", job: null }),
      startPrefill: async () => { prefill += 1; return "p"; },
    }), { sleep: async () => {}, isStopped: () => false, onUpdate: () => {} });
    expect(done.status).toBe("failed");
    expect(done.error).toBe("decode broke");
    expect(prefill).toBe(0);
    expect(done.jobs.decode).toBe("d1");
  });

  it("leaves the current benchmark running when the campaign is stopped", async () => {
    let stop = false;
    const done = await runCampaign(run, client({
      startDecode: async () => {
        stop = true;
        return "d1";
      },
      pollDecode: async () => ({ status: "running", job: null }),
    }), { sleep: async () => {}, pollMs: 0, isStopped: () => stop, onUpdate: () => {} });
    expect(done.status).toBe("stopped");
    expect(done.jobs.decode).toBe("d1");
    expect(done.jobs.prefill).toBeUndefined();
  });
});
