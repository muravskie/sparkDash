import { afterEach, describe, expect, it, vi } from "vitest";
import { HISTORY_KEY, type Conversation } from "./conversations";
import { defaults } from "./types";
import { REPLAY_HISTORY_KEY, type ReplayRun } from "./replays";
import "./view";
import type { Playground } from "./view";

const defaultsResponse = {
  model_id: "fixture-model",
  engine: "vllm",
  engine_defaults: { temperature: 0.6, top_p: 0.8 },
  engine_source: "Live engine default_sampling_params",
  model_defaults: {},
  model_source: "Not available",
  template_defaults: { enable_thinking: true, reasoning_effort: "low" },
  template_overrides: {},
  template_source: "Not reported",
};

function replayRun(id: string, extras: Partial<ReplayRun> = {}): ReplayRun {
  return {
    id,
    modelId: "fixture-model",
    conversationId: "conv-1",
    at: 1_700_000_000_000,
    user: `Prompt ${id}`,
    system: "",
    temperature: "",
    top_p: "",
    max_tokens: 128,
    thinkingEnabled: null,
    effortLabel: "Default",
    request: { messages: [{ role: "user", content: `Prompt ${id}` }], max_tokens: 128 },
    status: "ready",
    ...extras,
  };
}

async function mount() {
  const page = document.createElement("spark-playground") as Playground;
  page.sparkId = "local";
  page.llmPort = 9;
  page.model = { id: "fixture-model", name: "Fixture Model", healthy: true, engine: "vllm" };
  document.body.append(page);
  await vi.waitFor(() => expect((page as unknown as { generationDefaults: unknown }).generationDefaults).toBeTruthy());
  await page.updateComplete;
  const toggle = page.querySelector(".replay-toggle") as HTMLButtonElement;
  toggle.click();
  await page.updateComplete;
  return page;
}

