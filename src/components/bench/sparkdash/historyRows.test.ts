import { describe, expect, it } from "vitest";
import type { DecodeBenchJob, PrefillBenchJob, QualityBenchJob } from "../../../api/types";
import { decodeHistoryRow, filterHistoryByPort, prefillHistoryRow, qualityHistoryRow } from "./historyRows";

const level = (concurrency: number, agg: number, mean: number) =>
  ({
    concurrency,
    aggregateDecodeTps: agg,
    meanDecodeTps: mean,
    totalDecodeTokens: 100,
    totalCompletionTokens: 100,
    model: "m",
  }) as unknown as DecodeBenchJob["results"][number];

describe("history rows", () => {
  it("decode picks the peak aggregate level", () => {
    const job = {
      benchId: "d1",
      startedAt: 1,
      status: "completed",
      config: { concurrencies: [1, 4], modelId: "qwen" },
      results: [level(1, 30, 30), level(4, 90, 25)],
    } as unknown as DecodeBenchJob;
    const row = decodeHistoryRow(job);
    expect(row.headline).toBe("90.0 tok/s");
    expect(row.detail).toBe("peak at ×4 · 30.0/stream at ×1 · temp 0 · thinking off · effort 0");
    expect(row.label).toBe("×1, 4");
    expect(row.model).toBe("qwen");
  });

  it("decode history keeps the registry engine when the probe only named vllm", () => {
    const job = {
      benchId: "d5",
      startedAt: 1,
      status: "completed",
      config: { concurrencies: [1], modelId: "qwen" },
      results: [level(1, 30, 30)],
      engine: { record: { backend: "vllm", engineVersion: null } },
    } as unknown as DecodeBenchJob;
    expect(decodeHistoryRow(job).detail).toContain("vLLM");
    expect(decodeHistoryRow(job, undefined, "spark.cu v11-lossless 5776b4a").detail).toContain("spark.cu v11-lossless 5776b4a");
    expect(decodeHistoryRow(job, undefined, "spark.cu v11-lossless 5776b4a").detail).not.toContain("vLLM");
  });

  it("lists prompt types on the decode history label, including a single older promptType", () => {
    const multi = decodeHistoryRow({
      benchId: "d3",
      startedAt: 1,
      status: "completed",
      config: { concurrencies: [1, 2], modelId: "qwen", promptTypes: ["code", "prose"], promptType: "prose" },
      results: [level(1, 30, 30)],
    } as unknown as DecodeBenchJob);
    expect(multi.label).toBe("Prose, Code · ×1, 2");
    const legacy = decodeHistoryRow({
      benchId: "d4",
      startedAt: 1,
      status: "completed",
      config: { concurrencies: [1], modelId: "qwen", promptType: "json" },
      results: [level(1, 10, 10)],
    } as unknown as DecodeBenchJob);
    expect(legacy.label).toBe("JSON · ×1");
  });

  it("decode names the start context only when one was set", () => {
    const job = (contextTokens?: number) =>
      ({
        benchId: "d3",
        startedAt: 1,
        status: "completed",
        config: { concurrencies: [4], modelId: "qwen", ...(contextTokens ? { contextTokens } : {}) },
        results: [level(4, 90, 25)],
      }) as unknown as DecodeBenchJob;
    expect(decodeHistoryRow(job(131072)).detail).toBe("peak at ×4 · temp 0 · thinking off · effort 0 · 128k start ctx");
    expect(decodeHistoryRow(job()).detail).not.toContain("start ctx");
  });

  it("decode shows a dash when nothing decoded", () => {
    const job = {
      benchId: "d2",
      startedAt: 1,
      status: "failed",
      config: { concurrencies: [1], modelId: null },
      results: [{ ...level(1, 0, 0), totalDecodeTokens: 0, totalCompletionTokens: 0, model: null }],
    } as unknown as DecodeBenchJob;
    expect(decodeHistoryRow(job).headline).toBe("—");
  });

  it("prefill picks the fastest size", () => {
    const job = {
      benchId: "p1",
      startedAt: 1,
      status: "completed",
      config: { contextSizes: [4096, 16384], modelId: "m" },
      results: [
        { targetTokens: 4096, prefillTps: 1000, model: "m" },
        { targetTokens: 16384, prefillTps: 800, model: "m" },
      ],
    } as unknown as PrefillBenchJob;
    const row = prefillHistoryRow(job);
    expect(row.headline).toBe("1000.0 tok/s");
    expect(row.detail).toBe("best at 4k");
  });

  it("quality reports the overall score and label", () => {
    const job = {
      benchId: "q1",
      startedAt: 1,
      status: "completed",
      config: { label: "fp4 KV", modelId: "m", profile: "default" },
      results: { overallPct: 71.234, overallCi: [66.1, 75.9], categories: { qa: {}, code: {} } },
    } as unknown as QualityBenchJob;
    const row = qualityHistoryRow(job);
    expect(row.headline).toBe("71.2%");
    expect(row.label).toBe("fp4 KV");
    expect(row.detail).toBe("2 categories · 66.1–75.9 · suite v1 · scoring v1");
    expect(row.port).toBeNull();
    // WP1: a partial run (custom categories, or saved before profiles) carries no headline.
    const partial = { ...job, config: { label: "qa only", modelId: "m", categories: ["qa"] } } as unknown as QualityBenchJob;
    expect(qualityHistoryRow(partial).headline).toBe("—");
    expect(qualityHistoryRow(partial).detail).toBe("2 categories · suite v1 · scoring v1");
  });

  it("keeps the port on a quality row and can narrow to one port", () => {
    const job = {
      benchId: "q2",
      startedAt: 1,
      status: "completed",
      config: { label: "port", modelId: "m", port: 8001 },
      results: { overallPct: 1, categories: {} },
    } as unknown as QualityBenchJob;
    expect(qualityHistoryRow(job).port).toBe(8001);
    const rows = [
      { config: { port: 8000 } },
      { config: { port: 8001 } },
      { config: { port: 8001 } },
    ];
    expect(filterHistoryByPort(rows, "all", 8000)).toHaveLength(3);
    expect(filterHistoryByPort(rows, "port", 8001)).toHaveLength(2);
  });
});
