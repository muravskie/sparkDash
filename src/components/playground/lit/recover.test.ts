import { afterEach, describe, expect, it, vi } from "vitest";
import { HISTORY_KEY, type Conversation } from "./conversations";
import { PENDING_TURN_KEY } from "./turns";
import { defaults } from "./types";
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

function interruptedConversation(): Conversation {
  return {
    id: "conv-recover",
    modelId: "fixture-model",
    title: "Sleep",
    createdAt: 1,
    updatedAt: 2,
    setup: defaults(),
    messages: [
      { role: "user", content: "Keep going" },
      { role: "assistant", content: "par", interrupted: true, finish: "interrupted" },
    ],
  };
}

describe("playground recover on wake", () => {
  afterEach(() => {
    document.querySelector("spark-playground")?.remove();
    localStorage.clear();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("restores a finished cached reply after the page reloads", async () => {
    localStorage.setItem(HISTORY_KEY, JSON.stringify([interruptedConversation()]));
    localStorage.setItem(PENDING_TURN_KEY, JSON.stringify({
      turnId: "turn-recover-1",
      conversationId: "conv-recover",
      sparkId: "local",
    }));
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (String(url).includes("generation-defaults")) {
        return new Response(JSON.stringify(defaultsResponse), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (String(url).includes("/api/playground/turns/turn-recover-1")) {
        return new Response(JSON.stringify({
          id: "turn-recover-1",
          sparkId: "local",
          status: "completed",
          content: "finished while asleep",
          reasoning: "thought",
          toolCalls: [],
          finish: "stop",
          usage: { prompt_tokens: 4, completion_tokens: 6, total_tokens: 10 },
          error: null,
          createdAt: 1,
          updatedAt: 2,
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response("unexpected", { status: 500 });
    }));

    const page = document.createElement("spark-playground") as Playground;
    page.sparkId = "local";
    page.llmPort = 9;
    page.model = { id: "fixture-model", name: "Fixture Model", healthy: true, engine: "vllm" };
    document.body.append(page);
    await vi.waitFor(() => expect(page.textContent).toContain("finished while asleep"));
    expect(page.textContent).toContain("thought");
    expect(page.textContent).toContain("End of turn");
    expect(page.textContent).not.toContain("Stop reason not reported");
    expect(page.textContent).not.toContain("interrupted");
    expect(localStorage.getItem(PENDING_TURN_KEY)).toBeNull();
  });

  it("restores the stop reason after a sleep drop mid-reply", async () => {
    let turnId = "";
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes("generation-defaults")) {
        return new Response(JSON.stringify(defaultsResponse), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (String(url).includes("/playground/stream")) {
        const body = JSON.parse(String(init?.body || "{}")) as { turnId?: string };
        turnId = body.turnId || "";
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta: { reasoning: "plan", content: "par" } }] })}\n\n`));
            controller.error(new TypeError("Load failed"));
          },
        });
        return new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream" } });
      }
      if (String(url).includes("/api/playground/turns/") && turnId && String(url).includes(turnId) && !String(url).includes("/stop")) {
        return new Response(JSON.stringify({
          id: turnId,
          sparkId: "local",
          status: "completed",
          content: "finished while asleep",
          reasoning: "plan",
          toolCalls: [],
          finish: "stop",
          usage: { prompt_tokens: 4, completion_tokens: 6, total_tokens: 10 },
          error: null,
          createdAt: 1,
          updatedAt: 2,
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response("unexpected", { status: 500 });
    }));

    const page = document.createElement("spark-playground") as Playground;
    page.sparkId = "local";
    page.llmPort = 9;
    page.model = { id: "fixture-model", name: "Fixture Model", healthy: true, engine: "vllm" };
    document.body.append(page);
    await vi.waitFor(() => expect((page as unknown as { generationDefaults: unknown }).generationDefaults).toBeTruthy());
    const prompt = page.querySelector<HTMLTextAreaElement>("#chat-prompt")!;
    prompt.value = "Keep going";
    prompt.dispatchEvent(new Event("input"));
    await page.updateComplete;
    page.querySelector<HTMLButtonElement>("button[type=submit]")!.click();
    await vi.waitFor(() => expect(page.textContent).toContain("finished while asleep"));
    expect(page.textContent).toContain("End of turn");
    expect(page.textContent).not.toContain("Stop reason not reported");
  });

  it("does not report a missing stop reason when the cached turn is gone", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (String(url).includes("generation-defaults")) {
        return new Response(JSON.stringify(defaultsResponse), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (String(url).includes("/playground/stream")) {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta: { content: "par" } }] })}\n\n`));
            controller.error(new TypeError("Load failed"));
          },
        });
        return new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream" } });
      }
      if (String(url).includes("/api/playground/turns/")) {
        return new Response(JSON.stringify({ error: "Playground turn not found" }), { status: 404, headers: { "Content-Type": "application/json" } });
      }
      return new Response("unexpected", { status: 500 });
    }));

    const page = document.createElement("spark-playground") as Playground;
    page.sparkId = "local";
    page.llmPort = 9;
    page.model = { id: "fixture-model", name: "Fixture Model", healthy: true, engine: "vllm" };
    document.body.append(page);
    await vi.waitFor(() => expect((page as unknown as { generationDefaults: unknown }).generationDefaults).toBeTruthy());
    const prompt = page.querySelector<HTMLTextAreaElement>("#chat-prompt")!;
    prompt.value = "Keep going";
    prompt.dispatchEvent(new Event("input"));
    await page.updateComplete;
    page.querySelector<HTMLButtonElement>("button[type=submit]")!.click();
    await vi.waitFor(() => expect(page.textContent).toContain("par"));
    await vi.waitFor(() => expect(page.textContent).toMatch(/interrupted|connection dropped/i));
    expect(page.textContent).not.toContain("Stop reason not reported");
  });

  it("recovers the stop reason when sleep closes the stream before the finish marker", async () => {
    let turnId = "";
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes("generation-defaults")) {
        return new Response(JSON.stringify(defaultsResponse), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (String(url).includes("/playground/stream")) {
        const body = JSON.parse(String(init?.body || "{}")) as { turnId?: string };
        turnId = body.turnId || "";
        return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: "par" }, finish_reason: null }] })}\n\n`, {
          status: 200, headers: { "Content-Type": "text/event-stream" },
        });
      }
      if (String(url).includes("/api/playground/turns/") && turnId && String(url).includes(turnId) && !String(url).includes("/stop")) {
        return new Response(JSON.stringify({
          id: turnId,
          sparkId: "local",
          status: "completed",
          content: "finished while asleep",
          reasoning: "plan",
          toolCalls: [],
          finish: "stop",
          usage: { prompt_tokens: 4, completion_tokens: 6, total_tokens: 10 },
          error: null,
          createdAt: 1,
          updatedAt: 2,
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response("unexpected", { status: 500 });
    }));

    const page = document.createElement("spark-playground") as Playground;
    page.sparkId = "local";
    page.llmPort = 9;
    page.model = { id: "fixture-model", name: "Fixture Model", healthy: true, engine: "vllm" };
    document.body.append(page);
    await vi.waitFor(() => expect((page as unknown as { generationDefaults: unknown }).generationDefaults).toBeTruthy());
    const prompt = page.querySelector<HTMLTextAreaElement>("#chat-prompt")!;
    prompt.value = "Keep going";
    prompt.dispatchEvent(new Event("input"));
    await page.updateComplete;
    page.querySelector<HTMLButtonElement>("button[type=submit]")!.click();
    await vi.waitFor(() => expect(page.textContent).toContain("finished while asleep"));
    expect(page.textContent).toContain("End of turn");
    expect(page.textContent).not.toContain("Stop reason not reported");
  });
});
