import { describe, expect, it } from "vitest";
import type { RigMarkBenchJob } from "../../../api/types";
import { formatRigmarkRate, rigmarkLaneMedian, rigmarkModeLabel, rigmarkProtocolNumber, rigmarkReceiptCell } from "./rigmarkHistory";

function job(overrides: Partial<RigMarkBenchJob> = {}): RigMarkBenchJob {
  return {
    benchId: "rm-1",
    sparkId: "spark-1",
    status: "completed",
    startedAt: 1,
    completedAt: 2,
    config: {
      port: 8888,
      modelId: "fixture-model",
      protocol: 5,
      generator: "varied-v1",
      comparisonId: "sparkmodelbench-v1",
      trial: "sparkdash-fixture-trial",
      seed: 20260905,
      maxTokens: 8192,
      lanes: ["code", "prose", "structured"],
      thinkings: [true],
      efforts: ["low"],
      temperatures: [0],
      cells: [{ thinking: true, effort: "low", temperature: 0, protocol5: true }],
    },
    progress: {
      completedSamples: 15,
      totalSamples: 15,
      currentCell: null,
      currentLane: null,
      currentRun: null,
      message: "Done",
      liveTps: null,
    },
    results: [{
      thinking: true,
      effort: "low",
      temperature: 0,
      protocol5: true,
      lanes: {
        code: {
          decodeTps: { median: 97.6, minimum: 94, maximum: 106 },
          timeToLastOutputSeconds: { median: 2.1, minimum: 2, maximum: 2.3 },
          gate: { passed: 5, total: 5 },
          outputTokens: [20, 21, 22, 23, 24],
          flagRejected: false,
        },
        prose: {
          decodeTps: { median: 104.1, minimum: 88, maximum: 119 },
          timeToLastOutputSeconds: { median: 2.4, minimum: 2.2, maximum: 2.6 },
          gate: { passed: 5, total: 5 },
          outputTokens: [20, 21, 22, 23, 24],
          flagRejected: false,
        },
      },
      samples: [],
    }],
    error: null,
    durationMs: 1000,
    ...overrides,
  };
}

describe("rigmarkHistory", () => {
  it("reads saved code and prose medians and a compact mode label", () => {
    const receipt = rigmarkReceiptCell(job());
    expect(formatRigmarkRate(rigmarkLaneMedian(receipt, "code"))).toBe("97.6 tok/s");
    expect(formatRigmarkRate(rigmarkLaneMedian(receipt, "prose"))).toBe("104.1 tok/s");
    expect(rigmarkModeLabel(job())).toBe("on · low · 0 · 8,192");
    expect(rigmarkProtocolNumber(job())).toBe(5);
  });

  it("backfills a missing lane median from the saved samples", () => {
    const saved = job({
      results: [{
        thinking: true,
        effort: "medium",
        temperature: 0,
        protocol5: false,
        lanes: {
          code: {
            decodeTps: { median: null, minimum: null, maximum: null },
            timeToLastOutputSeconds: { median: null, minimum: null, maximum: null },
            gate: { passed: 0, total: 2 },
            outputTokens: [],
            flagRejected: false,
          },
        },
        samples: [
          {
            kind: "code", run: 1, prompt: "a", nonce: "1", output: "x", decodeTps: 90, completionTokens: 10,
            timeToLastOutputMs: 1000, finishReason: "stop", streamDoneMarker: true, gate: { valid: true },
            wiring: "protocol5-effort", flagStatus: "accepted", flagRejections: [], error: null,
          },
          {
            kind: "code", run: 2, prompt: "b", nonce: "2", output: "y", decodeTps: 100, completionTokens: 10,
            timeToLastOutputMs: 1000, finishReason: "stop", streamDoneMarker: true, gate: { valid: true },
            wiring: "protocol5-effort", flagStatus: "accepted", flagRejections: [], error: null,
          },
          {
            kind: "prose", run: 1, prompt: "c", nonce: "3", output: "z", decodeTps: 110, completionTokens: 10,
            timeToLastOutputMs: 1000, finishReason: "stop", streamDoneMarker: true, gate: { valid: true },
            wiring: "protocol5-effort", flagStatus: "accepted", flagRejections: [], error: null,
          },
        ],
      }],
    });
    const receipt = rigmarkReceiptCell(saved);
    expect(rigmarkLaneMedian(receipt, "code")).toBe(95);
    expect(rigmarkLaneMedian(receipt, "prose")).toBe(110);
  });

  it("backfills mode from cells when a saved run has no max-token or sampling arrays", () => {
    const saved = job({
      config: {
        port: 8888,
        modelId: "fixture-model",
        protocol: 5,
        generator: "varied-v1",
        comparisonId: "sparkmodelbench-v1",
        trial: "old",
        seed: 20260905,
        maxTokens: 0,
        lanes: ["code"],
        thinkings: [],
        efforts: [],
        temperatures: [],
        cells: [{ thinking: true, effort: "high", temperature: 0, protocol5: false }],
      },
    });
    expect(rigmarkModeLabel(saved)).toBe("on · high · 0 · 8,192");
  });
});
