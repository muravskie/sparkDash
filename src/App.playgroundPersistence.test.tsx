import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeSpark } from "./testing/fixtures";
import { render, flush } from "./testing/render";
import App from "./App";
import type { Playground } from "./components/playground/lit/view";

const mocks = vi.hoisted(() => ({
  snapshot: {} as Record<string, unknown>,
  navigate: vi.fn(),
  replace: vi.fn(),
  fetchSettings: vi.fn(),
  fetchHealth: vi.fn(),
  fetchSparks: vi.fn(),
  reorderSparks: vi.fn(),
}));

vi.mock("./hooks/useSnapshot", () => ({ useSnapshot: () => mocks.snapshot }));
vi.mock("./hooks/useRoute", () => ({
  useAppRoute: () => ({ mode: "dashboard" }),
  useRoute: () => ({ navigate: mocks.navigate, replace: mocks.replace }),
}));
vi.mock("./hooks/useFleetAlerts", () => ({ useFleetAlerts: () => ({ rows: [], ready: false }) }));
vi.mock("./hooks/useBrowserAlerts", () => ({ useBrowserAlerts: () => {} }));
vi.mock("./hooks/useSmoothWheel", () => ({ useSmoothWheel: () => {} }));
vi.mock("./api/client", () => ({
  fetchSettings: mocks.fetchSettings,
  fetchHealth: mocks.fetchHealth,
  fetchSparks: mocks.fetchSparks,
  reorderSparks: mocks.reorderSparks,
}));
vi.mock("./components/OverviewPage/OverviewPage", () => ({ OverviewPage: () => <div data-testid="overview-page" /> }));
vi.mock("./components/models/ModelsPage", () => ({ ModelsPage: () => <div data-testid="models-page" /> }));
vi.mock("./components/SparkPage/SparkPage", () => ({ SparkPage: () => null }));
vi.mock("./components/TokensPage/TokensPage", () => ({ TokensPage: () => null }));
vi.mock("./components/CostPage/CostPage", () => ({ CostPage: () => null }));
vi.mock("./components/EnergyPage/EnergyPage", () => ({ EnergyPage: () => null }));
vi.mock("./components/TempsPage/TempsPage", () => ({ TempsPage: () => null }));
vi.mock("./components/ActivityPage/ActivityPage", () => ({ ActivityPage: () => null }));
vi.mock("./components/StoragePage/StoragePage", () => ({ StoragePage: () => null }));
vi.mock("./components/agent/AgentPage", () => ({ AgentPage: () => null }));
vi.mock("./components/ShowcasePage/ShowcaseView", () => ({ ShowcaseView: () => null }));
vi.mock("./components/ShowcasePage/ShowcasePage", () => ({ ShowcasePage: () => null }));
vi.mock("./components/KioskPage/KioskPage", () => ({ KioskPage: () => null }));
vi.mock("./components/bench/BenchPage", () => ({ BenchPage: () => null }));
vi.mock("./components/SparkPage/HermesUpdateDialog", () => ({ HermesUpdateDialog: () => null }));
vi.mock("./components/AddSparkDialog", () => ({ AddSparkDialog: () => null }));
vi.mock("./components/EditSparkDialog", () => ({ EditSparkDialog: () => null }));
vi.mock("./components/SettingsDialog", () => ({ SettingsDialog: () => null }));
vi.mock("./components/HarnessWizard", () => ({ HarnessWizard: () => null }));
vi.mock("./components/AccessTokenDialog", () => ({ AccessTokenPrompt: () => null }));

const defaultsResponse = {
  model_id: "fixture-model",
  engine: "sglang",
  engine_defaults: { temperature: 0.6, top_p: 0.9 },
  engine_source: "Live engine default_sampling_params",
  model_defaults: {},
  model_source: "Not available",
  template_defaults: {},
  template_overrides: {},
  template_source: "Not reported",
};

