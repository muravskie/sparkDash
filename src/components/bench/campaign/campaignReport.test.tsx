import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fetchToolEvalResult, fetchToolEvalRun, getDecodeBench, getPrefillBench, getQualityBench } from "../../../api/client";
import { flush, render } from "../../../testing/render";
import { createCampaign, fullSweepConfig, type CampaignRun } from "./campaign";
import { CampaignMatrix, CampaignReport } from "./campaignReport";
import { listCampaigns, upsertCampaign } from "./campaignStore";
import { resetBenchArchive, setBenchArchived } from "../sparkdash/benchArchive";

vi.mock("../../../api/client", () => ({
  getDecodeBench: vi.fn(),
  getPrefillBench: vi.fn(),
  getQualityBench: vi.fn(),
  fetchToolEvalRun: vi.fn(),
  fetchToolEvalResult: vi.fn(),
}));

function campaign(startedAt: number, suffix: string): CampaignRun {
  const run = createCampaign({
    sparkId: "s",
    port: 8000,
    modelId: suffix,
    label: suffix,
    config: fullSweepConfig(),
    now: startedAt,
  });
  run.status = "completed";
  run.engine = "vLLM 0.19.0-extra-long-name";
  run.jobs = { decode: `d-${suffix}`, prefill: `p-${suffix}`, quality: `q-${suffix}`, toolEval: `t-${suffix}` };
  run.headlines = {
    decodeAgg: 30,
    prefillTps: 900,
    qualityPct: 81,
    toolScore: 66,
    decodeLevels: [
      { type: "code", concurrency: 1, aggregate: suffix === "new" ? 22 : 12 },
      { type: "prose", concurrency: 1, aggregate: suffix === "new" ? 18 : 11 },
      { type: "json", concurrency: 1, aggregate: suffix === "new" ? 16 : 9 },
    ],
    prefillRows: [{ tokens: 1024, tps: suffix === "new" ? 500 : 400 }],
  };
  return run;
}

