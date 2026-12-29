import { describe, expect, it } from "vitest";
import { backfillReplayPrompt, backfillReplayRun, parseDeletedReplays, parseReplayRuns, replayPromptLabel, type ReplayRun } from "./replays";

function run(overrides: Partial<ReplayRun> = {}): ReplayRun {
  return {
    id: "r1",
    modelId: "spark:port:9",
    conversationId: "c1",
    at: 1,
    user: "Hello",
    system: "",
    temperature: "",
    top_p: "",
    max_tokens: 128,
    thinkingEnabled: null,
    effortLabel: "Default",
    request: { messages: [{ role: "user", content: "Hello" }], max_tokens: 128 },
    status: "ready",
    ...overrides,
  };
}

describe("replay identity", () => {
  it("keeps stored model and engine and ignores blank extras", () => {
    const parsed = parseReplayRuns(JSON.stringify([
      run({ modelName: "  Qwen  ", engine: "vllm" }),
      run({ id: "r2", modelName: "  ", engine: "" }),
    ]));
    expect(parsed[0]).toMatchObject({ modelName: "Qwen", engine: "vllm" });
    expect(parsed[1].modelName).toBeUndefined();
    expect(parsed[1].engine).toBeUndefined();
  });

  it("backfills from the saved request, then the matching selected target", () => {
    expect(backfillReplayRun(run({ request: { messages: [{ role: "user", content: "Hello" }], model: "saved-model" } }), {
      modelId: "spark:port:9",
      modelName: "Live model",
      engine: "vllm",
    })).toMatchObject({ modelName: "saved-model", engine: "vllm" });

    expect(backfillReplayRun(run(), {
      modelId: "other",
      modelName: "Other",
      engine: "sglang",
    })).toEqual(run());

    expect(backfillReplayRun(run({ modelName: "Original", engine: "tensorfold" }), {
      modelId: "spark:port:9",
      modelName: "Live model",
      engine: "vllm",
    })).toMatchObject({ modelName: "Original", engine: "tensorfold" });
  });

  it("replaces a stored probe backend with the registry engine on the same target", () => {
    expect(backfillReplayRun(run({ modelName: "NemoChonk", engine: "vllm" }), {
      modelId: "spark:port:9",
      modelName: "mistralai/NemoChonk-Nano-95B-A7B-Preview",
      engine: "spark.cu v11-lossless 5776b4a",
      protocolEngine: "vllm",
    })).toMatchObject({ modelName: "NemoChonk", engine: "spark.cu v11-lossless 5776b4a" });
  });

  it("uses an attached filename when the typed prompt is empty", () => {
    const fileRun = run({
      user: "",
      request: { messages: [{ role: "user", content: [{ type: "text", text: "File 2D_Genetic_algorithm.md:\nprint(1)" }] }] },
    });
    expect(replayPromptLabel(fileRun)).toBe("2D_Genetic_algorithm.md");
    expect(backfillReplayPrompt(fileRun, {
      content: "",
      attachments: [{ name: "2D_Genetic_algorithm.md", mediaType: "text/plain", bytes: 8, kind: "text", text: "print(1)" }],
    })).toMatchObject({ user: "", promptLabel: "2D_Genetic_algorithm.md" });
    expect(replayPromptLabel(run())).toBe("Hello");
  });

  it("reads a bounded deleted-run list", () => {
    expect(parseDeletedReplays(null)).toEqual({ ids: [], turns: [] });
    expect(parseDeletedReplays(JSON.stringify({ ids: ["a", 1, "b"], turns: ["c1:0", null] }))).toEqual({
      ids: ["a", "b"],
      turns: ["c1:0"],
    });
  });
});
