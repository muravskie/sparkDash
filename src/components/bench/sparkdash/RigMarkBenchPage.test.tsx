import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { makeSpark } from "../../../testing/fixtures";
import { flush, render } from "../../../testing/render";
import { listRigMarkBench, startRigMarkBench } from "../../../api/client";
import type { RigMarkBenchJob } from "../../../api/types";
import { RigMarkBenchPage } from "./RigMarkBenchPage";

vi.mock("../../../api/client", () => ({
  listRigMarkBench: vi.fn(),
  startRigMarkBench: vi.fn(),
  getRigMarkBench: vi.fn(),
  cancelRigMarkBench: vi.fn(),
  clearRigMarkBenchHistory: vi.fn(),
}));

vi.mock("../../models/api", () => ({
  fetchModels: vi.fn(async () => ({ models: [] })),
}));

const targetState = vi.hoisted(() => ({
  sparkId: "spark-1",
  sparkName: "Spark spark-1",
  llmPort: 8888,
  modelId: "fixture-model" as string | null,
  contextLength: null as number | null,
  remoteTarget: null,
  engine: "vllm" as string | null,
  engineVersion: null as string | null,
  profileName: null as string | null,
  profileEngine: null as string | null,
  posture: null,
  shareImage: false,
  liveTps: null as number | null,
  provider: null as string | null,
  providerModel: null as { id: string; name: string; context?: string | null } | null,
  providerCredential: null as boolean | null,
}));

vi.mock("./BenchTargetFrame", () => ({
  BenchTargetFrame: ({ children }: { children: (target: Record<string, unknown>) => ReactNode }) =>
    children({ ...targetState }),
}));

const defaults = {
  protocol: 6,
  lanes: ["code", "prose", "structured"] as Array<"code" | "prose" | "structured">,
  temperatures: [0, 0.2, 0.7, 1],
  defaultTemperatures: [0],
  defaultThinkings: [true],
  defaultEfforts: ["low"] as Array<"" | "low" | "medium" | "high" | "xhigh">,
  maxTokens: 8192,
  seed: 20260905,
  comparisonId: "sparkmodelbench-v1",
};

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
      protocol: 6,
      generator: "varied-v1",
      comparisonId: "sparkmodelbench-v1",
      trial: "sparkdash-fixture-trial",
      seed: 20260905,
      maxTokens: 8192,
      lanes: ["code", "prose", "structured"],
      thinkings: [true],
      efforts: ["low"],
      temperatures: [0],
      cells: [{ thinking: true, effort: "low", temperature: 0, receipt: true, protocol5: false }],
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
      receipt: true,
      protocol5: false,
      lanes: {
        code: {
          decodeTps: { median: 40, minimum: 38, maximum: 42 },
          timeToLastOutputSeconds: { median: 2.1, minimum: 2, maximum: 2.3 },
          gate: { passed: 5, total: 5 },
          outputTokens: [20, 21, 22, 23, 24],
          flagRejected: true,
        },
        prose: {
          decodeTps: { median: 104.1, minimum: 88, maximum: 119 },
          timeToLastOutputSeconds: { median: 2.4, minimum: 2.2, maximum: 2.6 },
          gate: { passed: 5, total: 5 },
          outputTokens: [20, 21, 22, 23, 24],
          flagRejected: false,
        },
        structured: {
          decodeTps: { median: 188.4, minimum: 180, maximum: 196 },
          timeToLastOutputSeconds: { median: 1.6, minimum: 1.5, maximum: 1.8 },
          gate: { passed: 5, total: 5 },
          outputTokens: [20, 21, 22, 23, 24],
          flagRejected: false,
        },
      },
      samples: [{
        kind: "code",
        run: 1,
        prompt: "task",
        nonce: "abc",
        output: "answer",
        decodeTps: 40,
        completionTokens: 20,
        timeToLastOutputMs: 2100,
        finishReason: "stop",
        streamDoneMarker: true,
        gate: { valid: true },
        wiring: "kwargs-effort",
        flagStatus: "fallback",
        flagRejections: [{ wiring: "protocol5-effort", error: "HTTP 400 unknown field reasoning_effort" }],
        error: null,
      }],
    }],
    error: null,
    durationMs: 1000,
    ...overrides,
  };
}