describe("Campaign table", () => {
  beforeEach(() => {
    localStorage.clear();
    resetBenchArchive();
    vi.mocked(getDecodeBench).mockImplementation(async (_spark, benchId) => ({
      results: [{
        promptType: "structured",
        concurrency: 1,
        aggregateDecodeTps: String(benchId).endsWith("new") ? 20 : 10,
        meanDecodeTps: 9,
        meanTtftMs: 100,
        error: null,
        totalPrefillTokens: 100,
        totalCompletionTokens: 40,
        streams: [{ prefillTokens: 100, completionTokens: 40 }],
      }],
      startedAt: 0,
      completedAt: 1000,
    }) as never);
    vi.mocked(getPrefillBench).mockImplementation(async (_spark, benchId) => ({
      results: [{ targetTokens: 1024, prefillTps: String(benchId).endsWith("new") ? 500 : 400, ttftMs: 50, error: null, promptTokens: 1024, completionTokens: 3, samples: 1 }],
      startedAt: 0,
      completedAt: 2000,
    }) as never);
    vi.mocked(getQualityBench).mockImplementation(async () => ({
      config: { longSizes: [131072] },
      results: {
        categories: { arith: { passed: 3, total: 4, scored: 4, pct: 75, errors: 0, meanCompletionTokens: 1, hitMaxTokens: 0 } },
        items: [{ promptTokens: 20, completionTokens: 5 }],
      },
      startedAt: 0,
      completedAt: 3000,
    }) as never);
    vi.mocked(fetchToolEvalRun).mockImplementation(async () => ({
      run: { summary: { finalScore: 66, rating: "ok", deployability: 1, responsiveness: 2, counts: { pass: 3, partial: 1, fail: 0, other: 0 } }, startedAt: 0, finishedAt: 4000 },
    }) as never);
    vi.mocked(fetchToolEvalResult).mockImplementation(async () => ({
      result: { scores: { categories: { A: { name: "Tool selection", percent: 80 } }, scenario_results: [{ scenario_id: "TC-01", status: "pass", prompt_tokens: 50, completion_tokens: 10 }] } },
    }) as never);
  });

  it("uses one column per campaign and the same detailed rows", async () => {
    const older = campaign(1_000, "old");
    const newer = campaign(2_000, "new");
    const { container } = render(<CampaignMatrix runs={[older, newer]} focusId={older.id} onFocus={() => {}} />);
    await flush();
    await flush();
    const text = container.textContent ?? "";
    const heads = [...container.querySelectorAll(".campaign-colhead")].map((node) => node.textContent);
    expect(heads.slice(0, 2)).toEqual(["1", "2"]);
    expect(text).toContain("Code ×1");
    expect(text).toContain("Prose ×1");
    expect(text).toContain("JSON ×1");
    expect(text).toContain("Archive");
    expect(text).toContain("Tokens In/Out");
    expect(text).toContain("Prefill 1k");
    const headers = [...container.querySelectorAll(".campaign-roster thead th")].map((node) => node.textContent);
    expect(headers.slice(headers.indexOf("Status"), headers.indexOf("Status") + 3)).toEqual(["Status", "Tokens In/Out", "Archive"]);
    expect(text).toContain("1,194 / 58");
    expect(text).toContain("12.0");
    expect(text).toContain("22.0");
    expect(text).toContain("11.0");
    expect(text).toContain("18.0");
    expect(text).toContain("9.0");
    expect(text).toContain("16.0");
    expect(text).toContain("81.0");
    expect(text).toContain("66.0");
    expect(container.querySelector(".campaign-engine")?.textContent).toHaveLength(25);
    expect(container.querySelector(".campaign-engine")?.getAttribute("title")).toBe("vLLM 0.19.0-extra-long-name");
    expect(text).toMatch(/\d{2}\/\d{2} \d{2}:\d{2}/);
    expect(text).toContain("Structured ×1");
    expect(text).toContain("10.0");
    expect(text).toContain("20.0");
    expect(text).toContain("1k");
    expect(text).toContain("Arithmetic chain");
    expect(text).toContain("3/4");
    expect(text).toContain("Tool selection");
    expect(text).toContain("80.0");
    const sections = [...container.querySelectorAll("details")].map((node) => node.querySelector("summary")?.textContent ?? "");
    expect(sections[0]?.trim()).toBe("Decode");
    expect(sections.every((label) => !/\d/.test(label))).toBe(true);
    const decodeTable = container.querySelector("details table");
    const lastRow = decodeTable?.querySelector("tbody tr:last-child")?.textContent ?? "";
    expect(lastRow).toContain("Time");
    expect(lastRow).toContain("1s");
    expect(sections.some((label) => label.includes("Decode"))).toBe(true);
    expect(sections.some((label) => label.includes("Prefill"))).toBe(true);
    expect(sections.some((label) => label.includes("Quality"))).toBe(true);
    expect(sections.some((label) => label.includes("Tool Eval"))).toBe(true);
    const decode = container.querySelector("details");
    expect(decode?.open).toBe(true);
    act(() => { decode?.querySelector("summary")?.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    expect(decode?.open).toBe(false);
  });

  it("keeps original campaign numbers when an archived row is hidden", async () => {
    const older = campaign(1_000, "old");
    const newer = campaign(2_000, "new");
    setBenchArchived("campaign", older.id, true);
    const { container } = render(<CampaignMatrix runs={[newer]} ordinals={[2]} focusId={newer.id} onFocus={() => {}} />);
    await flush();
    await flush();
    const rosterNums = [...container.querySelectorAll(".campaign-roster tbody tr td:first-child")].map((node) => node.textContent);
    expect(rosterNums).toEqual(["2"]);
    const heads = [...container.querySelectorAll(".campaign-colhead")].map((node) => node.textContent);
    expect(heads.slice(0, 1)).toEqual(["2"]);
    expect([...container.querySelectorAll(".campaign-roster tbody tr")].map((row) => row.textContent).join(" ")).not.toContain("old");
    expect(container.querySelector(".campaign-roster tbody")?.textContent).toContain("new");
  });

  it("backfills Tokens In/Out onto a saved campaign from its child jobs", async () => {
    const run = campaign(1_000, "old");
    upsertCampaign(run);
    expect(listCampaigns()[0]?.headlines.tokensIn ?? null).toBeNull();
    const { container } = render(<CampaignMatrix runs={[run]} focusId={run.id} onFocus={() => {}} />);
    await flush();
    await flush();
    expect(container.querySelector(".campaign-roster tbody")?.textContent).toContain("1,194 / 58");
    expect(listCampaigns()[0]?.headlines.tokensIn).toBe(1194);
    expect(listCampaigns()[0]?.headlines.tokensOut).toBe(58);
  });

  it("makes the detailed sections collapsible", async () => {
    const run = campaign(1_000, "old");
    const { container } = render(<CampaignReport run={run} view="detailed" />);
    await flush();
    await flush();
    const sections = [...container.querySelectorAll("details")];
    expect(sections).toHaveLength(4);
    expect(sections.every((node) => node.open)).toBe(true);
  });
});
