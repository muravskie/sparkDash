import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { makeSpark } from "../../testing/fixtures";
import { flush, render } from "../../testing/render";
import { mergeContainerLog, ModelsPage } from "./ModelsPage";

const model = {
  id: "qwen3.8-27b",
  name: "qwen3.8-27b",
  endpoint: "http://10.0.0.8:30000/v1",
  roles: ["text-generation"],
  engine: "sglang",
  ownership: "managed",
  runtime: "absent",
  health: { status: "unknown", label: "Not checked", reason: null },
  registered: true,
  enabled: true,
};

function board(over: Record<string, unknown> = {}) {
  return {
    configured: true,
    available: true,
    error: null,
    models: [model],
    active: null,
    operations: [],
    events: [],
    scriptGuard: { hideAll: false, blockedIds: [], reason: null },
    ...over,
  };
}

describe("mergeContainerLog", () => {
  it("appends only the new suffix of a docker tail", () => {
    expect(mergeContainerLog("alpha\n", "alpha\nbeta\n")).toEqual({ mode: "append", text: "beta\n" });
    expect(mergeContainerLog("alpha\nbeta partial", "alpha\nbeta partial more\n")).toEqual({ mode: "append", text: " more\n" });
    expect(mergeContainerLog("old\nalpha\n", "alpha\nbeta\n")).toEqual({ mode: "append", text: "beta\n" });
    expect(mergeContainerLog("alpha\n", "alpha\n")).toEqual({ mode: "same", text: "" });
    expect(mergeContainerLog("alpha\n", "replaced\n")).toEqual({ mode: "replace", text: "replaced\n" });
  });
});

describe("ModelsPage", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("shows an empty state when the Spark has no controller", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => board({ configured: false, available: false, models: [] }) })));
    const { container } = render(<ModelsPage sparks={[makeSpark("a")]} />);
    await flush();
    expect(container.textContent).toContain("No model controller");
    expect(container.textContent).not.toContain("start.sh");
    expect([...container.querySelectorAll("button")].some((button) => button.textContent === "Activate")).toBe(false);
  });

  it("asks before activating and leaves external rows as monitoring only", async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push(`${init?.method || "GET"} ${url}`);
        return {
          ok: true,
          json: async () => board({
            models: [
              model,
              { ...model, id: "external:8000", name: "flash", registered: false, ownership: "external-monitor", endpoint: "http://10.0.0.8:8000/v1", engine: "vllm", runtime: "unknown" },
            ],
          }),
        };
      })
    );
    const { container } = render(<ModelsPage sparks={[makeSpark("a")]} />);
    await flush();
    expect(container.textContent).toContain("Explicit external monitor");
    expect(container.textContent).toContain("monitoring only");
    const activate = [...container.querySelectorAll("button")].find((button) => button.textContent === "Activate");
    expect(activate).toBeTruthy();
    act(() => activate!.click());
    await flush();
    expect(calls.some((call) => call.startsWith("POST"))).toBe(false);
    const confirm = [...container.querySelectorAll("button")].find((button) => button.textContent === "Confirm activate");
    expect(confirm).toBeTruthy();
    act(() => confirm!.click());
    await flush();
    expect(calls.some((call) => call.includes("/activate") && call.startsWith("POST"))).toBe(true);
    await flush();
    expect(calls.some((call) => call.includes("/logs"))).toBe(true);
    expect(container.textContent).toContain("Container output · qwen3.8-27b");
    expect(container.textContent).toContain("Waiting for the start script…");
  });

  it("tails the healthy running model when the container pill opens", async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        calls.push(String(url));
        if (String(url).includes("/logs")) return { ok: true, json: async () => ({ logs: "start script ready" }) };
        return {
          ok: true,
          json: async () => board({
            models: [{ ...model, runtime: "running", health: { status: "healthy", label: "Healthy", reason: null } }],
          }),
        };
      })
    );
    const { container } = render(<ModelsPage sparks={[makeSpark("a")]} />);
    await flush();
    const trace = [...container.querySelectorAll("button")].find((button) => button.textContent === "Container output") as HTMLButtonElement;
    act(() => trace.click());
    await flush();
    expect(calls.some((call) => call.includes("/logs"))).toBe(true);
    expect(container.textContent).toContain("Container output · qwen3.8-27b");
    expect(container.textContent).toContain("start script ready");
    expect(container.textContent).not.toContain("Activate a model to follow");
  });

  it("appends a refreshed tail without dropping the lines already shown", async () => {
    let pulls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (String(url).includes("/logs")) {
          pulls += 1;
          const logs = pulls === 1 ? "alpha\n" : "alpha\nbeta\n";
          return { ok: true, json: async () => ({ logs }) };
        }
        return {
          ok: true,
          json: async () => board({
            models: [{ ...model, runtime: "running", health: { status: "healthy", label: "Healthy", reason: null } }],
          }),
        };
      })
    );
    const { container } = render(<ModelsPage sparks={[makeSpark("a")]} />);
    await flush();
    const trace = [...container.querySelectorAll("button")].find((button) => button.textContent === "Container output") as HTMLButtonElement;
    act(() => trace.click());
    await flush();
    expect(container.textContent).toContain("alpha");
    const refresh = [...container.querySelectorAll("button")].find((button) => button.textContent === "Refresh") as HTMLButtonElement;
    act(() => refresh.click());
    await flush();
    const shown = container.querySelector(".mdls-log__out")?.textContent ?? "";
    expect(shown).toBe("alpha\nbeta\n");
  });

  it("asks for an acknowledgement when an outcome is unknown", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => board({
          active: "op1",
          operations: [{ id: "op1", model_id: "qwen3.8-27b", action: "activate", state: "unknown", error: "Review the controller", result: { transaction_id: "txn-1", status: "accepted" }, acknowledged: false, started_at: "2026-11-22T16:17:44.173Z" }],
          events: [{ model_id: "qwen3.8-27b", operation: "activate", phase: "stopping", transaction_id: "txn-1", timestamp: "2026-11-22T16:17:44.173Z" }],
        }),
      }))
    );
    const { container } = render(<ModelsPage sparks={[makeSpark("a")]} />);
    await flush();
    expect(container.textContent).toContain("unknown");
    expect(container.textContent).toContain(new Date("2026-11-22T16:17:44.173Z").toLocaleString());
    expect(container.textContent).not.toContain("txn-1");
    expect(container.textContent).not.toContain("stopping");
    expect(container.textContent).toContain("Acknowledge after review");
    const activity = [...container.querySelectorAll("button")].find((button) => button.textContent === "Controller activity") as HTMLButtonElement;
    const trace = [...container.querySelectorAll("button")].find((button) => button.textContent === "Container output") as HTMLButtonElement;
    expect(trace.getAttribute("aria-expanded")).toBe("false");
    expect(container.textContent).not.toContain("Activate a model to follow");
    act(() => trace.click());
    expect(container.textContent).toContain("Activate a model to follow its container output.");
    act(() => trace.click());
    expect(container.textContent).not.toContain("Activate a model to follow");
    expect(activity.getAttribute("aria-expanded")).toBe("false");
    act(() => activity.click());
    expect(container.textContent).toContain("stopping");
    const activate = [...container.querySelectorAll("button")].find((button) => button.textContent === "Activate") as HTMLButtonElement;
    expect(activate.disabled).toBe(true);
  });
});