describe("RigMarkBenchPage", () => {
  beforeEach(() => {
    localStorage.clear();
    targetState.contextLength = null;
    targetState.providerModel = null;
    vi.mocked(listRigMarkBench).mockResolvedValue({ active: null, last: null, history: [], defaults });
    vi.mocked(startRigMarkBench).mockResolvedValue({ ...job(), status: "running", results: [] });
  });

  it("opens on the Protocol 6 cell and includes High in the effort pills", async () => {
    const { container } = render(<RigMarkBenchPage spark={makeSpark("spark-1")} />);
    await flush();
    expect(container.textContent).toContain("This selection is a Protocol 6 receipt");
    const lanes = container.querySelector('[aria-label="Lanes"]');
    expect([...(lanes?.querySelectorAll("button") ?? [])].every((button) => button.getAttribute("aria-pressed") === "true")).toBe(true);
    const thinking = container.querySelector('[aria-label="Thinking"]');
    const thinkingButtons = [...(thinking?.querySelectorAll("button") ?? [])];
    expect(thinkingButtons.find((button) => button.textContent === "With thinking")?.getAttribute("aria-pressed")).toBe("true");
    expect(thinkingButtons.find((button) => button.textContent === "Without thinking")?.getAttribute("aria-pressed")).toBe("false");
    const effort = container.querySelector('[aria-label="Reasoning effort"]');
    const effortButtons = [...(effort?.querySelectorAll("button") ?? [])];
    expect(effortButtons.map((button) => button.textContent)).toEqual(["Model default", "Low", "Medium", "High", "Extra high"]);
    expect(effortButtons.find((button) => button.textContent === "Low")?.getAttribute("aria-pressed")).toBe("true");
    expect(effortButtons.find((button) => button.textContent === "High")?.getAttribute("aria-pressed")).toBe("false");
    const temps = container.querySelector('[aria-label="Temperature"]');
    const tempButtons = [...(temps?.querySelectorAll("button") ?? [])];
    expect(tempButtons.find((button) => button.textContent === "0")?.getAttribute("aria-pressed")).toBe("true");
    expect(tempButtons.find((button) => button.textContent === "0.7")?.getAttribute("aria-pressed")).toBe("false");
    const cap = container.querySelector('select[aria-label="Max tokens"]') as HTMLSelectElement;
    expect(cap.value).toBe("8192");
    expect([...cap.options].map((option) => option.value)).toContain("16384");
  });

  it("starts the Protocol 6 defaults", async () => {
    const { container } = render(<RigMarkBenchPage spark={makeSpark("spark-1")} />);
    await flush();
    const run = [...container.querySelectorAll("button")].find((button) => button.textContent === "Run RigMark")!;
    await act(async () => { run.click(); });
    expect(startRigMarkBench).toHaveBeenCalledWith("spark-1", expect.objectContaining({
      lanes: ["code", "prose", "structured"],
      thinkings: [true],
      efforts: ["low"],
      temperatures: [0],
      maxTokens: 8192,
    }));
  });

  it("labels a non-8192 cap as a sweep and sends the selected max tokens", async () => {
    const { container } = render(<RigMarkBenchPage spark={makeSpark("spark-1")} />);
    await flush();
    const cap = container.querySelector('select[aria-label="Max tokens"]') as HTMLSelectElement;
    await act(async () => {
      cap.value = "16384";
      cap.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(container.textContent).toContain("This selection is a sweep");
    const run = [...container.querySelectorAll("button")].find((button) => button.textContent === "Run RigMark")!;
    await act(async () => { run.click(); });
    expect(startRigMarkBench).toHaveBeenCalledWith("spark-1", expect.objectContaining({
      maxTokens: 16384,
    }));
  });

  it("caps the picklist at the model context and clamps the default when 8,192 does not fit", async () => {
    targetState.contextLength = 4096;
    const { container } = render(<RigMarkBenchPage spark={makeSpark("spark-1")} />);
    await flush();
    const cap = container.querySelector('select[aria-label="Max tokens"]') as HTMLSelectElement;
    expect(cap.value).toBe("3584");
    expect([...cap.options].map((option) => Number(option.value)).every((value) => value <= 3584)).toBe(true);
    expect(container.textContent).toContain("This selection is a sweep");
  });

  it("labels a thinking-off comparison as a sweep on the same fifteen-sample lanes", async () => {
    const { container } = render(<RigMarkBenchPage spark={makeSpark("spark-1")} />);
    await flush();
    const without = [...container.querySelectorAll("button")].find((button) => button.textContent === "Without thinking")!;
    act(() => { without.click(); });
    expect(container.textContent).toContain("This selection is a sweep");
    expect(container.textContent).toContain("2 cells · 30 requests");
  });

  it("shows a flag-rejection banner when the engine refused thinking or effort flags", async () => {
    vi.mocked(listRigMarkBench).mockResolvedValue({ active: null, last: job(), history: [job()], defaults });
    const { container } = render(<RigMarkBenchPage spark={makeSpark("spark-1")} />);
    await flush();
    const banner = container.querySelector('[role="status"]');
    expect(banner?.textContent).toContain("did not keep the requested thinking or effort flags");
    expect(banner?.textContent).toContain("HTTP 400 unknown field reasoning_effort");
    expect(container.textContent).toContain("Protocol 6");
    expect(container.textContent).toContain("flags rejected");
  });

  it("lists history Code, Prose, and Structured with a compact Mode and no trial subline", async () => {
    vi.mocked(listRigMarkBench).mockResolvedValue({ active: null, last: job(), history: [job()], defaults });
    const { container } = render(<RigMarkBenchPage spark={makeSpark("spark-1")} />);
    await flush();
    const history = [...container.querySelectorAll(".bp-table")].at(-1);
    const headers = [...(history?.querySelectorAll("th") ?? [])].map((cell) => cell.textContent);
    expect(headers).toEqual(expect.arrayContaining(["Mode", "Code", "Prose", "Structured"]));
    expect(headers.indexOf("Structured")).toBe(headers.indexOf("Prose") + 1);
    expect(history?.textContent).toContain("on · low · 0 · 8,192");
    expect(history?.textContent).toContain("40.0 tok/s");
    expect(history?.textContent).toContain("104.1 tok/s");
    expect(history?.textContent).toContain("188.4 tok/s");
    expect(history?.textContent).not.toContain("trial sparkdash-fixture-trial");
  });

  it("keeps a saved Protocol 5 receipt labeled Protocol 5", async () => {
    const saved = job({
      config: {
        ...job().config,
        protocol: 5,
        cells: [{ thinking: true, effort: "low", temperature: 0, protocol5: true }],
      },
      results: [{ ...job().results[0], receipt: undefined, protocol5: true }],
    });
    vi.mocked(listRigMarkBench).mockResolvedValue({ active: null, last: saved, history: [saved], defaults });
    const { container } = render(<RigMarkBenchPage spark={makeSpark("spark-1")} />);
    await flush();
    expect(container.textContent).toContain("Protocol 5");
  });

  it("left-aligns the results table headers with the lane values", async () => {
    vi.mocked(listRigMarkBench).mockResolvedValue({ active: null, last: job(), history: [job()], defaults });
    const { container } = render(<RigMarkBenchPage spark={makeSpark("spark-1")} />);
    await flush();
    const results = container.querySelector(".bp-card .bp-table");
    expect(results?.querySelector("th")?.textContent).toBe("Lanes");
    expect(results?.classList.contains("bp-table")).toBe(true);
  });
});
