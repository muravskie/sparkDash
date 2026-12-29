import type { DecodeBenchConfig } from "../../api/types";

/** "temp 0.7 · thinking on · effort low". Runs saved before these options existed ran at temp 0 with thinking off and effort 0. */
export function decodeBenchSamplingLabel(config: Pick<DecodeBenchConfig, "temperature" | "thinking" | "topK" | "reasoningEffort"> | null | undefined): string {
  const temp = typeof config?.temperature === "number" ? config.temperature : 0;
  const thinking = typeof config?.thinking === "boolean" ? config.thinking : false;
  const effort = thinking
    ? config?.reasoningEffort === "low" || config?.reasoningEffort === "medium" || config?.reasoningEffort === "high" || config?.reasoningEffort === "xhigh"
      ? config.reasoningEffort
      : "default"
    : "0";
  const topK = config?.topK != null ? ` · top_k ${config.topK}` : "";
  return `temp ${temp} · thinking ${thinking ? "on" : "off"} · effort ${effort}${topK}`;
}

/** True when the runs used more than one temperature, thinking, or effort setting. */
export function decodeBenchSamplingMixed(configs: Array<Pick<DecodeBenchConfig, "temperature" | "thinking" | "topK" | "reasoningEffort"> | null | undefined>): boolean {
  return new Set(configs.map(decodeBenchSamplingLabel)).size > 1;
}
