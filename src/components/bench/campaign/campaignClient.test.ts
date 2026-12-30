import { beforeEach, describe, expect, it, vi } from "vitest";
import { startQualityBench, startToolEvalRun } from "../../../api/client";
import { createCampaign, fullSweepConfig } from "./campaign";
import { campaignClient } from "./campaignClient";

vi.mock("../../../api/client", () => ({
  fetchToolEvalResult: vi.fn(),
  fetchToolEvalRun: vi.fn(),
  fetchToolEvalRuns: vi.fn(),
  getDecodeBench: vi.fn(),
  getPrefillBench: vi.fn(),
  getQualityBench: vi.fn(),
  listDecodeBench: vi.fn(),
  listPrefillBench: vi.fn(),
  listQualityBench: vi.fn(),
  startDecodeBench: vi.fn(),
  startPrefillBench: vi.fn(),
  startQualityBench: vi.fn(),
  startToolEvalRun: vi.fn(),
}));

describe("campaign quality start", () => {
  beforeEach(() => {
    vi.mocked(startQualityBench).mockResolvedValue({ benchId: "q1" } as Awaited<ReturnType<typeof startQualityBench>>);
  });

  it("omits long-context recall when the campaign has no size selected", async () => {
    const run = createCampaign({
      sparkId: "s",
      port: 8000,
      modelId: "m",
      config: { ...fullSweepConfig(), quality: { profile: "full", longSizes: [], longItems: 3 } },
      now: 1,
    });
    await campaignClient().startQuality(run);
    const body = vi.mocked(startQualityBench).mock.calls[0][1];
    expect(body.categories).not.toContain("long");
    expect(body.longSizes).toBeUndefined();
  });

  it("omits long-context recall when the recall checkbox is off", async () => {
    const run = createCampaign({
      sparkId: "s",
      port: 8000,
      modelId: "m",
      config: { ...fullSweepConfig(), quality: { profile: "full", longRecall: false, longSizes: [131072], longItems: 3 } },
      now: 1,
    });
    await campaignClient().startQuality(run);
    const body = vi.mocked(startQualityBench).mock.calls[0][1];
    expect(body.categories).not.toContain("long");
    expect(body.longSizes).toBeUndefined();
  });

  it("tells a sprint run to skip recall with an empty size list", async () => {
    const run = createCampaign({
      sparkId: "s",
      port: 8000,
      modelId: "m",
      config: { ...fullSweepConfig(), preset: "sprint", quality: { profile: "sprint", longSizes: [], longItems: 3 } },
      now: 1,
    });
    await campaignClient().startQuality(run);
    const body = vi.mocked(startQualityBench).mock.calls[0][1];
    expect(body.suite).toBe("sprint");
    expect(body.longSizes).toEqual([]);
    expect(body.categories).not.toContain("long");
  });
});

describe("campaign tool eval start", () => {
  beforeEach(() => {
    vi.mocked(startToolEvalRun).mockResolvedValue({ run: { id: "t1" } } as Awaited<ReturnType<typeof startToolEvalRun>>);
  });

  it("asks the server to fill the hosted provider URL and key", async () => {
    const run = createCampaign({
      sparkId: "s",
      port: 8000,
      modelId: "deepseek-v4.1-flash",
      provider: "opencode-go",
      config: fullSweepConfig(),
      now: 1,
    });
    await campaignClient().startToolEval(run);
    const body = vi.mocked(startToolEvalRun).mock.calls[0][1];
    expect(body.provider).toBe("opencode-go");
    expect(body.modelId).toBe("deepseek-v4.1-flash");
    expect(body.options.model).toBe("deepseek-v4.1-flash");
    expect(body.options["base-url"]).toBeUndefined();
    expect(body.options["api-key"]).toBeUndefined();
    expect(body.useSavedKey).toBe(false);
  });
});
