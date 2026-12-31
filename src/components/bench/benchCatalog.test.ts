import { describe, expect, it } from "vitest";
import { BENCH_TYPES, NAV_BENCH_TYPES, benchNavActive, benchTypeById } from "./benchCatalog";

describe("bench catalog", () => {
  it("keeps sub-pages resolvable by id but out of the nav lists", () => {
    expect(BENCH_TYPES.some((b) => b.id === "quality-compare")).toBe(true);
    expect(NAV_BENCH_TYPES.some((b) => b.id === "quality-compare")).toBe(false);
    expect(benchTypeById("quality-compare")?.subPageOf).toBe("quality");
    expect(benchTypeById("tool-eval-ui")?.subPageOf).toBe("tool-eval");
    expect(NAV_BENCH_TYPES.some((b) => b.id === "tool-eval-ui")).toBe(false);
    expect(NAV_BENCH_TYPES.length).toBe(BENCH_TYPES.length - 2);
    expect(NAV_BENCH_TYPES.some((b) => b.id === "rigmark")).toBe(true);
  });

  it("marks the parent bench active while one of its sub-pages is open", () => {
    const quality = benchTypeById("quality")!;
    expect(benchNavActive(quality, "quality")).toBe(true);
    expect(benchNavActive(quality, "quality-compare")).toBe(true);
    expect(benchNavActive(quality, "decode")).toBe(false);
    expect(benchNavActive(quality, null)).toBe(false);
    const toolEval = benchTypeById("tool-eval")!;
    expect(benchNavActive(toolEval, "tool-eval-ui")).toBe(true);
  });
});