function makeSnapshot(activeId: string) {
  return {
    sparks: [makeSpark("alpha")],
    activeId,
    activeSpark: null,
    connected: true,
    lastValidSnapshotAt: Date.now(),
    snapshotError: null,
    refreshInterval: 2000,
    setActiveId: vi.fn(),
    serverAlerts: [],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  mocks.snapshot = makeSnapshot("__overview__");
  mocks.fetchSettings.mockResolvedValue({});
  mocks.fetchHealth.mockResolvedValue({ authMode: "none", version: "test" });
});

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("Playground tab persistence", () => {
  it("lazily mounts Playground and keeps an in-flight stream alive across tab switches", async () => {
    const encoder = new TextEncoder();
    let streamController: ReadableStreamDefaultController<Uint8Array> | null = null;
    let streamSignal: AbortSignal | undefined;

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/playground/stream")) {
        streamSignal = init?.signal ?? undefined;
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            streamController = controller;
          },
        });
        return new Response(body, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      return {
        ok: true,
        json: async () => defaultsResponse,
      } as Response;
    });
    vi.stubGlobal("fetch", fetchMock);

    // 1. Initial Overview render does not mount Playground or fetch its defaults.
    const view = render(<App />);
    await flush();
    expect(document.querySelector("spark-playground")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();

    // 2. Navigate to Playground: mounts and becomes visible.
    mocks.snapshot = makeSnapshot("__playground__");
    act(() => view.root.render(<App />));
    await flush();

    const playground = document.querySelector("spark-playground") as Playground | null;
    expect(playground).toBeTruthy();
    const wrapper = playground!.closest("main > div") as HTMLDivElement | null;
    expect(wrapper?.hidden).toBe(false);

    await vi.waitFor(() => {
      expect(document.body.textContent).toContain("Engine default: 0.6");
    });

    // 3. Submit a prompt and start streaming.
    const textarea = playground!.querySelector<HTMLTextAreaElement>("#chat-prompt")!;
    const form = playground!.querySelector<HTMLFormElement>("form.composer")!;
    await act(async () => {
      textarea.value = "Say hello";
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });

    await vi.waitFor(() => {
      expect(streamController).not.toBeNull();
      expect(streamSignal?.aborted).toBe(false);
    });

    // Emit the first SSE chunk while Playground is visible.
    await act(async () => {
      streamController!.enqueue(
        encoder.encode('data: {"choices":[{"delta":{"content":"Hello"}}]}\n\n')
      );
    });
    await vi.waitFor(() => {
      expect(playground!.textContent).toContain("Hello");
    });

    // 4. Switch to Models tab mid-stream: Playground hides instead of unmounting, and stream is NOT aborted.
    mocks.snapshot = makeSnapshot("__models__");
    act(() => view.root.render(<App />));
    await flush();

    expect(document.querySelector('[data-testid="models-page"]')).toBeTruthy();
    expect(wrapper?.hidden).toBe(true);
    expect(playground!.isConnected).toBe(true);
    expect(streamSignal?.aborted).toBe(false);

    // 5. Finish the stream while the user is on the Models tab.
    await act(async () => {
      streamController!.enqueue(
        encoder.encode(
          'data: {"choices":[{"delta":{"content":" world!"},"finish_reason":"stop"}],"usage":{"prompt_tokens":12,"completion_tokens":42}}\n\n' +
            "data: [DONE]\n\n"
        )
      );
      streamController!.close();
    });

    // 6. Switch back to Playground: completed answer is intact, not Interrupted.
    mocks.snapshot = makeSnapshot("__playground__");
    act(() => view.root.render(<App />));
    await flush();

    expect(wrapper?.hidden).toBe(false);
    expect(streamSignal?.aborted).toBe(false);
    await vi.waitFor(() => {
      const text = playground!.textContent || "";
      expect(text).toContain("Hello world!");
      expect(text).toContain("End of turn");
      expect(text).not.toContain("Interrupted");
      expect(text).toContain("42");
    });
  });
});