describe("playground prompt runs", () => {
  afterEach(() => {
    document.querySelector("spark-playground")?.remove();
    localStorage.clear();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("shows Model and Engine between Timestamp and User prompt, and backfills older rows", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (String(url).includes("generation-defaults")) {
        return new Response(JSON.stringify(defaultsResponse), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response("unexpected", { status: 500 });
    }));
    localStorage.setItem(REPLAY_HISTORY_KEY, JSON.stringify([replayRun("old")]));
    const page = await mount();
    const headers = [...page.querySelectorAll(".replay-table th")].map((cell) => (cell.textContent || "").replace(/\s+/g, ""));
    expect(headers.slice(0, 5)).toEqual(["Select", "Timestamp", "Model", "Engine", "Userprompt"]);
    const row = page.querySelector(".replay-table tbody tr");
    expect(row?.querySelector(".replay-model")?.textContent).toBe("Fixture Model");
    expect(row?.querySelector(".replay-engine")?.textContent).toBe("vLLM");
    const saved = JSON.parse(localStorage.getItem(REPLAY_HISTORY_KEY) || "[]") as ReplayRun[];
    expect(saved[0]).toMatchObject({ id: "old", modelName: "Fixture Model", engine: "vllm" });
  });

  it("stores Model and Engine on a new send", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (String(url).includes("generation-defaults")) {
        return new Response(JSON.stringify(defaultsResponse), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`, {
        status: 200, headers: { "Content-Type": "text/event-stream" },
      });
    }));
    const page = await mount();
    const prompt = page.querySelector<HTMLTextAreaElement>("#chat-prompt")!;
    prompt.value = "Name the engine";
    prompt.dispatchEvent(new Event("input"));
    await page.updateComplete;
    page.querySelector<HTMLButtonElement>("button[type=submit]")!.click();
    await vi.waitFor(() => expect(page.querySelector(".replay-table tbody tr")).toBeTruthy());
    const row = page.querySelector(".replay-table tbody tr");
    expect(row?.querySelector(".replay-model")?.textContent).toBe("Fixture Model");
    expect(row?.querySelector(".replay-engine")?.textContent).toBe("vLLM");
    expect(row?.querySelector(".replay-prompt")?.textContent).toBe("Name the engine");
  });

  it("backfills a stored probe engine with the registry engine on the status line and Prompt runs", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (String(url).includes("generation-defaults")) {
        return new Response(JSON.stringify(defaultsResponse), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response("unexpected", { status: 500 });
    }));
    localStorage.setItem(HISTORY_KEY, JSON.stringify([{
      id: "conv-old",
      modelId: "fixture-model",
      title: "Older turn",
      createdAt: 1,
      updatedAt: 2,
      messages: [
        { role: "user", content: "Older turn" },
        { role: "assistant", content: "saved", finish: "stop", engine: "vllm", modelName: "Fixture Model", usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 } },
      ],
      setup: defaults(),
    }]));
    localStorage.setItem(REPLAY_HISTORY_KEY, JSON.stringify([replayRun("old", { engine: "vllm", modelName: "Fixture Model" })]));
    const page = document.createElement("spark-playground") as Playground;
    page.sparkId = "local";
    page.llmPort = 9;
    page.model = { id: "fixture-model", name: "Fixture Model", healthy: true, engine: "vllm", displayEngine: "spark.cu v11-lossless 5776b4a" };
    document.body.append(page);
    await vi.waitFor(() => expect((page as unknown as { generationDefaults: unknown }).generationDefaults).toBeTruthy());
    await page.updateComplete;
    const toggle = page.querySelector(".replay-toggle") as HTMLButtonElement;
    toggle.click();
    await page.updateComplete;
    await vi.waitFor(() => expect(page.querySelector(".replay-engine")?.textContent).toBe("spark.cu v11-lossless 5776b4a"));
    expect(page.querySelector(".usage")?.textContent).toContain("spark.cu v11-lossless 5776b4a");
    expect(page.querySelector(".usage")?.textContent).not.toContain("vLLM");
    const runs = JSON.parse(localStorage.getItem(REPLAY_HISTORY_KEY) || "[]") as ReplayRun[];
    expect(runs[0]?.engine).toBe("spark.cu v11-lossless 5776b4a");
    const stored = JSON.parse(localStorage.getItem(HISTORY_KEY) || "[]") as Conversation[];
    expect(stored[0].messages[1]).toMatchObject({ engine: "spark.cu v11-lossless 5776b4a" });
  });

  it("records the registry engine on a new send while protocol stays on the probe backend", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (String(url).includes("generation-defaults")) {
        return new Response(JSON.stringify(defaultsResponse), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`, {
        status: 200, headers: { "Content-Type": "text/event-stream" },
      });
    }));
    const page = document.createElement("spark-playground") as Playground;
    page.sparkId = "local";
    page.llmPort = 9;
    page.model = { id: "fixture-model", name: "Fixture Model", healthy: true, engine: "vllm", displayEngine: "spark.cu v11-lossless 5776b4a" };
    document.body.append(page);
    await vi.waitFor(() => expect((page as unknown as { generationDefaults: unknown }).generationDefaults).toBeTruthy());
    await page.updateComplete;
    const toggle = page.querySelector(".replay-toggle") as HTMLButtonElement;
    toggle.click();
    await page.updateComplete;
    const prompt = page.querySelector<HTMLTextAreaElement>("#chat-prompt")!;
    prompt.value = "Name the engine";
    prompt.dispatchEvent(new Event("input"));
    await page.updateComplete;
    page.querySelector<HTMLButtonElement>("button[type=submit]")!.click();
    await vi.waitFor(() => expect(page.querySelector(".replay-table tbody tr")).toBeTruthy());
    const row = page.querySelector(".replay-table tbody tr");
    expect(row?.querySelector(".replay-engine")?.textContent).toBe("spark.cu v11-lossless 5776b4a");
    const stored = JSON.parse(localStorage.getItem(REPLAY_HISTORY_KEY) || "[]") as Array<{ engine?: string }>;
    expect(stored[0]?.engine).toBe("spark.cu v11-lossless 5776b4a");
  });

  it("deletes the selected rows and keeps imported conversation prompts from returning", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (String(url).includes("generation-defaults")) {
        return new Response(JSON.stringify(defaultsResponse), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response("unexpected", { status: 500 });
    }));
    localStorage.setItem(HISTORY_KEY, JSON.stringify([{
      id: "conv-1",
      modelId: "fixture-model",
      title: "Saved",
      createdAt: 1,
      updatedAt: 2,
      messages: [{ role: "user", content: "Keep me" }, { role: "assistant", content: "ok" }],
      setup: defaults(),
    }]));
    const page = await mount();
    await vi.waitFor(() => expect(page.querySelector(".replay-table")?.textContent).toContain("Keep me"));
    const controls = [...page.querySelectorAll(".replay-controls button")].map((button) => button.textContent);
    expect(controls.indexOf("Delete")).toBe(controls.indexOf("Replay selected") + 1);
    const deleteButton = [...page.querySelectorAll(".replay-controls button")].find((button) => button.textContent === "Delete") as HTMLButtonElement;
    expect(deleteButton.disabled).toBe(true);
    const checkbox = page.querySelector('.replay-table input[type="checkbox"]') as HTMLInputElement;
    checkbox.click();
    await page.updateComplete;
    expect(deleteButton.disabled).toBe(false);
    deleteButton.click();
    await page.updateComplete;
    expect(page.querySelector(".replay-table")).toBeNull();
    expect(page.querySelector("#replay-body")?.textContent).toContain("Prompts you send will appear here as fresh-request replay cases.");

    page.remove();
    const again = await mount();
    await vi.waitFor(() => expect((again as unknown as { generationDefaults: unknown }).generationDefaults).toBeTruthy());
    expect(again.querySelector(".replay-table")).toBeNull();
    expect(again.querySelector("#replay-body")?.textContent).toContain("Prompts you send will appear here as fresh-request replay cases.");
  });

  it("shows an attached filename in User prompt when that file is the conversation title", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (String(url).includes("generation-defaults")) {
        return new Response(JSON.stringify(defaultsResponse), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response("unexpected", { status: 500 });
    }));
    localStorage.setItem(HISTORY_KEY, JSON.stringify([{
      id: "conv-file",
      modelId: "fixture-model",
      title: "2D_Genetic_algorithm.md",
      createdAt: 1,
      updatedAt: 2,
      messages: [{
        role: "user",
        content: "",
        attachments: [{ name: "2D_Genetic_algorithm.md", mediaType: "text/plain", bytes: 8, kind: "text", text: "print(1)" }],
      }, { role: "assistant", content: "ok", finish: "stop", usage: { prompt_tokens: 4, completion_tokens: 1, total_tokens: 5 } }],
      setup: defaults(),
    }]));
    localStorage.setItem(REPLAY_HISTORY_KEY, JSON.stringify([replayRun("file-only", {
      conversationId: "conv-file",
      user: "",
      messageIndex: 0,
      request: { messages: [{ role: "user", content: [{ type: "text", text: "File 2D_Genetic_algorithm.md:\nprint(1)" }] }], max_tokens: 128 },
    })]));
    const page = await mount();
    expect(page.querySelector("[aria-label='Past conversations']")?.textContent).toContain("2D_Genetic_algorithm.md");
    await vi.waitFor(() => expect(page.querySelector(".replay-prompt")?.textContent).toBe("2D_Genetic_algorithm.md"));
    const saved = JSON.parse(localStorage.getItem(REPLAY_HISTORY_KEY) || "[]") as ReplayRun[];
    expect(saved[0]).toMatchObject({ id: "file-only", user: "", promptLabel: "2D_Genetic_algorithm.md" });
  });

  it("records an attached filename as the User prompt on a file-only send", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (String(url).includes("generation-defaults")) {
        return new Response(JSON.stringify(defaultsResponse), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`, {
        status: 200, headers: { "Content-Type": "text/event-stream" },
      });
    }));
    const page = await mount();
    const file = new File(["print(1)"], "2D_Genetic_algorithm.md", { type: "text/markdown" });
    const input = page.querySelector<HTMLInputElement>("#chat-files")!;
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    input.dispatchEvent(new Event("change"));
    await vi.waitFor(() => expect(page.textContent).toContain("2D_Genetic_algorithm.md"));
    page.querySelector<HTMLButtonElement>("button[type=submit]")!.click();
    await vi.waitFor(() => expect(page.querySelector(".replay-prompt")?.textContent).toBe("2D_Genetic_algorithm.md"));
    expect(page.querySelector("[aria-label='Past conversations']")?.textContent).toContain("2D_Genetic_algorithm.md");
  });

  it("puts Model and Engine on the finished status line and backfills older replies", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (String(url).includes("generation-defaults")) {
        return new Response(JSON.stringify(defaultsResponse), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`, {
        status: 200, headers: { "Content-Type": "text/event-stream" },
      });
    }));
    localStorage.setItem(HISTORY_KEY, JSON.stringify([{
      id: "conv-old",
      modelId: "fixture-model",
      title: "Older turn",
      createdAt: 1,
      updatedAt: 2,
      messages: [
        { role: "user", content: "Older turn" },
        { role: "assistant", content: "saved", finish: "stop", usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 } },
      ],
      setup: defaults(),
    }]));
    const page = await mount();
    await vi.waitFor(() => expect(page.querySelector(".usage")?.textContent).toContain("Fixture Model"));
    expect(page.querySelector(".usage")?.textContent).toContain("vLLM");
    const stored = JSON.parse(localStorage.getItem(HISTORY_KEY) || "[]") as Conversation[];
    expect(stored[0].messages[1]).toMatchObject({ modelName: "Fixture Model", engine: "vllm" });

    const prompt = page.querySelector<HTMLTextAreaElement>("#chat-prompt")!;
    prompt.value = "Name the server";
    prompt.dispatchEvent(new Event("input"));
    await page.updateComplete;
    page.querySelector<HTMLButtonElement>("button[type=submit]")!.click();
    await vi.waitFor(() => expect([...page.querySelectorAll(".chat-message.assistant .usage")].at(-1)?.textContent).toContain("End of turn"));
    const latest = [...page.querySelectorAll(".chat-message.assistant .usage")].at(-1);
    expect(latest?.textContent).toContain("Fixture Model");
    expect(latest?.textContent).toContain("vLLM");
  });
});
