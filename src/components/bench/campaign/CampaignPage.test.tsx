import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { makeSpark } from "../../../testing/fixtures";
import { flush, render } from "../../../testing/render";
import { CampaignPage } from "./CampaignPage";

vi.mock("../../../api/client", () => ({
  fetchToolEvalRuns: vi.fn(async () => ({ runs: [], active: null })),
  listDecodeBench: vi.fn(async () => ({ history: [], active: null })),
  listPrefillBench: vi.fn(async () => ({ history: [], active: null })),
  listQualityBench: vi.fn(async () => ({ history: [], active: null })),
}));

vi.mock("../../models/api", () => ({
  fetchModels: vi.fn(async () => ({ models: [] })),
}));

const targetState = vi.hoisted(() => ({
  sparkId: "spark-1",
  llmPort: 8888,
  modelId: "m" as string | null,
  engine: "vllm" as string | null,
  engineVersion: null as string | null,
  profileName: null as string | null,
  profileEngine: null as string | null,
  remoteTarget: null,
  provider: null as string | null,
  providerModel: null as { name: string } | null,
  providerCredential: null as boolean | null,
}));

vi.mock("../sparkdash/BenchTargetFrame", () => ({
  BenchTargetFrame: ({ children }: { children: (target: Record<string, unknown>) => ReactNode }) =>
    children({ ...targetState }),
}));

describe("Campaign long-context recall", () => {
  beforeEach(() => {
    localStorage.clear();
    targetState.modelId = "m";
    targetState.engine = "vllm";
    targetState.provider = null;
    targetState.providerModel = null;
    targetState.providerCredential = null;
  });

  it("lets a selected recall size be turned off", async () => {
    const { container } = render(<CampaignPage spark={makeSpark("spark-1")} />);
    await flush();
    const group = container.querySelector('[aria-label="Long-context recall"]');
    expect(group).toBeTruthy();
    const selected = [...(group?.querySelectorAll("button") ?? [])].find((button) => button.getAttribute("aria-pressed") === "true");
    expect(selected?.textContent).toMatch(/128/);
    act(() => { selected?.click(); });
    expect(selected?.getAttribute("aria-pressed")).toBe("false");
    expect([...(group?.querySelectorAll("button") ?? [])].every((button) => button.getAttribute("aria-pressed") === "false")).toBe(true);
  });

  it("puts an include checkbox on each campaign category", async () => {
    const { container } = render(<CampaignPage spark={makeSpark("spark-1")} />);
    await flush();
    for (const name of ["Decode", "Prefill", "Quality", "Long-context recall", "Tool Eval"]) {
      const box = container.querySelector(`input[type="checkbox"][aria-label="${name}"]`)
        ?? [...container.querySelectorAll("label")].find((label) => label.textContent?.includes(name))?.querySelector("input[type='checkbox']");
      expect(box, name).toBeTruthy();
      expect((box as HTMLInputElement).checked).toBe(true);
    }
  });

  it("unchecking Long-context recall turns the size chips off", async () => {
    const { container } = render(<CampaignPage spark={makeSpark("spark-1")} />);
    await flush();
    const recall = [...container.querySelectorAll("label")].find((label) => label.textContent?.includes("Long-context recall"))?.querySelector("input[type='checkbox']") as HTMLInputElement | null;
    expect(recall?.checked).toBe(true);
    act(() => { recall?.click(); });
    expect(recall?.checked).toBe(false);
    const group = container.querySelector('[aria-label="Long-context recall"]');
    expect([...(group?.querySelectorAll("button") ?? [])].every((button) => button.getAttribute("aria-pressed") === "false")).toBe(true);
  });

  it("keeps Tool Eval available when the campaign targets a hosted provider", async () => {
    targetState.provider = "opencode-go";
    targetState.modelId = "deepseek-v4.1-flash";
    targetState.engine = "opencode-go";
    targetState.providerModel = { name: "DeepSeek V4.1 Flash" };
    targetState.providerCredential = true;
    const { container } = render(<CampaignPage spark={makeSpark("spark-1")} />);
    await flush();
    const box = container.querySelector(`input[type="checkbox"][aria-label="Tool Eval"]`) as HTMLInputElement | null;
    expect(box).toBeTruthy();
    expect(box?.disabled).toBe(false);
    expect(box?.checked).toBe(true);
  });
});
