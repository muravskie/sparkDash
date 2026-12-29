/**
 * Display labels for the backends `LlmProbe` reports.
 *
 * Shared so the LLM panel badge and the benchmark share card cannot drift apart
 * on what a backend is called — "TensorFold" on the card has to be the same word
 * the panel shows.
 */
export const BACKEND_LABELS = Object.freeze({
  vllm: "vLLM",
  bare: "BARE",
  "llama.cpp": "llama.cpp",
  sglang: "SGLang",
  lmstudio: "LM Studio",
  ollama: "Ollama",
  ds4: "ds4",
  exl3: "EXL3",
  q27: "q27",
  tensorfold: "TensorFold",
  freetoken: "FreeToken",
  radiance: "Radiance",
  strata: "Strata",
  flare: "Flare",
  locals: "Locals",
  splash: "Splash",
  pico: "Pico",
  ignis: "ignis",
  basalt: "Basalt",
});

/**
 * @param {string | null | undefined} backend Backend id from `LlmMetrics`.
 * @returns {string | null} Label, the raw id when it is unknown, or null.
 */
export function backendLabel(backend) {
  if (backend == null || backend === "") return null;
  return BACKEND_LABELS[backend] || String(backend);
}

/**
 * Name and version together, the way a campaign names an engine ("TensorFold 1.3.2").
 * A version already inside the name is not repeated.
 * @param {string | null | undefined} backend
 * @param {string | null | undefined} [version]
 * @returns {string | null}
 */
export function engineLabel(backend, version) {
  const name = backendLabel(backend);
  const ver = typeof version === "string" ? version.trim() : "";
  if (!name) return ver || null;
  if (!ver || name.includes(ver)) return name;
  return `${name} ${ver}`;
}

/**
 * A probe that recorded a version replaces a registry label. A probe that only
 * names a backend, such as vllm on an unnamed OpenAI server, keeps the registry
 * engine string.
 * @param {string | null | undefined} stored Registry or previously recorded engine.
 * @param {{ backend?: string | null, engineVersion?: string | null, gitCommit?: string | null } | null | undefined} record
 * @returns {string | null}
 */
export function preferRegistryEngine(stored, record) {
  const measured = record ? engineLabel(record.backend, record.engineVersion || record.gitCommit) : null;
  if (!measured) return stored ?? null;
  if (!stored || stored === measured) return measured;
  const measuredHasVersion = Boolean(record?.engineVersion?.trim() || record?.gitCommit?.trim());
  if (!measuredHasVersion) return stored;
  return measured;
}
