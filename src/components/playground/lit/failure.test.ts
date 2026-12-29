import { describe, expect, it } from "vitest";
import { describeRequestFailure, validFailure } from "./failure";
import { parseConversations } from "./conversations";
import { defaults } from "./types";

describe("request failure diagnostics", () => {
  it("explains an image refusal and keeps the engine text", () => {
    const failure = describeRequestFailure(
      "this server was started without image input (--vision), so it cannot read images",
      400,
      "refused",
    );
    expect(failure.title).toBe("Images were not accepted");
    expect(failure.summary).toContain("Image input is not enabled");
    expect(failure.summary).toContain("HTTP 400");
    expect(failure.detail).toContain("without image input");
    expect(validFailure(failure)).toBe(true);
  });

  it("names a context refusal, an oversized body, and a reply that died mid-stream", () => {
    expect(describeRequestFailure("the prompt exceeds the context length", 422, "refused").title).toBe("Prompt does not fit");
    expect(describeRequestFailure("payload too large", 413, "refused").title).toBe("Request is too large");
    expect(describeRequestFailure("connection reset", null, "partial").title).toBe("Reply failed");
  });

  it("keeps a saved diagnostic on the turn", () => {
    const failure = describeRequestFailure("this server was started without image input (--vision), so it cannot read images", 400, "refused");
    const stored = parseConversations(JSON.stringify([{
      id: "c1", modelId: "m", title: "Describe", createdAt: 1, updatedAt: 2,
      messages: [{ role: "user", content: "Describe the image", failure }],
      setup: defaults(),
    }]));
    expect(stored[0].messages[0].failure?.title).toBe("Images were not accepted");
    expect(parseConversations(JSON.stringify([{
      id: "c1", modelId: "m", title: "x", createdAt: 1, updatedAt: 2,
      messages: [{ role: "user", content: "x", failure: { title: "" } }],
      setup: defaults(),
    }]))).toEqual([]);
  });
});
