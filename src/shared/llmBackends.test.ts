import { describe, expect, it } from "vitest";
import { backendLabel, preferRegistryEngine } from "./llmBackends.js";

describe("backendLabel", () => {
  it("names the Locals engine instead of echoing its id", () => {
    expect(backendLabel("locals")).toBe("Locals");
  });

  it("names the Splash engine instead of echoing its id", () => {
    expect(backendLabel("splash")).toBe("Splash");
  });

  it("names the ignis engine", () => {
    expect(backendLabel("ignis")).toBe("ignis");
  });

  it("names the Basalt engine", () => {
    expect(backendLabel("basalt")).toBe("Basalt");
  });
});

describe("preferRegistryEngine", () => {
  it("keeps the registry engine when the probe only names vllm", () => {
    expect(preferRegistryEngine("spark.cu v11-lossless 5776b4a", { backend: "vllm", engineVersion: null })).toBe("spark.cu v11-lossless 5776b4a");
  });

  it("uses a versioned probe measurement over the registry label", () => {
    expect(preferRegistryEngine("spark.cu v11-lossless 5776b4a", { backend: "vllm", engineVersion: "0.30.0" })).toBe("vLLM 0.30.0");
  });
});
